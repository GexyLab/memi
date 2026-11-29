// Module discovery and module.json validation. No settings or database here: config.js uses this to validate the
// "modules" settings, so it must not import config.js.
// A module is a folder <modules>/<id>/ with module.json and an entry file (index.js by default). Folders searched:
// MEMI_MODULES (paths separated by the system delimiter) if set, else <package root>/modules (sources) and
// <package root>/../modules (installed: C:\Program Files\Memi\modules next to app\).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from './version.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ID = /^[a-z][a-z0-9-]{1,40}$/;
const SETTING = /^[a-zA-Z][a-zA-Z0-9]{0,40}$/;
const TYPES = new Set(['boolean', 'number', 'integer', 'string', 'enum']);
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;

export function moduleDirs(env = process.env) {
  if (env.MEMI_MODULES) return env.MEMI_MODULES.split(path.delimiter).filter(Boolean).map((d) => path.resolve(d));
  return [path.join(ROOT, 'modules'), path.join(ROOT, '..', 'modules')];
}

const parts = (v) => { const m = SEMVER.exec(String(v)); return m ? [+m[1], +m[2], +m[3]] : null; };
export function compareVersions(a, b) {
  const x = parts(a), y = parts(b);
  if (!x || !y) throw new Error(`not a version: ${!x ? a : b}`);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

// "*", "1.2.3", ">=0.5.0", "^0.5.0", ">=0.5.0 <1.0.0" (all parts must hold).
export function satisfies(version, range) {
  const r = String(range || '*').trim();
  if (r === '*' || r === '') return true;
  return r.split(/\s+/).every((c) => {
    const m = /^(>=|<=|>|<|=|\^)?(.+)$/.exec(c);
    const op = m[1] || '=', want = m[2];
    const d = compareVersions(version, want);
    if (op === '^') {
      const [maj, min] = parts(want);
      const [vmaj, vmin] = parts(version);
      return d >= 0 && (maj > 0 ? vmaj === maj : vmaj === 0 && vmin === min);
    }
    return { '>=': d >= 0, '<=': d <= 0, '>': d > 0, '<': d < 0, '=': d === 0 }[op];
  });
}

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => isPlain(v) && typeof v.en === 'string' && Object.values(v).every((s) => typeof s === 'string');

// Returns the problems of a parsed module.json (empty when valid).
export function checkManifest(m, folder) {
  const errors = [];
  if (!isPlain(m)) return ['module.json must be a JSON object'];
  if (!ID.test(m.id || '')) errors.push('"id" must be lowercase letters, digits and dashes (2-41 chars)');
  else if (folder && m.id !== folder) errors.push(`"id" ${m.id} must match the folder name ${folder}`);
  if (!parts(m.version)) errors.push('"version" must be x.y.z');
  if (m.memi !== undefined) { try { satisfies('0.0.0', m.memi); } catch { errors.push('"memi" must be a version range like ">=0.5.0"'); } }
  if (m.entry !== undefined && (typeof m.entry !== 'string' || m.entry.includes('..') || path.isAbsolute(m.entry))) errors.push('"entry" must be a file inside the module');
  if (!text(m.name)) errors.push('"name" must be { "en": "...", ... }');
  if (m.description !== undefined && !text(m.description)) errors.push('"description" must be { "en": "...", ... }');
  if (m.enabledByDefault !== undefined && typeof m.enabledByDefault !== 'boolean') errors.push('"enabledByDefault" must be true or false');
  if (m.settings !== undefined && !isPlain(m.settings)) errors.push('"settings" must be an object');
  for (const [k, s] of Object.entries(isPlain(m.settings) ? m.settings : {})) {
    const at = `settings.${k}`;
    if (!SETTING.test(k) || k === 'enabled') { errors.push(`"${at}": not a valid setting name`); continue; }
    if (!isPlain(s) || !TYPES.has(s.type)) { errors.push(`"${at}.type" must be one of ${[...TYPES].join(', ')}`); continue; }
    if (s.type === 'enum' && !(Array.isArray(s.options) && s.options.length && s.options.every((o) => typeof o === 'string'))) errors.push(`"${at}.options" must list strings`);
    if (s.label !== undefined && !text(s.label)) errors.push(`"${at}.label" must be { "en": "...", ... }`);
    if (s.help !== undefined && !text(s.help)) errors.push(`"${at}.help" must be { "en": "...", ... }`);
    const e = checkValue(s, s.default);
    if (e) errors.push(`"${at}.default" ${e}`);
  }
  return errors;
}

// Why a value does not fit a setting declaration, or null.
export function checkValue(s, v) {
  switch (s.type) {
    case 'boolean': return typeof v === 'boolean' ? null : 'must be true or false';
    case 'string': return typeof v === 'string' ? null : 'must be a string';
    case 'enum': return s.options.includes(v) ? null : `must be one of ${s.options.join(', ')}`;
    case 'number': case 'integer': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return 'must be a number';
      if (s.type === 'integer' && !Number.isInteger(v)) return 'must be an integer';
      if (s.min !== undefined && v < s.min) return `must be >= ${s.min}`;
      if (s.max !== undefined && v > s.max) return `must be <= ${s.max}`;
      return null;
    }
    default: return 'has an unknown type';
  }
}

// Every module folder found: { id, dir, manifest, status: ok|invalid|incompatible, problem }.
// The first folder wins when two hold the same id. Cached per MEMI_MODULES value.
const cache = new Map();
export function discoverModules(env = process.env) {
  const key = env.MEMI_MODULES || '';
  if (cache.has(key)) return cache.get(key);
  const found = new Map();
  for (const base of moduleDirs(env)) {
    let names = [];
    try { names = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { continue; }
    for (const folder of names) {
      if (found.has(folder)) continue;
      const dir = path.join(base, folder);
      const file = path.join(dir, 'module.json');
      if (!fs.existsSync(file)) continue;
      let manifest = null, problem = null, status = 'ok';
      try { manifest = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { problem = `module.json is not valid JSON: ${e.message}`; }
      if (!problem) { const errs = checkManifest(manifest, folder); if (errs.length) problem = errs.join('; '); }
      if (problem) status = 'invalid';
      else if (!satisfies(VERSION, manifest.memi)) { status = 'incompatible'; problem = `needs Memi ${manifest.memi}, this is ${VERSION}`; }
      else if (!fs.existsSync(path.join(dir, manifest.entry || 'index.js'))) { status = 'invalid'; problem = `entry file ${manifest.entry || 'index.js'} is missing`; }
      // An invalid module.json says nothing reliable: the folder name is its id, and nothing else is used.
      found.set(folder, { id: status === 'invalid' ? folder : manifest.id, dir, manifest: status === 'invalid' ? null : manifest, status, problem });
    }
  }
  const list = [...found.values()];
  cache.set(key, list);
  return list;
}

// Settings declarations of the usable modules: { id: { enabledByDefault, settings } }.
export function moduleSchemas(env = process.env) {
  const out = {};
  for (const m of discoverModules(env)) {
    if (m.status !== 'ok') continue;
    out[m.id] = { enabledByDefault: m.manifest.enabledByDefault !== false, settings: m.manifest.settings || {} };
  }
  return out;
}
