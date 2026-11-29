// amem — command line for agents with a shell (Claude Code, Codex, Gemini CLI…) and for setup.
import fs from 'node:fs';
import { apiRecall, apiLearn, apiFeedback, apiRecord, apiDigest, apiDigestDone, apiDigestDrop, apiList, apiShow, apiEdit, apiDelete, apiInfo } from './api.js';
import { addAgent, listAgents, revokeAgent, link } from './store.js';
import { localWho } from './who.js';
import { projectKey } from './context.js';
import { HOME } from './db.js';
import { exportText } from './export.js';
import { config, configPath, changeConfig, DEFAULTS } from './config.js';
import { VERSION } from './version.js';

const MULTI = new Set(['kw', 'cmd', 'path', 'tool', 'supersedes', 'see']);
function parse(argv) {
  const pos = [], f = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, inline] = a.slice(2).split(/=(.*)/s);
      const v = inline !== undefined ? inline : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
      if (MULTI.has(k)) (f[k] ||= []).push(v); else f[k] = v;
    } else pos.push(a);
  }
  return { pos, f };
}

const HELP = () => `amem ${VERSION} — Memi, Agentic Memory (data: ${HOME}; config: ${config().file || 'defaults'})
  learn "<condition → action>" --why "<reason>" --basis user-correction|user-stated|own-error|observation
        [--scope person|env|project|agent] [--kind rule|fact|pointer|open] [--kw a,b] [--cmd <regex>]...
        [--path <glob>]... [--tool Bash] [--supersedes <id>] [--always] [--exact] [--expires <iso>] [--force]
        --exact: fire only on its kw/cmd/path/tool triggers, not on words shared with the rule text
  ok <id> [--user] ["reason"]        rule proved right (--user: the user said so)
  no <id> "reason" [--user]          rule wrong or stale
  edit <id> [--text ..] [--why ..] [--kw ..] [--cmd ..] [--path ..] [--exact[=false]] [--scope .. [--project <key>]]
  retire <id>   restore <id>   delete <id>   (delete: a node that is no longer active, for good)
  recall "<request>" [--command ..] [--path ..] [--cwd ..]           what would be injected
  record <correction|approval|observation|summary> "<text>"
  digest [--all] [--json]            raw events to consolidate;  digest done <ids…|all>;  digest drop <ids…>
  list [--kind ..] [--scope ..] [--project ..] [--from <family>] [--status all] [--json]    show <id>
  agent add <id> --family <claude|chatgpt|deepseek|gemini|local|lilos> [--name ..] [--perms r|rw]
        [--upstream <api origin> --style openai|anthropic]     agent list | agent revoke <id> [--purge]
  export [--project <key>] [--family <f>]    snapshot for AGENTS.md / GEMINI.md / system prompts
  serve [--port <n>] [--host <addr>]  HTTP: REST /v1, MCP /mcp, proxy /p/<token>/
  config [check|path|defaults]       effective settings, validation, file location
  config set <key> <value> [<key> <value>…] [--user|--machine]    config unset <key>… [--user|--machine]
        keys like server.port, recall.budget.tool. Personal groups (identity, recall, learn, diary) go to
        <dataDir>/settings.json (--user, their default); the others to the computer file (--machine)
  info [--json]                      version, files, counts
  project                            project key of the current directory
Identity: env AMEM_AGENT / AMEM_FAMILY (default from config identity). Config file: env MEMI_CONFIG.`;

export async function main(argv) {
  const { pos, f } = parse(argv);
  const who = localWho({ agent: f.agent, family: f.family && pos[0] !== 'agent' && pos[0] !== 'export' ? f.family : undefined });
  const cwd = f.cwd || process.cwd();
  const print = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 1));
  const [cmd, a1, ...rest] = pos;
  switch (cmd) {
    case 'learn': {
      const r = apiLearn({ text: a1, why: f.why, basis: f.basis || 'observation', scope: f.scope, kind: f.kind, kw: f.kw, cmd: f.cmd, path: f.path, tool: f.tool,
        always: !!f.always, exact: !!f.exact, supersedes: f.supersedes, expires: f.expires, force: !!f.force, cwd, project: f.project, links: f.see ? { see: f.see } : undefined }, who);
      return print(r.merged ? `merged into existing [${r.id}] (counted as confirmation): ${r.line}` : `learned ${r.line} (trust ${r.trust})`);
    }
    case 'ok': case 'no': {
      const r = apiFeedback({ id: a1, verdict: cmd === 'ok' ? 'confirm' : 'contradict', reason: rest.join(' ') || f.reason, byUser: !!f.user }, who);
      return print(`[${r.id}] trust ${r.trust} ${r.status}`);
    }
    case 'edit': {
      const patch = {};
      for (const k of ['text', 'why', 'kind', 'scope', 'expires']) if (f[k] !== undefined) patch[k] = f[k];
      const tr = {}; for (const k of ['kw', 'cmd', 'path', 'tool']) if (f[k]) tr[k] = f[k];
      if (f.exact !== undefined) tr.exact = f.exact !== 'false'; // --exact on, --exact=false off
      if (Object.keys(tr).length) patch.triggers = tr;
      if (f.see) for (const d of f.see) link(a1, d, 'see');
      const n = apiEdit({ id: a1, ...patch, cwd, project: f.project }, who);
      return print(`[${n.id}] ${n.scope}${n.scope_key ? ':' + n.scope_key : ''} ${n.text}`);
    }
    case 'retire': apiEdit({ id: a1, status: 'retired' }); return print(`[${a1}] retired`);
    case 'restore': apiEdit({ id: a1, status: 'active' }); return print(`[${a1}] active`);
    case 'delete': apiDelete({ id: a1 }); return print(`[${a1}] deleted`);
    case 'recall': {
      const r = apiRecall({ event: f.event || 'query', query: a1 || '', prompt: f.event === 'prompt' ? a1 : undefined, command: f.command,
        paths: f.path || [], tool: f.tool?.[0], cwd, dryRun: true }, who);
      return print(f.json ? r : r.text || '(nothing relevant)');
    }
    case 'record': return print(apiRecord({ kind: a1, text: rest.join(' '), cwd }, who));
    case 'digest': {
      if (a1 === 'done') { apiDigestDone({ ids: rest[0] === 'all' ? 'all' : rest }); return print('ok'); }
      if (a1 === 'drop') { apiDigestDrop({ ids: rest }); return print(`dropped ${rest.length}`); }
      const evs = apiDigest({ all: !!f.all });
      if (f.json) return print(evs);
      if (!evs.length) return print('nothing to consolidate');
      return print(evs.map((e) => `#${e.id} ${e.ts} ${e.agent}${e.project ? ' ' + e.project : ''} ${e.flag || e.kind}: ${e.text.replace(/\s+/g, ' ').slice(0, 400)}${e.before ? `\n    ↳ after assistant said: ${e.before.replace(/\s+/g, ' ').slice(-240)}` : ''}`).join('\n'));
    }
    case 'list': {
      const rows = apiList({ kind: f.kind, scope: f.scope, project: f.project, status: f.status, from: f.from, full: !!f.json });
      if (f.json) return print(rows);
      return print(rows.map((n) => `[${n.id}] ${n.kind}/${n.scope}${n.scope_key ? ':' + n.scope_key : ''} ${n.source_family} t${n.trust.toFixed(2)} f${n.fired} +${n.confirmed}-${n.contradicted}${n.status !== 'active' ? ' ' + n.status : ''} ${n.text.slice(0, 120)}`).join('\n'));
    }
    case 'show': return print(apiShow({ id: a1 }));
    case 'agent': {
      if (a1 === 'add') {
        const id = rest[0];
        const token = addAgent({ id, name: f.name, family: String(f.family || '').toLowerCase(), perms: f.perms || 'rw', upstream: f.upstream, style: f.style });
        const base = `http://127.0.0.1:${config().server.port}`;
        return print(`agent ${id} ready.\n  token: ${token}\n  REST/MCP: Authorization: Bearer ${token}  (${base}/v1/…, /mcp)` +
          (f.upstream ? `\n  proxy base URL: ${base}/p/${token}${f.style === 'anthropic' ? '' : '/v1'}  (keep the client's own API key)` : '') +
          '\n  the token is shown only now.');
      }
      if (a1 === 'revoke') { revokeAgent(rest[0], { purge: !!f.purge }); return print(`revoked ${rest[0]}`); }
      return print(listAgents());
    }
    case 'export': return print(exportText({ project: f.project || projectKey(cwd), family: f.family || who.family }));
    case 'serve': {
      const { startServer, DEFAULT_PORT } = await import('./server.js');
      const port = Number(f.port || DEFAULT_PORT);
      const host = typeof f.host === 'string' ? f.host : config().server.host;
      const srv = startServer(port, host);
      srv.on('listening', () => console.log(`Memi ${VERSION} on http://${host.includes(':') ? `[${host}]` : host}:${port} (data: ${HOME}; config: ${config().file || 'defaults'})`));
      srv.on('error', (e) => { console.error(`amem: cannot listen on ${host}:${port}: ${e.message}`); process.exit(1); });
      return new Promise(() => {});
    }
    case 'project': return print(projectKey(cwd) || '(not in a git repo)');
    case 'config': {
      if (a1 === 'path') return print(configPath() || '(no config file: defaults in use)');
      if (a1 === 'defaults') return print(DEFAULTS);
      if (a1 === 'set' || a1 === 'unset') {
        const target = f.user ? 'user' : f.machine ? 'machine' : undefined;
        if (a1 === 'unset') return print(`saved ${changeConfig({ target, unset: rest }).file}`);
        if (!rest.length || rest.length % 2) throw new Error('usage: amem config set <key> <value> [<key> <value>…] [--user|--machine]');
        const values = {};
        for (let i = 0; i < rest.length; i += 2) {
          let v = rest[i + 1];
          try { v = JSON.parse(v); } catch { /* a plain string, e.g. a path */ }
          values[rest[i]] = v;
        }
        return print(`saved ${changeConfig({ target, values }).file}`);
      }
      const c = config(); // throws with every problem listed when a file is invalid
      if (a1 === 'check') return print(`config ok: ${c.file || 'no file, defaults in use'}${fs.existsSync(c.userFile) ? ` + ${c.userFile}` : ''}`);
      return print(c);
    }
    case 'info': {
      const i = apiInfo();
      if (f.json) return print(i);
      return print([`Memi ${i.version} (Node.js ${i.node})`, `  data:      ${i.dataDir} (${(i.dbBytes / 1048576).toFixed(1)} MB)`,
        `  computer:  ${i.configFile || '(no file, defaults)'}`, `  personal:  ${i.userFile}`,
        `  nodes: ${i.counts.active} active, ${i.counts.inactive} not active · events to consolidate: ${i.counts.pending} · agents: ${i.counts.agents}`].join('\n'));
    }
    case 'rpc': { const { rpcMain } = await import('./rpc.js'); return rpcMain(); }
    case 'version': case '--version': return print(VERSION);
    default: return print(HELP());
  }
}
