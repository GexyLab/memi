// amem — command line for agents with a shell (Claude Code, Codex, Gemini CLI…) and for setup.
import { apiRecall, apiLearn, apiFeedback, apiRecord, apiDigest, apiDigestDone, apiList, apiShow, apiEdit } from './api.js';
import { addAgent, listAgents, revokeAgent, link } from './store.js';
import { localWho } from './who.js';
import { projectKey } from './context.js';
import { HOME } from './db.js';
import { exportText } from './export.js';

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

const HELP = `amem — Memi, Agentic Memory (data: ${HOME})
  learn "<condition → action>" --why "<reason>" --basis user-correction|user-stated|own-error|observation
        [--scope person|env|project|agent] [--kind rule|fact|pointer|open] [--kw a,b] [--cmd <regex>]...
        [--path <glob>]... [--tool Bash] [--supersedes <id>] [--always] [--expires <iso>] [--force]
  ok <id> [--user] ["reason"]        rule proved right (--user: the user said so)
  no <id> "reason" [--user]          rule wrong or stale
  edit <id> [--text ..] [--why ..] [--kw ..] [--cmd ..] [--path ..]    retire <id>
  recall "<request>" [--command ..] [--path ..] [--cwd ..]           what would be injected
  record <correction|approval|observation|summary> "<text>"
  digest [--all] [--json]            raw events to consolidate;  digest done <ids…|all>
  list [--kind ..] [--scope ..] [--project ..] [--from <family>] [--status all]    show <id>
  agent add <id> --family <claude|chatgpt|deepseek|gemini|local|lilos> [--name ..] [--perms r|rw]
        [--upstream <api origin> --style openai|anthropic]     agent list | agent revoke <id> [--purge]
  export [--project <key>] [--family <f>]    snapshot for AGENTS.md / GEMINI.md / system prompts
  serve [--port 4777]                HTTP: REST /v1, MCP /mcp, proxy /p/<token>/
  project                            project key of the current directory
Identity: env AMEM_AGENT / AMEM_FAMILY (default claude-code / claude).`;

export async function main(argv) {
  const { pos, f } = parse(argv);
  const who = localWho({ agent: f.agent, family: f.family && pos[0] !== 'agent' && pos[0] !== 'export' ? f.family : undefined });
  const cwd = f.cwd || process.cwd();
  const print = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 1));
  const [cmd, a1, ...rest] = pos;
  switch (cmd) {
    case 'learn': {
      const r = apiLearn({ text: a1, why: f.why, basis: f.basis || 'observation', scope: f.scope, kind: f.kind, kw: f.kw, cmd: f.cmd, path: f.path, tool: f.tool,
        always: !!f.always, supersedes: f.supersedes, expires: f.expires, force: !!f.force, cwd, project: f.project, links: f.see ? { see: f.see } : undefined }, who);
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
      if (Object.keys(tr).length) patch.triggers = tr;
      if (f.see) for (const d of f.see) link(a1, d, 'see');
      const n = apiEdit({ id: a1, ...patch });
      return print(`[${n.id}] ${n.text}`);
    }
    case 'retire': apiEdit({ id: a1, status: 'retired' }); return print(`[${a1}] retired`);
    case 'recall': {
      const r = apiRecall({ event: f.event || 'query', query: a1 || '', prompt: f.event === 'prompt' ? a1 : undefined, command: f.command,
        paths: f.path || [], tool: f.tool?.[0], cwd, dryRun: true }, who);
      return print(f.json ? r : r.text || '(nothing relevant)');
    }
    case 'record': return print(apiRecord({ kind: a1, text: rest.join(' '), cwd }, who));
    case 'digest': {
      if (a1 === 'done') { apiDigestDone({ ids: rest[0] === 'all' ? 'all' : rest }); return print('ok'); }
      const evs = apiDigest({ all: !!f.all });
      if (f.json) return print(evs);
      if (!evs.length) return print('nothing to consolidate');
      return print(evs.map((e) => `#${e.id} ${e.ts} ${e.agent}${e.project ? ' ' + e.project : ''} ${e.flag || e.kind}: ${e.text.replace(/\s+/g, ' ').slice(0, 400)}${e.before ? `\n    ↳ after assistant said: ${e.before.replace(/\s+/g, ' ').slice(-240)}` : ''}`).join('\n'));
    }
    case 'list': return print(apiList({ kind: f.kind, scope: f.scope, project: f.project, status: f.status, from: f.from })
      .map((n) => `[${n.id}] ${n.kind}/${n.scope}${n.scope_key ? ':' + n.scope_key : ''} ${n.source_family} t${n.trust.toFixed(2)} f${n.fired} +${n.confirmed}-${n.contradicted}${n.status !== 'active' ? ' ' + n.status : ''} ${n.text.slice(0, 120)}`).join('\n'));
    case 'show': return print(apiShow({ id: a1 }));
    case 'agent': {
      if (a1 === 'add') {
        const id = rest[0];
        const token = addAgent({ id, name: f.name, family: String(f.family || '').toLowerCase(), perms: f.perms || 'rw', upstream: f.upstream, style: f.style });
        return print(`agent ${id} ready.\n  token: ${token}\n  REST/MCP: Authorization: Bearer ${token}  (http://127.0.0.1:4777/v1/…, /mcp)` +
          (f.upstream ? `\n  proxy base URL: http://127.0.0.1:4777/p/${token}${f.style === 'anthropic' ? '' : '/v1'}  (keep the client's own API key)` : '') +
          '\n  the token is shown only now.');
      }
      if (a1 === 'revoke') { revokeAgent(rest[0], { purge: !!f.purge }); return print(`revoked ${rest[0]}`); }
      return print(listAgents());
    }
    case 'export': return print(exportText({ project: f.project || projectKey(cwd), family: f.family || who.family }));
    case 'serve': {
      const { startServer, DEFAULT_PORT } = await import('./server.js');
      const port = Number(f.port || DEFAULT_PORT);
      startServer(port).on('listening', () => console.log(`Memi on http://127.0.0.1:${port}`));
      return new Promise(() => {});
    }
    case 'project': return print(projectKey(cwd) || '(not in a git repo)');
    default: return print(HELP);
  }
}
