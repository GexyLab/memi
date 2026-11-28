// Settings: defaults, overridden by a JSON file, overridden by env vars.
// File lookup: MEMI_CONFIG, else %ProgramData%\Memi\config.json (Windows install), else
// ~/.agent-memory/config.json, else defaults only. Keys starting with "_" or "$" are ignored
// (use them for notes: JSON has no comments). Unknown keys and wrong types are errors.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULTS = {
  dataDir: '~/.agent-memory',
  server: {
    host: '127.0.0.1',     // address the HTTP service listens on
    port: 4777,
    allowRemote: false,    // must be true to listen on a non-loopback address
    allowedHosts: [],      // extra Host header names accepted besides loopback ones
    maxBodyMB: 8,
  },
  proxy: { enabled: true },
  identity: { agent: 'claude-code', family: 'claude' }, // default caller for CLI and stdio MCP
  recall: {
    budget: { session: 3200, subagent: 1200, prompt: 1600, tool: 900, query: 2400, proxy: 2600 },
    maxItems: { session: 30, subagent: 8, prompt: 6, tool: 4, query: 12, proxy: 14 },
    minScore: { prompt: 0.2, tool: 0.3, query: 0.12, proxy: 0.2 },
    repeatMinutes: { prompt: 45, tool: 10 },
  },
  learn: { mergeSimilarity: 0.75 },
  diary: { retentionDays: 60, digestNotice: 8 },
};

const EVENTS = ['session', 'subagent', 'prompt', 'tool', 'query', 'proxy'];
const kindOf = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
const isPlain = (v) => kindOf(v) === 'object';

export function configPath(env = process.env) {
  if (env.MEMI_CONFIG) return env.MEMI_CONFIG;
  const candidates = [];
  if (process.platform === 'win32') candidates.push(path.join(env.ProgramData || 'C:\\ProgramData', 'Memi', 'config.json'));
  candidates.push(path.join(os.homedir(), '.agent-memory', 'config.json'));
  return candidates.find((p) => fs.existsSync(p)) || null;
}

// Merge `user` into `base`, checking every key against the defaults' shape.
function merge(base, user, where, errors) {
  const out = { ...base };
  for (const [k, v] of Object.entries(user)) {
    if (k.startsWith('_') || k.startsWith('$')) continue;
    const at = where ? `${where}.${k}` : k;
    const map = /^recall\.(budget|maxItems|minScore|repeatMinutes)$/.test(where);
    if (!(k in base) && !(map && EVENTS.includes(k))) { errors.push(`unknown setting "${at}"`); continue; }
    const want = k in base ? kindOf(base[k]) : 'number';
    if (kindOf(v) !== want) { errors.push(`"${at}" must be ${want === 'array' ? 'an array' : `a ${want}`}`); continue; }
    out[k] = want === 'object' ? merge(base[k], v, at, errors) : v;
  }
  return out;
}

export function expandPath(p, env = process.env) {
  return path.resolve(String(p)
    .replace(/%([^%]+)%/g, (m, name) => env[name] ?? env[Object.keys(env).find((x) => x.toLowerCase() === name.toLowerCase())] ?? m)
    .replace(/^~(?=$|[\\/])/, os.homedir()));
}

export function loadConfig(env = process.env) {
  const file = configPath(env);
  const errors = [];
  let user = {};
  if (file) {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { throw new Error(`cannot read config ${file}: ${e.message}`); }
    try { user = raw.trim() ? JSON.parse(raw) : {}; } catch (e) { throw new Error(`config ${file} is not valid JSON: ${e.message}`); }
    if (!isPlain(user)) throw new Error(`config ${file} must be a JSON object`);
  }
  const c = merge(DEFAULTS, user, '', errors);
  if (env.AMEM_HOME) c.dataDir = env.AMEM_HOME;
  if (env.AMEM_PORT) c.server = { ...c.server, port: Number(env.AMEM_PORT) };

  const s = c.server;
  if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) errors.push('"server.port" must be an integer 1-65535');
  if (!s.host.trim()) errors.push('"server.host" must not be empty');
  if (!isLoopback(s.host) && !s.allowRemote) errors.push(`"server.host" ${s.host} is not a loopback address: set "server.allowRemote": true to expose memory to the network`);
  if (s.allowedHosts.some((h) => typeof h !== 'string' || !h.trim())) errors.push('"server.allowedHosts" must contain host names');
  if (!(s.maxBodyMB > 0 && s.maxBodyMB <= 256)) errors.push('"server.maxBodyMB" must be > 0 and <= 256');
  if (!c.identity.agent.trim() || !c.identity.family.trim()) errors.push('"identity.agent" and "identity.family" must not be empty');
  if (!(c.learn.mergeSimilarity > 0 && c.learn.mergeSimilarity <= 1)) errors.push('"learn.mergeSimilarity" must be > 0 and <= 1');
  if (!(c.diary.retentionDays >= 1)) errors.push('"diary.retentionDays" must be >= 1');
  if (!(c.diary.digestNotice >= 1)) errors.push('"diary.digestNotice" must be >= 1');
  for (const [group, vals] of Object.entries(c.recall)) {
    for (const [ev, v] of Object.entries(vals)) if (!(v >= 0)) errors.push(`"recall.${group}.${ev}" must be >= 0`);
  }
  if (errors.length) throw new Error(`invalid config${file ? ` ${file}` : ''}:\n  - ${errors.join('\n  - ')}`);
  c.dataDir = expandPath(c.dataDir, env);
  return Object.freeze({ ...c, file });
}

export function isLoopback(host) {
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);
}

let cached;
export function config() {
  return (cached ||= loadConfig());
}
