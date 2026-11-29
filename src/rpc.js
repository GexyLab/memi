// `amem rpc`: one JSON request on stdin, one JSON reply on stdout. The bridge used by the Memi window
// (memi-tray.exe), so it never has to quote arguments or parse text output.
//   request: {"method": "...", "params": {...}}  or an array of them (one reply each, in order)
//   reply:   {"ok": true, "result": ...}  or  {"ok": false, "error": "..."}
// Everything done here is done by the person at the computer: who = the Memi window, family "user".
import { apiLearn, apiFeedback, apiEdit, apiList, apiShow, apiDigest, apiDigestDone, apiDigestDrop, apiDelete, apiInfo } from './api.js';
import { addAgent, listAgents, revokeAgent } from './store.js';
import { config, loadConfig, changeConfig, DEFAULTS, PERSONAL } from './config.js';
import { USER_FAMILY } from './recall.js';
import { listModules } from './modules.js';

const WHO = { agent: 'memi-window', family: USER_FAMILY };
const plain = (c) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'file' && k !== 'userFile'));

const METHODS = {
  // Effective settings (defaults → computer file → personal file), and the two files.
  configGet: () => {
    const c = loadConfig();
    return { values: plain(c), defaults: DEFAULTS, personal: PERSONAL, machineFile: c.file, userFile: c.userFile };
  },
  configSet: ({ target, values, unset }) => changeConfig({ target, values, unset }),
  list: (p) => apiList({ status: 'all', ...p, full: true }),
  show: (p) => apiShow(p),
  learn: (p) => apiLearn({ basis: 'user-stated', ...p }, WHO),
  edit: (p) => apiEdit(p, WHO),
  feedback: (p) => apiFeedback({ byUser: true, ...p }, WHO),
  retire: ({ id }) => apiEdit({ id, status: 'retired' }, WHO),
  restore: ({ id }) => apiEdit({ id, status: 'active' }, WHO),
  delete: (p) => apiDelete(p),
  digest: (p) => apiDigest({ limit: 1000, ...p }),
  digestDone: (p) => apiDigestDone(p),
  digestDrop: (p) => apiDigestDrop(p),
  agents: () => listAgents(),
  agentAdd: (p) => {
    const token = addAgent({ ...p, family: String(p.family || '').toLowerCase() });
    const base = `http://127.0.0.1:${config().server.port}`;
    return { id: p.id, token, base, proxy: p.upstream ? `${base}/p/${token}${p.style === 'anthropic' ? '' : '/v1'}` : null };
  },
  agentRevoke: ({ id, purge }) => (revokeAgent(id, { purge: !!purge }), { ok: true }),
  info: () => apiInfo(),
  modules: () => listModules(),
};

export function handle(req) {
  try {
    const fn = METHODS[req && req.method];
    if (!fn) throw new Error(`unknown method ${req && req.method}`);
    return { ok: true, result: fn(req.params || {}) ?? null };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}

export async function rpcMain() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  let req;
  try { req = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^﻿/, '') || 'null'); } catch (e) {
    process.stdout.write(JSON.stringify({ ok: false, error: `request is not JSON: ${e.message}` }));
    return;
  }
  process.stdout.write(JSON.stringify(Array.isArray(req) ? req.map(handle) : handle(req)));
}
