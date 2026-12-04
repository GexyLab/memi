// MCP gateway: Memi's MCP server also offers the tools of the MCP servers the user put behind it.
// - Catalog: <dataDir>/mcp.json, the "mcpServers" shape of Claude Code; written by the user or by `amem mcp`,
//   never by an AI. No secrets in it: env and headers take ${env:NAME} references.
// - Each tool is offered as <server>__<tool>. The tool lists are kept in the database, so the list is known without
//   starting anything; a stdio server starts on its first call and stops after idleMinutes without calls.
// - A tool whose description or schema changed since the user approved it is hidden until approved again.
// - Access rules per server and tool: allow | ask | deny (a new server: ask for everything). "ask" goes through
//   Claude Code's permission prompt (the Memi hook answers it), through an elicitation for 2026-07-28 clients that
//   offer one, else the call is refused.
// - Where: stdio servers run only in the stdio MCP process a client starts (as that user); the shared service offers
//   only the HTTP servers, to its HTTP clients.
// - How each agent sees them (setting realToolsFor): the tools as they are, or two fixed tools (tools_search,
//   tools_call) for agents with a small context. The search is ordered by the words and by use (the diary).
// - Every call is an event "tool" in Memi's diary (60 days): the habits other modules learn from.
// - tools_run: a short script calls several tools as functions and only its result comes back (runner.js: its own
//   Node process with --permission, the network closed, a time limit); every call inside goes through the rules.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connect } from './client.js';
import { readImportable } from './sources.js';

const NAME = /^[A-Za-z0-9-]{1,24}$/;
const MAX_NAME = 64 - 'mcp__memi__'.length; // Claude Code tool names are at most 64 characters
const RULES = ['allow', 'ask', 'deny'];
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---- catalog --------------------------------------------------------------------------------------
const catalogFile = (api) => path.join(api.home, 'mcp.json');
let cache = { file: null, mtime: -1, data: null };

export function readCatalog(file) {
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch { return { mcpServers: {} }; }
  if (cache.file === file && cache.mtime === mtime) return cache.data;
  const doc = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '') || '{}');
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`${file} must be a JSON object`);
  if (!doc.mcpServers || typeof doc.mcpServers !== 'object') doc.mcpServers = {};
  cache = { file, mtime, data: doc };
  return doc;
}

function writeCatalog(file, doc) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n');
  fs.renameSync(tmp, file);
  cache = { file: null, mtime: -1, data: null };
}

// Literal secrets are refused: they belong in environment variables, referenced as ${env:NAME}.
const SECRET_KEY = /token|secret|passw|apikey|api_key|api-key|auth|credential|cookie|private/i;
const isRef = (v) => /^\s*\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}\s*$/.test(String(v)) || /^Bearer \$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}$/.test(String(v));
const looksSecret = (v) => /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{20,}\.)/.test(String(v)) || /^Bearer\s+(?!\$\{)\S{12,}/.test(String(v));

// Problems of one server entry (empty when it can be used).
export function checkServer(name, s) {
  const errors = [];
  if (!NAME.test(name)) errors.push(`name "${name}": letters, digits and dashes only, at most 24`);
  if (!s || typeof s !== 'object') return [...errors, 'not an object'];
  const kind = s.url ? 'http' : s.command ? 'stdio' : null;
  if (!kind) errors.push('needs "command" (stdio) or "url" (streamable HTTP)');
  if (s.type === 'sse') errors.push('the old HTTP+SSE transport is not supported (only streamable HTTP)');
  if (s.url && !/^https?:\/\//i.test(s.url)) errors.push('"url" must start with http:// or https://');
  if (s.args !== undefined && !(Array.isArray(s.args) && s.args.every((a) => typeof a === 'string'))) errors.push('"args" must be a list of strings');
  for (const [where, map] of [['env', s.env], ['headers', s.headers]]) {
    if (map === undefined) continue;
    if (typeof map !== 'object' || Array.isArray(map)) { errors.push(`"${where}" must be an object`); continue; }
    for (const [k, v] of Object.entries(map)) {
      if (typeof v !== 'string') errors.push(`${where}.${k} must be a string`);
      else if (!isRef(v) && (SECRET_KEY.test(k) || looksSecret(v))) errors.push(`${where}.${k} holds a literal secret: put it in an environment variable and write "\${env:NAME}"`);
    }
  }
  for (const a of s.args || []) if (looksSecret(a)) errors.push('an argument looks like a secret: pass it through an environment variable');
  const rules = s.memi?.rules;
  if (rules !== undefined) for (const [t, r] of Object.entries(rules)) if (!RULES.includes(r)) errors.push(`rule for ${t} must be allow, ask or deny`);
  return errors;
}

export const ruleOf = (spec, tool) => { const r = spec?.memi?.rules || {}; return r[tool] || r['*'] || 'ask'; };

// ---- tool lists in the database ---------------------------------------------------------------------
export function exposedName(server, tool) {
  const n = `${server}__${String(tool).replace(/[^A-Za-z0-9_-]/g, '_')}`;
  return n.length <= MAX_NAME ? n : `${n.slice(0, MAX_NAME - 7)}_${sha(`${server}\0${tool}`).slice(0, 6)}`;
}

const toolHash = (t) => sha(JSON.stringify({ title: t.title ?? null, description: t.description ?? null, inputSchema: t.inputSchema ?? null, annotations: t.annotations ?? null }));

// Saves what a server offers now. approve: the user asked for it (add, import, refresh, approve), so new and changed
// tools are approved; otherwise they wait for an approval.
export function storeTools(db, server, tools, { approve = false } = {}) {
  const now = new Date().toISOString();
  const old = new Map(db.prepare('SELECT tool, hash, approved FROM m_mcp_gateway_tools WHERE server = ?').all(server).map((r) => [r.tool, r]));
  const out = { added: 0, changed: 0, removed: 0, waiting: 0 };
  const up = db.prepare(`INSERT INTO m_mcp_gateway_tools(server, tool, exposed, title, description, schema, annotations, hash, approved, updated)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(server, tool) DO UPDATE SET exposed = excluded.exposed, title = excluded.title,
    description = excluded.description, schema = excluded.schema, annotations = excluded.annotations, hash = excluded.hash,
    approved = excluded.approved, updated = excluded.updated`);
  const seen = new Set();
  db.exec('BEGIN');
  try {
    for (const t of tools) {
      if (!t?.name || seen.has(t.name)) continue;
      seen.add(t.name);
      const h = toolHash(t), prev = old.get(t.name);
      if (!prev) out.added++; else if (prev.hash !== h) out.changed++;
      const approved = approve ? h : prev?.approved ?? null;
      if (approved !== h) out.waiting++;
      up.run(server, t.name, exposedName(server, t.name), t.title ?? null, t.description ?? '', JSON.stringify(t.inputSchema || { type: 'object' }),
        t.annotations ? JSON.stringify(t.annotations) : null, h, approved, now);
    }
    for (const tool of old.keys()) if (!seen.has(tool)) { db.prepare('DELETE FROM m_mcp_gateway_tools WHERE server = ? AND tool = ?').run(server, tool); out.removed++; }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return out;
}

function setStatus(db, server, error) {
  db.prepare(`INSERT INTO m_mcp_gateway_servers(server, last_ok, last_error, updated) VALUES(?,?,?,?)
    ON CONFLICT(server) DO UPDATE SET last_ok = COALESCE(excluded.last_ok, last_ok), last_error = excluded.last_error, updated = excluded.updated`)
    .run(server, error ? null : new Date().toISOString(), error || null, new Date().toISOString());
}

// ---- running servers (only in a client's stdio process) --------------------------------------------
const running = new Map(); // server → { client, timer, starting }
const stopAll = () => { for (const [, r] of running) { try { r.client?.close(); } catch { /* gone */ } } running.clear(); };
process.on('exit', stopAll);

async function clientFor(server, spec, api) {
  const idleMs = (api.settings.idleMinutes ?? 10) * 60e3;
  const timeoutMs = (api.settings.callTimeoutSeconds ?? 60) * 1e3;
  let r = running.get(server);
  if (r?.client?.closed || (r?.specKey && r.specKey !== JSON.stringify(spec))) { try { r.client?.close(); } catch { /* gone */ } running.delete(server); r = null; }
  if (!r) {
    r = { specKey: JSON.stringify(spec) };
    running.set(server, r);
    r.starting = (async () => {
      try {
        const c = await connect(server, spec, { timeoutMs, onToolsChanged: () => refreshFrom(c, server, api).catch(() => {}) });
        r.client = c;
        await refreshFrom(c, server, api);
        return c;
      } catch (e) { running.delete(server); setStatus(api.db, server, String(e.message || e)); throw e; }
    })();
  }
  const c = r.client || await r.starting;
  clearTimeout(r.timer);
  r.timer = setTimeout(() => { try { c.close(); } catch { /* gone */ } running.delete(server); }, idleMs);
  r.timer.unref();
  return c;
}

async function refreshFrom(client, server, api, approve = false) {
  const tools = await client.listTools();
  const r = storeTools(api.db, server, tools, { approve });
  setStatus(api.db, server, null);
  return r;
}

// Connects once (from the CLI), saves the tools, approved, and disconnects.
async function fetchApproved(server, spec, api) {
  const c = await connect(server, spec, { timeoutMs: (api.settings.callTimeoutSeconds ?? 60) * 1e3 });
  try { return await refreshFrom(c, server, api, true); } finally { c.close(); }
}

// ---- confirmations ("ask") for clients that can show one ------------------------------------------
const STATE_KEY = crypto.randomBytes(32);
const signState = (o) => { const b = Buffer.from(JSON.stringify(o)).toString('base64url'); return `${b}.${crypto.createHmac('sha256', STATE_KEY).update(b).digest('base64url')}`; };
function readState(s) {
  const [b, mac] = String(s || '').split('.');
  if (!b || !mac) return null;
  const want = crypto.createHmac('sha256', STATE_KEY).update(b).digest('base64url');
  if (mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
  try { const o = JSON.parse(Buffer.from(b, 'base64url').toString('utf8')); return o.exp > Date.now() ? o : null; } catch { return null; }
}

const textResult = (text, isError = true) => ({ raw: { content: [{ type: 'text', text }], isError } });

async function callThrough(row, input, who, api, call) {
  const catalog = readCatalog(catalogFile(api));
  const spec = catalog.mcpServers[row.server];
  if (!spec) return textResult(`Memi: server ${row.server} is no longer in the gateway`);
  if (host() === 'service' && !spec.url) return textResult(`Memi: ${row.server} runs only in a client's own Memi process (stdio), not in the service`);
  const rule = ruleOf(spec, row.tool);
  if (rule === 'deny') return textResult(`Memi: ${row.server} ${row.tool} is denied by your rules (amem mcp allow ${row.server} ${row.tool})`);
  const ann = row.annotations ? JSON.parse(row.annotations) : {};
  if (who.perms === 'r' && ann.readOnlyHint !== true) return textResult('Memi: read-only agent: this tool may change things');
  if (rule === 'ask' && call.client?.name !== 'claude-code' && call.scripted) {
    return textResult(`Memi: ${row.server} ${row.tool} needs your approval, which a script cannot ask for. Allow it with: amem mcp allow ${row.server} ${row.tool}`);
  }
  if (rule === 'ask' && call.client?.name !== 'claude-code') { // Claude Code asked already: its prompt, answered by the Memi hook
    const argsHash = sha(JSON.stringify(input ?? {}));
    const st = readState(call.requestState);
    const answer = call.inputResponses?.confirm;
    if (st && st.tool === row.exposed && st.args === argsHash && answer) {
      if (!(answer.action === 'accept' && answer.content?.allow === true)) return textResult(`Memi: the call to ${row.server} ${row.tool} was not allowed`);
    } else if (call.era === 'modern' && call.capabilities?.elicitation) {
      const preview = JSON.stringify(input ?? {});
      return {
        inputRequired: {
          inputRequests: { confirm: { method: 'elicitation/create', params: {
            mode: 'form', message: `Memi: allow ${row.server} → ${row.tool}?\n${preview.length > 600 ? preview.slice(0, 600) + '…' : preview}`,
            requestedSchema: { type: 'object', properties: { allow: { type: 'boolean', title: 'Allow this call', default: false } }, required: ['allow'] },
          } } },
          requestState: signState({ tool: row.exposed, args: argsHash, exp: Date.now() + 10 * 60e3 }),
        },
      };
    } else return textResult(`Memi: ${row.server} ${row.tool} needs your approval and this client cannot ask for it. Allow it with: amem mcp allow ${row.server} ${row.tool}`);
  }
  const c = await clientFor(row.server, spec, api);
  try { api.record({ kind: 'tool', text: `mcp ${row.server} ${row.tool}`, ref: row.exposed }, who, {}); } catch { /* the diary never blocks a call */ }
  const r = await c.callTool(row.tool, input);
  if (r?.resultType === 'input_required') return textResult(`Memi: ${row.server} asked for more input, which the gateway cannot pass on yet`);
  return { raw: { content: r?.content || [], structuredContent: r?.structuredContent, isError: !!r?.isError } };
}

const host = () => (process.env.MEMI_MCP_HOST === 'stdio' ? 'stdio' : 'service');
const readOnlyRow = (r) => { try { return JSON.parse(r.annotations || '{}').readOnlyHint === true; } catch { return false; } };

// The tools this caller may use now: approved, not denied, of servers still in the catalog that can run here
// (the service: HTTP servers only); read-only agents only get tools marked read-only.
function offered(api, who) {
  let catalog;
  try { catalog = readCatalog(catalogFile(api)); } catch (e) { api.log(`mcp.json: ${e.message}`); return []; }
  const servers = catalog.mcpServers;
  const rows = api.db.prepare('SELECT * FROM m_mcp_gateway_tools WHERE approved = hash ORDER BY server, tool').all();
  return rows.filter((r) => {
    const s = servers[r.server];
    if (!s || checkServer(r.server, s).length || ruleOf(s, r.tool) === 'deny') return false;
    if (host() === 'service' && !s.url) return false;
    return !(who?.perms === 'r' && !readOnlyRow(r));
  });
}

// realToolsFor: families or agent ids (comma-separated, * for all) that get the tools as they are.
function wantsReal(api, who) {
  if (!who) return true;
  const list = String(api.settings.realToolsFor ?? 'claude').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  return list.includes('*') || list.includes(String(who.family || '').toLowerCase()) || list.includes(String(who.agent || '').toLowerCase());
}

// ---- search, ordered by the words and by use ------------------------------------------------------
const words = (t) => String(t || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
const stemW = (w) => w.replace(/(ing|ed|es|s|e|i|o|a)$/u, '');

function usage(api) {
  const since = new Date(Date.now() - 60 * 864e5).toISOString();
  try {
    return new Map(api.db.prepare("SELECT ref, COUNT(*) n FROM events WHERE kind = 'tool' AND ts > ? AND ref IS NOT NULL GROUP BY ref").all(since).map((r) => [r.ref, r.n]));
  } catch { return new Map(); }
}

export function search(rows, query, uses = new Map(), limit = 5) {
  const q = new Set(words(query).map(stemW));
  return rows.map((r) => {
    const own = new Set([...words(r.server), ...words(r.tool.replace(/[_.-]/g, ' ')), ...words(r.title), ...words(r.description)].map(stemW));
    let hits = 0; for (const w of q) if (own.has(w)) hits++;
    const used = uses.get(r.exposed) || 0;
    return { r, score: (q.size ? hits / q.size : 0) + Math.log1p(used) * 0.15, hits, used };
  }).filter((x) => !q.size || x.hits > 0 || x.used > 0)
    .sort((a, b) => b.score - a.score || a.r.exposed.localeCompare(b.r.exposed)).slice(0, limit);
}

// ---- commands -------------------------------------------------------------------------------------
const HELP = `amem mcp                                  servers behind the gateway, their tools, status
amem mcp add <name> -- <command> [args…]  a stdio server   [--env K=\${env:NAME}]… [--cwd <dir>]
amem mcp add <name> --url <url>           a streamable HTTP server   [--header "Authorization: Bearer \${env:NAME}"]…
amem mcp import [<name>…] [--from claude,project,desktop,codex,gemini,lmstudio]   list, then import the ones named
amem mcp tools <name>                     its tools with their rule and state
amem mcp allow|ask|deny <name> [<tool>|*] access rule (default for a new server: ask)
amem mcp approve <name> [<tool>]          approve tools whose description changed
amem mcp refresh <name>|--all             read the tools again (approves what you see)
amem mcp remove <name>`;

function kv(list, sep) {
  const out = {};
  for (const x of [].concat(list || [])) {
    const i = String(x).indexOf(sep);
    if (i <= 0) throw new Error(`"${x}" must be KEY${sep}VALUE`);
    out[String(x).slice(0, i).trim()] = String(x).slice(i + sep.length).trim();
  }
  return out;
}

async function addServers(entries, api) {
  const file = catalogFile(api);
  const doc = readCatalog(file);
  const lines = [];
  for (const [name, spec] of entries) {
    const errors = checkServer(name, spec);
    if (errors.length) { lines.push(`${name}: not added: ${errors.join('; ')}`); continue; }
    const fresh = JSON.parse(JSON.stringify(doc));
    fresh.mcpServers[name] = { ...spec, memi: { rules: { '*': 'ask' }, ...spec.memi } };
    writeCatalog(file, fresh);
    Object.assign(doc, readCatalog(file));
    try {
      const r = await fetchApproved(name, spec, api);
      lines.push(`${name}: added, ${r.added + r.changed} tools approved, rule for all: ask (amem mcp allow ${name} <tool>)`);
    } catch (e) {
      setStatus(api.db, name, String(e.message || e));
      lines.push(`${name}: added, but its tools could not be read: ${e.message}\n  fix it, then: amem mcp refresh ${name}`);
    }
  }
  return lines.join('\n');
}

function listServers(api) {
  const doc = readCatalog(catalogFile(api));
  const names = Object.keys(doc.mcpServers);
  if (!names.length) return 'no servers behind the gateway yet: amem mcp import, or amem mcp add';
  const lines = [];
  for (const n of names) {
    const s = doc.mcpServers[n];
    const rows = api.db.prepare('SELECT hash, approved, tool FROM m_mcp_gateway_tools WHERE server = ?').all(n);
    const ok = rows.filter((r) => r.hash === r.approved);
    const denied = ok.filter((r) => ruleOf(s, r.tool) === 'deny').length;
    const st = api.db.prepare('SELECT * FROM m_mcp_gateway_servers WHERE server = ?').get(n);
    const problems = checkServer(n, s);
    lines.push(`${n.padEnd(20)} ${(s.url ? 'http' : 'stdio').padEnd(6)} ${String(ok.length - denied).padStart(3)} tools offered`
      + `${rows.length - ok.length ? `, ${rows.length - ok.length} changed (amem mcp approve ${n})` : ''}${denied ? `, ${denied} denied` : ''}`
      + `   default rule: ${ruleOf(s, '*')}`
      + (problems.length ? `\n  not usable: ${problems.join('; ')}` : st?.last_error ? `\n  last error: ${st.last_error}` : ''));
  }
  return lines.join('\n');
}

function listTools(name, api) {
  const s = readCatalog(catalogFile(api)).mcpServers[name];
  if (!s) throw new Error(`no server ${name} (amem mcp)`);
  const rows = api.db.prepare('SELECT * FROM m_mcp_gateway_tools WHERE server = ? ORDER BY tool').all(name);
  if (!rows.length) return `${name}: no tools known yet (amem mcp refresh ${name})`;
  return rows.map((r) => `${r.tool.padEnd(32)} ${ruleOf(s, r.tool).padEnd(5)} ${r.hash === r.approved ? 'offered' : r.approved ? 'changed: hidden until approved' : 'new: hidden until approved'}   as ${r.exposed}`).join('\n');
}

function setRule(name, tool, rule, api) {
  const file = catalogFile(api);
  const doc = JSON.parse(JSON.stringify(readCatalog(file)));
  const s = doc.mcpServers[name];
  if (!s) throw new Error(`no server ${name} (amem mcp)`);
  if (tool !== '*' && !api.db.prepare('SELECT 1 FROM m_mcp_gateway_tools WHERE server = ? AND tool = ?').get(name, tool)) throw new Error(`${name} has no tool ${tool} (amem mcp tools ${name})`);
  s.memi = { ...s.memi, rules: { ...s.memi?.rules, [tool]: rule } };
  writeCatalog(file, doc);
  return `${name} ${tool === '*' ? '(every tool without its own rule)' : tool}: ${rule}`;
}

async function run(args, api) {
  const [sub = 'list', name, tool] = args.pos;
  const f = args.flags;
  switch (sub) {
    case 'list': return listServers(api);
    case 'help': return HELP;
    case 'add': {
      if (!name) throw new Error('amem mcp add <name> -- <command> [args…]   or   amem mcp add <name> --url <url>');
      const spec = f.url ? { type: 'http', url: f.url, ...(f.header && { headers: kv(f.header, ':') }) }
        : f['--']?.length ? { command: f['--'][0], args: f['--'].slice(1), ...(f.env && { env: kv(f.env, '=') }), ...(f.cwd && { cwd: f.cwd }) }
          : null;
      if (!spec) throw new Error('give the command after --, or --url');
      if (readCatalog(catalogFile(api)).mcpServers[name]) throw new Error(`${name} is already there (amem mcp remove ${name} first)`);
      const problems = checkServer(name, spec);
      if (problems.length) throw new Error(`${name} not added: ${problems.join('; ')}`);
      return addServers([[name, spec]], api);
    }
    case 'import': {
      const found = readImportable({ cwd: args.cwd, from: f.from ? String(f.from).split(',') : undefined, home: os.homedir() });
      const have = readCatalog(catalogFile(api)).mcpServers;
      const pick = args.pos.slice(1);
      if (!pick.length) {
        if (!found.length) return 'no MCP servers found in Claude Code, Claude Desktop, Codex, Gemini CLI or LM Studio';
        return [...found.map((c) => {
          const problems = checkServer(c.name, c.spec);
          const state = have[c.name] ? 'already behind the gateway' : problems.length ? `cannot import: ${problems.join('; ')}` : 'ready';
          return `${c.name.padEnd(20)} ${c.kind.padEnd(6)} from ${c.from.padEnd(28)} ${state}`;
        }), '', 'import the ones you want: amem mcp import <name> [<name>…]', 'your clients keep their own entries: remove them there if a server should only go through Memi'].join('\n');
      }
      const entries = [];
      for (const n of pick) {
        const c = found.find((x) => x.name === n);
        if (!c) { entries.push([n, null]); continue; }
        if (have[n]) continue;
        entries.push([n, c.spec]);
      }
      const missing = entries.filter(([, s]) => !s).map(([n]) => n);
      const out = await addServers(entries.filter(([, s]) => s), api);
      return [out, ...missing.map((n) => `${n}: not found (amem mcp import lists what can be imported)`)].filter(Boolean).join('\n');
    }
    case 'tools': if (!name) throw new Error('amem mcp tools <name>'); return listTools(name, api);
    case 'allow': case 'ask': case 'deny': if (!name) throw new Error(`amem mcp ${sub} <name> [<tool>|*]`); return setRule(name, tool || '*', sub, api);
    case 'approve': {
      if (!name) throw new Error('amem mcp approve <name> [<tool>]');
      const q = tool ? api.db.prepare('UPDATE m_mcp_gateway_tools SET approved = hash WHERE server = ? AND tool = ?').run(name, tool)
        : api.db.prepare('UPDATE m_mcp_gateway_tools SET approved = hash WHERE server = ?').run(name);
      return `${Number(q.changes)} tool(s) of ${name} approved`;
    }
    case 'refresh': {
      const doc = readCatalog(catalogFile(api));
      const names = f.all ? Object.keys(doc.mcpServers) : name ? [name] : [];
      if (!names.length) throw new Error('amem mcp refresh <name>|--all');
      const lines = [];
      for (const n of names) {
        if (!doc.mcpServers[n]) { lines.push(`${n}: not in the gateway`); continue; }
        try { const r = await fetchApproved(n, doc.mcpServers[n], api); lines.push(`${n}: ${r.added} new, ${r.changed} changed, ${r.removed} gone: all approved`); }
        catch (e) { setStatus(api.db, n, String(e.message || e)); lines.push(`${n}: ${e.message}`); }
      }
      return lines.join('\n');
    }
    case 'remove': {
      if (!name) throw new Error('amem mcp remove <name>');
      const file = catalogFile(api);
      const doc = JSON.parse(JSON.stringify(readCatalog(file)));
      if (!doc.mcpServers[name]) throw new Error(`no server ${name}`);
      delete doc.mcpServers[name];
      writeCatalog(file, doc);
      api.db.prepare('DELETE FROM m_mcp_gateway_tools WHERE server = ?').run(name);
      api.db.prepare('DELETE FROM m_mcp_gateway_servers WHERE server = ?').run(name);
      return `${name} removed from the gateway`;
    }
    default: throw new Error(`unknown: amem mcp ${sub}\n${HELP}`);
  }
}

// ---- scripts ----------------------------------------------------------------------------------------
const RUNNER = fileURLToPath(new URL('./runner.js', import.meta.url));
const MAX_OUTPUT = 20000, MAX_CALLS = 200;

// A tool result as a script sees it: structured content, else the text (parsed when it is JSON), else the content.
function forScript(r) {
  const raw = r?.raw || {};
  const text = (raw.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  if (raw.isError) throw new Error(text || 'the tool failed');
  if (raw.structuredContent !== undefined) return raw.structuredContent;
  if ((raw.content || []).some((c) => c.type !== 'text')) return raw.content;
  try { return JSON.parse(text); } catch { return text; }
}

function runScript(code, rows, who, api, call) {
  const timeoutMs = (api.settings.scriptTimeoutSeconds ?? 60) * 1e3;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--permission', `--allow-fs-read=${RUNNER}`, '--max-old-space-size=256', '--no-warnings', RUNNER],
      { env: { SystemRoot: process.env.SystemRoot || '' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const logs = [];
    let size = 0, calls = 0, done = false, buf = '', stderr = '';
    const finish = (o) => {
      if (done) return;
      done = true; clearTimeout(timer);
      try { child.kill(); } catch { /* gone */ }
      let text = JSON.stringify({ ...o, ...(logs.length && { logs }), calls }, null, 1);
      if (text.length > MAX_OUTPUT) text = text.slice(0, MAX_OUTPUT - 60) + `\n… cut at ${MAX_OUTPUT} characters: return less`;
      resolve({ raw: { content: [{ type: 'text', text }], isError: !!o.error } });
    };
    const timer = setTimeout(() => finish({ error: `stopped after ${timeoutMs / 1000} s` }), timeoutMs);
    const send = (m) => { try { child.stdin.write(JSON.stringify(m) + '\n'); } catch { /* ended */ } };
    child.stderr.on('data', (c) => { stderr = (stderr + c).slice(-1000); });
    child.on('error', (e) => finish({ error: `cannot start the script: ${e.message}` }));
    child.on('exit', (code) => finish({ error: `the script ended without a result (exit ${code})${stderr.trim() ? `: ${stderr.trim().split('\n').slice(-2).join(' | ')}` : ''}` }));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.type === 'log') { if (size < MAX_OUTPUT) { logs.push(String(m.text).slice(0, 2000)); size += String(m.text).length; } }
        else if (m.type === 'done') finish({ result: m.value });
        else if (m.type === 'failed') finish({ error: m.error });
        else if (m.type === 'call') {
          if (++calls > MAX_CALLS) { send({ type: 'answer', id: m.id, ok: false, error: `more than ${MAX_CALLS} calls` }); continue; }
          const row = rows.find((r) => r.exposed === m.name);
          if (!row) { send({ type: 'answer', id: m.id, ok: false, error: `no tool ${m.name}` }); continue; }
          callThrough(row, m.args, who, api, { ...call, scripted: true })
            .then((r) => send({ type: 'answer', id: m.id, ok: true, value: forScript(r) }))
            .catch((e) => send({ type: 'answer', id: m.id, ok: false, error: String(e.message || e) }));
        }
      }
    });
    send({ type: 'start', code, tools: rows.map((r) => ({ server: r.server, tool: r.tool, name: r.exposed })) });
  });
}

function runTool(count, servers) {
  return {
    name: 'tools_run', checksAccess: true,
    description: `Run a short JavaScript (async function body) that calls several of the ${count} tools behind Memi and returns only what you return. Use it to chain calls, loop, filter big results: intermediate data never enters your context. Call a tool as \`await tools.<server>.<tool>(args)\` (or \`await tools.call('<server>__<tool>', args)\`); it gives the structured result, else the parsed JSON text, else the text, and throws on a tool error. console.log lines come back too. Servers: ${servers.join(', ')}. No files, no network, no imports beyond util/url/crypto-like modules; ${MAX_CALLS} calls at most; tools that ask for approval cannot be called from a script.`,
    inputSchema: { type: 'object', properties: { code: { type: 'string', description: 'the body of an async function; use await and return' } }, required: ['code'] },
    run: (input, who, api, call) => {
      if (typeof input.code !== 'string' || !input.code.trim()) return textResult('Memi: code is required');
      try { api.record({ kind: 'tool', text: 'mcp script', ref: 'tools_run' }, who, {}); } catch { /* the diary never blocks a call */ }
      return runScript(input.code, offered(api, who), who, api, call);
    },
  };
}

// For agents with a small context: find a tool, then call it by name (same rules as the tools themselves).
function fixedTools(count) {
  return [
    {
      name: 'tools_search', readOnly: true, checksAccess: true,
      description: `Find tools of the ${count} offered by the MCP servers behind Memi (GitHub, databases, web…). Returns the best matches with their input schema; then call one with tools_call.`,
      inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'what you want to do, in a few words' }, limit: { type: 'integer', minimum: 1, maximum: 20, description: 'how many (default 5)' } }, required: ['query'] },
      annotations: { readOnlyHint: true },
      run: (input, who, api) => {
        const found = search(offered(api, who), input.query, usage(api), Math.min(20, Math.max(1, Number(input.limit) || 5)));
        if (!found.length) return 'no tool matches: try other words, or an empty query for the most used ones';
        return JSON.stringify(found.map(({ r }) => ({ name: r.exposed, server: r.server, description: r.description, inputSchema: JSON.parse(r.schema), ...(readOnlyRow(r) && { readOnly: true }) })), null, 1);
      },
    },
    {
      name: 'tools_call', checksAccess: true,
      description: 'Call a tool found with tools_search, by its name, with its arguments.',
      inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'the name tools_search gave' }, arguments: { type: 'object', description: 'the arguments, as its input schema says' } }, required: ['name'] },
      run: (input, who, api, call) => {
        const row = offered(api, who).find((r) => r.exposed === input.name);
        if (!row) return textResult(`Memi: no tool ${input.name} for you (tools_search lists them)`);
        return callThrough(row, input.arguments || {}, who, api, call);
      },
    },
  ];
}

export default {
  migrate(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS m_mcp_gateway_tools(
      server TEXT NOT NULL, tool TEXT NOT NULL, exposed TEXT NOT NULL, title TEXT, description TEXT, schema TEXT,
      annotations TEXT, hash TEXT NOT NULL, approved TEXT, updated TEXT, PRIMARY KEY(server, tool));
    CREATE INDEX IF NOT EXISTS m_mcp_gateway_tools_exposed ON m_mcp_gateway_tools(exposed);
    CREATE TABLE IF NOT EXISTS m_mcp_gateway_servers(server TEXT PRIMARY KEY, last_ok TEXT, last_error TEXT, updated TEXT);`);
  },

  // stdio process of a client: every server; the service: HTTP servers. As they are, or two fixed tools.
  mcpTools(api, who) {
    const rows = offered(api, who);
    if (!rows.length) return [];
    const servers = [...new Set(rows.map((r) => r.server))];
    if (!wantsReal(api, who)) return [...fixedTools(rows.length), runTool(rows.length, servers)];
    return [...rows.map((r) => ({
      name: r.exposed,
      ...(r.title && { title: r.title }),
      description: `[${r.server}] ${r.description || ''}`.trim(),
      inputSchema: JSON.parse(r.schema),
      ...(r.annotations && { annotations: JSON.parse(r.annotations) }),
      checksAccess: true,
      run: (input, who, api2, call) => callThrough(r, input, who, api2, call),
    })), runTool(rows.length, servers)];
  },

  toolPermission(name, api) {
    if (name === 'tools_run') return 'ask'; // Claude Code shows the script before it runs; each call inside is checked too
    const r = api.db.prepare('SELECT server, tool FROM m_mcp_gateway_tools WHERE exposed = ?').get(name);
    if (!r) return null;
    let spec;
    try { spec = readCatalog(catalogFile(api)).mcpServers[r.server]; } catch { return null; }
    return spec ? ruleOf(spec, r.tool) : null;
  },

  commands: { mcp: { help: 'mcp [add|import|tools|allow|ask|deny|approve|refresh|remove]   MCP servers behind Memi (amem mcp help)', run } },
};
