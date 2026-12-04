// Runs one script for tools_run, in its own Node process started with --permission (no files, no child processes,
// no workers) and a clean environment. Node's permission model does not cover the network, so this file closes it
// before the script runs: no fetch/WebSocket, built-in modules only from an allowlist (also through import()), no
// process.binding/dlopen/kill/_debugProcess. The script reaches the outside only through `tools`, whose calls the
// gateway checks against the user's rules one by one.
// Protocol (one JSON message per line): in  { type: 'start', code, tools: [{ server, tool, name }] },
//                                            { type: 'answer', id, ok, value | error }
//                                       out { type: 'call', id, name, args }, { type: 'log', text },
//                                            { type: 'done', value } | { type: 'failed', error }
import module from 'node:module';

const ALLOWED = new Set(['assert', 'buffer', 'crypto', 'events', 'path', 'punycode', 'querystring', 'string_decoder', 'timers', 'url', 'util']);
const bare = (s) => String(s).replace(/^node:/, '').split('/')[0];
module.registerHooks({
  resolve(specifier, context, next) {
    if (module.isBuiltin(specifier) && ALLOWED.has(bare(specifier))) return next(specifier, context);
    throw new Error(`tools_run: import of ${specifier} is not allowed (only tools.* reaches the outside)`);
  },
});

const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const getBuiltin = process.getBuiltinModule;
const lock = (obj, key, value) => { try { Object.defineProperty(obj, key, { value, writable: false, configurable: false }); } catch { /* already locked */ } };
lock(process, 'getBuiltinModule', (id) => { if (ALLOWED.has(bare(id))) return getBuiltin.call(process, id); throw new Error(`tools_run: ${id} is not allowed`); });
for (const k of ['binding', '_linkedBinding', 'dlopen', 'kill', '_debugProcess', '_debugEnd', 'chdir', 'setuid', 'setgid', '_kill', 'openStdin']) lock(process, k, () => { throw new Error(`tools_run: process.${k} is not allowed`); });
for (const k of ['fetch', 'WebSocket', 'EventSource', 'Request', 'Response', 'Headers', 'FormData', 'navigator', 'BroadcastChannel', 'Worker', 'SharedWorker']) { try { delete globalThis[k]; } catch { /* not there */ } lock(globalThis, k, undefined); }

const pending = new Map();
let nextId = 1;
const call = (name, args) => new Promise((resolve, reject) => {
  const id = nextId++;
  pending.set(id, { resolve, reject });
  out({ type: 'call', id, name, args: args ?? {} });
});

const show = (a) => (typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })());
const log = (...a) => out({ type: 'log', text: a.map(show).join(' ') });
const consoleObj = Object.freeze({ log, info: log, warn: log, error: log, debug: log });

async function start({ code, tools }) {
  const api = { call };
  for (const t of tools) {
    (api[t.server] ??= {})[t.tool] = (args) => call(t.name, args);
    api[t.name] = (args) => call(t.name, args);
  }
  Object.freeze(api);
  try {
    const AsyncFunction = (async () => {}).constructor;
    const fn = new AsyncFunction('tools', 'console', '"use strict";\n' + code);
    const value = await fn(api, consoleObj);
    out({ type: 'done', value: value === undefined ? null : value });
  } catch (e) { out({ type: 'failed', error: String(e?.stack || e).split('\n').slice(0, 4).join('\n') }); }
  setImmediate(() => process.exit(0));
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (m.type === 'start') start(m);
    else if (m.type === 'answer') {
      const p = pending.get(m.id);
      if (!p) continue;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.value); else p.reject(new Error(m.error));
    }
  }
});
