// MCP servers already configured in the user's clients, for `amem mcp import`. Read only: the clients' files are
// never changed. Each candidate: { name, from, kind: stdio|http, spec } with spec in the gateway's shape.
import fs from 'node:fs';
import path from 'node:path';

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch { return null; } };
const norm = (p) => path.resolve(p).replace(/\\/g, '/').toLowerCase();

// Memi itself is never imported behind Memi.
const isMemi = (name, s) => /^memi$/i.test(name) || [s.command, ...(s.args || [])].some((a) => /mcp-stdio\.js$/i.test(String(a || ''))) || /:4777\/mcp/.test(s.url || s.httpUrl || '');

function shape(s, { gemini = false } = {}) {
  if (!s || typeof s !== 'object') return null;
  const url = gemini ? s.httpUrl : s.url;
  if (url) return { type: 'http', url, ...(s.headers && { headers: s.headers }) };
  if (gemini && s.url) return { type: 'sse', url: s.url }; // Gemini's "url" is the old SSE transport
  if (s.type === 'sse') return { type: 'sse', url: s.url };
  if (s.command) return { command: s.command, ...(s.args?.length && { args: s.args }), ...(s.env && Object.keys(s.env).length && { env: s.env }), ...(s.cwd && { cwd: s.cwd }) };
  return null;
}

// The subset of TOML that Codex's config uses for [mcp_servers.*]: strings, string arrays, inline tables of strings.
export function parseCodexToml(text) {
  const servers = {};
  let cur = null;
  const value = (v) => {
    v = v.trim();
    if (/^"/.test(v)) return JSON.parse(v.replace(/\\(?!["\\\/bfnrtu])/g, '\\\\'));
    if (/^'/.test(v)) return v.slice(1, v.lastIndexOf("'"));
    if (/^\[/.test(v)) return [...v.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) => (m[1] !== undefined ? JSON.parse(`"${m[1]}"`) : m[2]));
    if (/^\{/.test(v)) return Object.fromEntries([...v.matchAll(/([A-Za-z0-9_-]+|"[^"]+")\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/g)].map((m) => [m[1].replace(/"/g, ''), value(m[2])]));
    return v;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s+|\s+$/g, '');
    if (!line || line.startsWith('#')) continue;
    const t = /^\[([^\]]+)\]$/.exec(line);
    if (t) {
      const m = /^mcp_servers\.("?)([^".]+)\1(?:\.(env|headers|http_headers))?$/.exec(t[1].trim());
      cur = m ? { s: (servers[m[2]] ??= {}), sub: m[3] || null } : null;
      continue;
    }
    if (!cur) continue;
    const kv = /^([A-Za-z0-9_"-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const k = kv[1].replace(/"/g, '');
    let v;
    try { v = value(kv[2]); } catch { continue; }
    if (cur.sub) (cur.s[cur.sub === 'env' ? 'env' : 'headers'] ??= {})[k] = v;
    else if (k === 'http_headers') cur.s.headers = v;
    else cur.s[k] = v;
  }
  return servers;
}

export function readImportable({ cwd = process.cwd(), from, home, appData = process.env.APPDATA } = {}) {
  const want = (k) => !from || from.includes(k);
  const out = [];
  const add = (raw, fromLabel, s, opts) => {
    if (!s || isMemi(raw, s)) return;
    const name = String(raw).replace(/[^A-Za-z0-9-]/g, "-").slice(0, 24); // the gateway's server names
    const spec = shape(s, opts);
    if (!spec) return;
    const same = out.find((c) => c.name === name && JSON.stringify(c.spec) === JSON.stringify(spec));
    if (same) { same.from += `, ${fromLabel}`; return; }
    const taken = out.some((c) => c.name === name);
    out.push({ name: taken ? `${name}-${fromLabel.split(' ')[0].toLowerCase()}` : name, from: fromLabel, kind: spec.url ? 'http' : 'stdio', spec });
  };
  if (want('claude')) {
    const j = readJson(path.join(home, '.claude.json'));
    for (const [n, s] of Object.entries(j?.mcpServers || {})) add(n, 'Claude Code (user)', s);
    for (const [p, v] of Object.entries(j?.projects || {})) if (norm(p) === norm(cwd)) for (const [n, s] of Object.entries(v?.mcpServers || {})) add(n, 'Claude Code (this project)', s);
  }
  if (want('project')) for (const [n, s] of Object.entries(readJson(path.join(cwd, '.mcp.json'))?.mcpServers || {})) add(n, 'project .mcp.json', s);
  if (want('desktop') && appData) for (const [n, s] of Object.entries(readJson(path.join(appData, 'Claude', 'claude_desktop_config.json'))?.mcpServers || {})) add(n, 'Claude Desktop', s);
  if (want('codex')) {
    let t = null;
    try { t = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8'); } catch { /* no Codex */ }
    if (t) for (const [n, s] of Object.entries(parseCodexToml(t))) add(n, 'Codex', s);
  }
  if (want('gemini')) for (const [n, s] of Object.entries(readJson(path.join(home, '.gemini', 'settings.json'))?.mcpServers || {})) add(n, 'Gemini CLI', s, { gemini: true });
  if (want('lmstudio')) for (const [n, s] of Object.entries(readJson(path.join(home, '.lmstudio', 'mcp.json'))?.mcpServers || {})) add(n, 'LM Studio', s);
  return out;
}
