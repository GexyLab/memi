// Settings, in layers: defaults → computer file → personal file → environment variables.
// Computer file: MEMI_CONFIG, else %ProgramData%\Memi\config.json (Windows install), else ~/.memi/config.json
// (or the older ~/.agent-memory/config.json), else none. It holds everything; only it may set the service
// settings (server, proxy, dataDir).
// Personal file: <dataDir>/settings.json, the personal groups only (identity, recall, learn, diary). It sits next to
// the memory it shapes, so the service reads it too, and a running process picks up its changes by itself.
// Keys starting with "_" or "$" are ignored (notes: JSON has no comments). Unknown keys and wrong types are errors.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { moduleSchemas, checkValue } from './module-manifest.js';

export const DEFAULTS = {
  dataDir: '~/.memi',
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
  updates: {
    mode: 'auto',          // auto: check and install at start, every checkHours and when the Memi window opens; manual: only on request
    source: 'https://raw.githubusercontent.com/GexyLab/memi/production/', // signed production branch (or a local folder)
    checkHours: 24,
  },
};

export const PERSONAL = ['identity', 'recall', 'learn', 'diary', 'modules'];
export const EVENTS = ['session', 'subagent', 'prompt', 'tool', 'query', 'proxy'];
export const USER_SETTINGS = 'settings.json';
const LEGACY_HOME = '.agent-memory'; // data folder name before 0.4.0
const kindOf = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
const isPlain = (v) => kindOf(v) === 'object';
const isNote = (k) => k.startsWith('_') || k.startsWith('$');

// ~/.memi, or the older ~/.agent-memory while only that one exists (it is moved by the installer when possible).
export function defaultDataDir() {
  const home = os.homedir();
  const now = path.join(home, '.memi'), old = path.join(home, LEGACY_HOME);
  return !fs.existsSync(now) && fs.existsSync(old) ? old : now;
}

export function configPath(env = process.env) {
  if (env.MEMI_CONFIG) return env.MEMI_CONFIG;
  const candidates = [];
  if (process.platform === 'win32') candidates.push(path.join(env.ProgramData || 'C:\\ProgramData', 'Memi', 'config.json'));
  candidates.push(path.join(os.homedir(), '.memi', 'config.json'), path.join(os.homedir(), LEGACY_HOME, 'config.json'));
  return candidates.find((p) => fs.existsSync(p)) || null;
}

// The computer file to write when there is none yet.
export function machinePath(env = process.env) {
  return configPath(env) || (process.platform === 'win32'
    ? path.join(env.ProgramData || 'C:\\ProgramData', 'Memi', 'config.json')
    : path.join(os.homedir(), '.memi', 'config.json'));
}

// Merge `user` into `base`, checking every key against the defaults' shape.
function merge(base, user, where, errors, shape = base) {
  const out = { ...base };
  for (const [k, v] of Object.entries(user)) {
    if (isNote(k)) continue;
    const at = where ? `${where}.${k}` : k;
    const map = /^recall\.(budget|maxItems|minScore|repeatMinutes)$/.test(where);
    if (!(k in shape) && !(map && EVENTS.includes(k))) { errors.push(`unknown setting "${at}"`); continue; }
    const want = k in shape ? kindOf(shape[k]) : 'number';
    if (kindOf(v) !== want) { errors.push(`"${at}" must be ${want === 'array' ? 'an array' : `a ${want}`}`); continue; }
    out[k] = want === 'object' ? merge(base[k], v, at, errors, shape[k]) : v;
  }
  return out;
}

// The "modules" group: { "<id>": { "enabled": bool, "<setting>": value } }, checked against each module's module.json.
// A module that is not installed (or not usable) is ignored, so removing a module never breaks the settings.
function moduleDefaults(schemas) {
  return Object.fromEntries(Object.entries(schemas).map(([id, s]) =>
    [id, { enabled: s.enabledByDefault, ...Object.fromEntries(Object.entries(s.settings).map(([k, d]) => [k, d.default])) }]));
}

function mergeModules(base, user, errors, schemas) {
  if (user === undefined) return base;
  if (!isPlain(user)) { errors.push('"modules" must be an object'); return base; }
  const out = { ...base };
  for (const [id, v] of Object.entries(user)) {
    if (isNote(id) || !schemas[id]) continue;
    if (!isPlain(v)) { errors.push(`"modules.${id}" must be an object`); continue; }
    const m = { ...out[id] };
    for (const [k, val] of Object.entries(v)) {
      if (isNote(k)) continue;
      const at = `modules.${id}.${k}`;
      if (k === 'enabled') { if (typeof val === 'boolean') m.enabled = val; else errors.push(`"${at}" must be true or false`); continue; }
      const decl = schemas[id].settings[k];
      if (!decl) { errors.push(`unknown setting "${at}"`); continue; }
      const e = checkValue(decl, val);
      if (e) errors.push(`"${at}" ${e}`); else m[k] = val;
    }
    out[id] = m;
  }
  return out;
}

export function expandPath(p, env = process.env) {
  return path.resolve(String(p)
    .replace(/%([^%]+)%/g, (m, name) => env[name] ?? env[Object.keys(env).find((x) => x.toLowerCase() === name.toLowerCase())] ?? m)
    .replace(/^~(?=$|[\\/])/, os.homedir()));
}

export function readJsonFile(file, what = 'config') {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { throw new Error(`cannot read ${what} ${file}: ${e.message}`); }
  let obj;
  try { obj = raw.trim() ? JSON.parse(raw) : {}; } catch (e) { throw new Error(`${what} ${file} is not valid JSON: ${e.message}`); }
  if (!isPlain(obj)) throw new Error(`${what} ${file} must be a JSON object`);
  return obj;
}

// `over.machine` / `over.user` replace the files' contents (used to validate a change before writing it).
export function loadConfig(env = process.env, over = {}) {
  const file = configPath(env);
  const errors = [];
  const machine = over.machine || (file ? readJsonFile(file) : {});
  const schemas = moduleSchemas(env);
  const { modules: machineModules, ...machineRest } = machine;
  let c = merge(DEFAULTS, machineRest, '', errors);
  c.modules = mergeModules(moduleDefaults(schemas), machineModules, errors, schemas);
  if (env.AMEM_HOME) c.dataDir = expandPath(env.AMEM_HOME, env);
  else c.dataDir = 'dataDir' in machine ? expandPath(c.dataDir, env) : defaultDataDir();

  const userFile = path.join(c.dataDir, USER_SETTINGS);
  const personal = over.user || (fs.existsSync(userFile) ? readJsonFile(userFile, 'personal settings') : {});
  const perrors = [];
  for (const k of Object.keys(personal)) {
    if (!isNote(k) && !PERSONAL.includes(k)) perrors.push(`"${k}" is a computer setting: set it in ${file || machinePath(env)}`);
  }
  c = merge(c, Object.fromEntries(Object.entries(personal).filter(([k]) => PERSONAL.includes(k) && k !== 'modules')), '', perrors, DEFAULTS);
  c.modules = mergeModules(c.modules, personal.modules, perrors, schemas);
  errors.push(...perrors.map((e) => `${e} (in ${userFile})`));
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
  if (!['auto', 'manual'].includes(c.updates.mode)) errors.push('"updates.mode" must be "auto" or "manual"');
  if (!c.updates.source.trim()) errors.push('"updates.source" must not be empty');
  if (!(c.updates.checkHours >= 1)) errors.push('"updates.checkHours" must be >= 1');
  for (const [group, vals] of Object.entries(c.recall)) {
    for (const [ev, v] of Object.entries(vals)) if (!(v >= 0)) errors.push(`"recall.${group}.${ev}" must be >= 0`);
  }
  if (errors.length) throw new Error(`invalid config${file ? ` ${file}` : ''}:\n  - ${errors.join('\n  - ')}`);
  return Object.freeze({ ...c, file, userFile });
}

export function isLoopback(host) {
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);
}

// ---- changing settings -------------------------------------------------------------------------
// "server.port", "recall.budget.tool"…: must name a setting (a leaf) of the defaults; a group only to remove it.
function checkKey(key, group = false) {
  const parts = String(key).split('.');
  if (parts[0] === 'modules') {
    const schemas = moduleSchemas();
    if (parts.length > 3) throw new Error(`unknown setting "${key}"`);
    if (parts.length > 1 && !schemas[parts[1]]) throw new Error(`unknown module "${parts[1]}" (amem modules lists the installed ones)`);
    if (parts.length === 3 && parts[2] !== 'enabled' && !schemas[parts[1]].settings[parts[2]]) throw new Error(`unknown setting "${key}"`);
    if (parts.length < 3 && !group) throw new Error(`"${key}" is a group: name one of its settings`);
    return parts;
  }
  let shape = DEFAULTS;
  for (let i = 0; i < parts.length; i++) {
    const k = parts[i];
    const map = i === 2 && parts[0] === 'recall' && isPlain(shape) && EVENTS.includes(k);
    if (!isPlain(shape) || (!(k in shape) && !map)) throw new Error(`unknown setting "${key}"`);
    shape = k in shape ? shape[k] : 0;
  }
  if (isPlain(shape) && !group) throw new Error(`"${key}" is a group: name one of its settings`);
  return parts;
}

export const targetOf = (key) => (PERSONAL.includes(String(key).split('.')[0]) ? 'user' : 'machine');

// Writes `values` ({"server.port": 4778}) into the computer ("machine") or personal ("user") file and removes the
// `unset` keys. The whole stack is validated with the change first; other keys and notes are kept.
export function changeConfig({ target, values = {}, unset = [] }, env = process.env) {
  const keys = [...Object.keys(values), ...unset];
  if (!keys.length) throw new Error('nothing to change');
  for (const k of Object.keys(values)) checkKey(k);
  for (const k of unset) checkKey(k, true);
  const t = target || targetOf(keys[0]);
  if (t !== 'user' && t !== 'machine') throw new Error('target must be user or machine');
  if (t === 'user') for (const k of keys) if (targetOf(k) !== 'user') throw new Error(`"${k}" is a computer setting: change it with --machine`);
  const cur = loadConfig(env);
  const file = t === 'user' ? cur.userFile : machinePath(env);
  const doc = fs.existsSync(file) ? readJsonFile(file, t === 'user' ? 'personal settings' : 'config') : {};
  for (const [k, v] of Object.entries(values)) {
    const parts = k.split('.');
    let o = doc;
    for (const p of parts.slice(0, -1)) o = isPlain(o[p]) ? o[p] : (o[p] = {});
    o[parts.at(-1)] = v;
  }
  for (const k of unset) {
    const parts = k.split('.');
    const chain = [doc];
    for (const p of parts.slice(0, -1)) { const n = chain.at(-1)?.[p]; chain.push(isPlain(n) ? n : undefined); }
    if (chain.at(-1)) delete chain.at(-1)[parts.at(-1)];
    for (let i = parts.length - 2; i >= 0; i--) if (chain[i + 1] && !Object.keys(chain[i + 1]).length) delete chain[i][parts[i]];
  }
  loadConfig(env, t === 'user' ? { user: doc } : { machine: doc }); // throws, nothing written, when the result is invalid
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n');
  fs.renameSync(tmp, file);
  cached = undefined;
  return { file, target: t };
}

// ---- the settings in use -----------------------------------------------------------------------
// Loaded once. A long-running process (the service) re-reads the personal file when it changes, at most once
// a second; the computer settings stay as they were at start (changing them needs a restart).
let cached, stamp, checked = 0;
const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

export function config() {
  if (!cached) {
    cached = loadConfig();
    stamp = mtime(cached.userFile); checked = Date.now();
    return cached;
  }
  if (Date.now() - checked >= 1000) {
    checked = Date.now();
    const m = mtime(cached.userFile);
    if (m !== stamp) {
      stamp = m;
      try {
        const fresh = loadConfig();
        cached = Object.freeze({ ...cached, ...Object.fromEntries(PERSONAL.map((k) => [k, fresh[k]])) });
      } catch (e) { console.error(`memi: personal settings not applied, keeping the previous ones: ${e.message}`); }
    }
  }
  return cached;
}
