// Online updates of Memi and its modules from the production branch (design/modules-and-updates.md).
//
// The production branch holds manifest.json, manifest.sig (Ed25519 signature of manifest.json's bytes), memi/ (a copy
// of the install folder, C:\Program Files\Memi) and modules/<id>/. Big third-party files (node.exe, the service
// wrapper) are not in the branch: the manifest gives their download URL and SHA-256.
//
// Manifest (format 1):
//   { format, published, memi: { version, needsInstaller?, files: { "<path>": { sha256, size, url? } } },
//     modules: { "<id>": { version, memi?, files: { "<path in module>": { sha256, size } } } } }
// Paths use "/" and are relative to the install folder (memi files) or to the module folder.
//
// An update: verify the manifest, compare SHA-256 of local files, download what differs, verify every file, build a
// full candidate copy and run `amem selftest` on it, then swap file by file keeping the old ones in .update\previous
// (with a journal, so a rollback restores exactly what was there).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compareVersions } from './module-manifest.js';
import { PUBLIC_KEY } from './update-key.js';

export const FORMAT = 1;
const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Files whose change needs the whole service restarted, not only the `amem serve` child.
const SERVICE_FILES = new Set(['node/node.exe', 'memi-service.exe', 'memi-service.xml',
  'app/src/supervisor.js', 'app/src/update.js', 'app/src/update-key.js', 'app/src/module-manifest.js']);

// The install folder (parent of app\), or null when running from a source checkout.
export function installRoot() {
  return path.basename(APP).toLowerCase() === 'app' && fs.existsSync(path.join(APP, '..', 'memi-service.xml')) ? path.dirname(APP) : null;
}

export function stateDir(env = process.env) {
  if (env.MEMI_STATE_DIR) return env.MEMI_STATE_DIR; // tests
  return process.platform === 'win32' ? path.join(env.ProgramData || 'C:\\ProgramData', 'Memi', 'state') : path.join(os.homedir(), '.memi', 'state');
}

export function readState(dir = stateDir()) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'update.json'), 'utf8')); } catch { return {}; }
}

// Best effort: a process without write access (the CLI run by a user) just does not record.
export function writeState(patch, dir = stateDir()) {
  const next = { ...readState(dir), ...patch };
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `update.json.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(next, null, 1));
    fs.renameSync(tmp, path.join(dir, 'update.json'));
  } catch { /* read-only for this account */ }
  return next;
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
export function sha256File(file) {
  try { return sha256(fs.readFileSync(file)); } catch { return null; }
}

// A manifest path: forward slashes, no "..", not absolute.
function safeRel(p) {
  if (typeof p !== 'string' || !p || p.includes('\\') || p.startsWith('/') || /^[a-zA-Z]:/.test(p)
    || p.split('/').some((s) => s === '' || s === '.' || s === '..')) throw new Error(`unsafe path in manifest: ${JSON.stringify(p)}`);
  return p;
}

function walk(dir, base = dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out);
    else if (e.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

const fileEntry = (file) => { const b = fs.readFileSync(file); return { sha256: sha256(b), size: b.length }; };

// ---- publishing side (used by scripts/publish.mjs and the tests) ---------------------------------------------
// Builds the manifest of a production folder (memi/, modules/). `external`: { "<path>": { url, sha256, size } }.
export function buildManifest(prodDir, { published = new Date().toISOString(), needsInstaller, external = {} } = {}) {
  const memiDir = path.join(prodDir, 'memi');
  const pkg = JSON.parse(fs.readFileSync(path.join(memiDir, 'app', 'package.json'), 'utf8'));
  const files = {};
  for (const rel of walk(memiDir).sort()) files[safeRel(rel)] = fileEntry(path.join(memiDir, rel));
  for (const [rel, e] of Object.entries(external)) files[safeRel(rel)] = { sha256: e.sha256, size: e.size, url: e.url };
  const modules = {};
  const modDir = path.join(prodDir, 'modules');
  for (const id of (fs.existsSync(modDir) ? fs.readdirSync(modDir) : []).sort()) {
    const dir = path.join(modDir, id);
    if (!fs.statSync(dir).isDirectory()) continue;
    const man = JSON.parse(fs.readFileSync(path.join(dir, 'module.json'), 'utf8'));
    const mf = {};
    for (const rel of walk(dir).sort()) mf[safeRel(rel)] = fileEntry(path.join(dir, rel));
    modules[id] = { version: man.version, ...(man.memi ? { memi: man.memi } : {}), files: mf };
  }
  return { format: FORMAT, published, memi: { version: pkg.version, ...(needsInstaller ? { needsInstaller } : {}), files }, modules };
}

export const signManifest = (bytes, privateKeyPem) => crypto.sign(null, Buffer.from(bytes), crypto.createPrivateKey(privateKeyPem)).toString('base64');

export function verifyManifest(bytes, signatureB64, publicKeyPem) {
  try { return crypto.verify(null, Buffer.from(bytes), crypto.createPublicKey(publicKeyPem), Buffer.from(String(signatureB64).trim(), 'base64')); } catch { return false; }
}

// ---- reading the source --------------------------------------------------------------------------------------
// `source`: an https URL ending with the branch folder (raw.githubusercontent.com/<owner>/<repo>/production/) or a
// local folder (tests, offline copies).
async function fetchFrom(source, rel) {
  if (/^https?:\/\//i.test(source)) {
    const url = new URL(rel, source.endsWith('/') ? source : `${source}/`);
    return fetchUrl(url.href);
  }
  return fs.readFileSync(path.join(source, ...rel.split('/')));
}

async function fetchUrl(url) {
  if (!/^https:\/\//i.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/i.test(url)) throw new Error(`refused: not an https address: ${url}`);
  let last;
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': 'Memi-updater', 'cache-control': 'no-cache' } });
      if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) { last = e; }
  }
  throw last;
}

function checkShape(m) {
  if (!m || m.format !== FORMAT) throw new Error(`unsupported manifest format ${m?.format}: this Memi reads format ${FORMAT} (install a newer Memi)`);
  if (!m.memi || typeof m.memi.version !== 'string' || !m.memi.files) throw new Error('manifest without memi version or files');
  for (const [rel, f] of Object.entries(m.memi.files)) {
    safeRel(rel);
    if (!/^[0-9a-f]{64}$/.test(f.sha256) || !(f.size >= 0)) throw new Error(`manifest entry ${rel} has no valid sha256/size`);
  }
  for (const [id, mod] of Object.entries(m.modules || {})) {
    if (!/^[a-z][a-z0-9-]{1,40}$/.test(id)) throw new Error(`bad module id in manifest: ${id}`);
    for (const [rel, f] of Object.entries(mod.files || {})) {
      safeRel(rel);
      if (!/^[0-9a-f]{64}$/.test(f.sha256) || f.url) throw new Error(`manifest entry modules/${id}/${rel} is not valid`);
    }
  }
  return m;
}

// Downloads manifest.json and manifest.sig, verifies the signature, returns the manifest.
export async function readManifest({ source, publicKey = PUBLIC_KEY }) {
  if (!publicKey) throw new Error('this Memi has no update key: online updates are off (install Memi from the official installer)');
  const raw = await fetchFrom(source, 'manifest.json');
  const sig = (await fetchFrom(source, 'manifest.sig')).toString('utf8');
  if (!verifyManifest(raw, sig, publicKey)) throw new Error('manifest signature is not valid: update refused');
  return checkShape(JSON.parse(raw.toString('utf8')));
}

// ---- planning ------------------------------------------------------------------------------------------------
export function localVersions(root) {
  let memi = null;
  try { memi = JSON.parse(fs.readFileSync(path.join(root, 'app', 'package.json'), 'utf8')).version; } catch { /* none */ }
  const modules = {};
  const dir = path.join(root, 'modules');
  for (const id of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    try { modules[id] = JSON.parse(fs.readFileSync(path.join(dir, id, 'module.json'), 'utf8')).version; } catch { /* not a module */ }
  }
  return { memi, modules };
}

export function restartKind(rels) {
  if (rels.some((r) => SERVICE_FILES.has(r))) return 'service';
  if (rels.some((r) => r.startsWith('app/') || r.startsWith('modules/'))) return 'child';
  return 'none';
}

// What an update would change. `blocked`: 'installer' | 'downgrade' | 'failed-before' | null.
export function planUpdate(manifest, { root, state = {} }) {
  const local = localVersions(root);
  const want = new Map(); // rel → { sha256, size, from }
  for (const [rel, f] of Object.entries(manifest.memi.files)) want.set(rel, { ...f, from: f.url ? { url: f.url } : { rel: `memi/${rel}` } });
  for (const [id, mod] of Object.entries(manifest.modules || {})) {
    for (const [r, f] of Object.entries(mod.files)) want.set(`modules/${id}/${r}`, { ...f, from: { rel: `modules/${id}/${r}` } });
  }
  const files = [];
  for (const [rel, f] of want) if (sha256File(path.join(root, ...rel.split('/'))) !== f.sha256) files.push({ rel, ...f });
  // Memi owns everything under app\ and modules\: what the manifest does not list there goes away.
  const remove = [];
  for (const top of ['app', 'modules']) {
    for (const r of walk(path.join(root, top))) { const rel = `${top}/${r}`; if (!want.has(rel)) remove.push(rel); }
  }
  const modules = [];
  for (const id of new Set([...Object.keys(local.modules), ...Object.keys(manifest.modules || {})])) {
    const from = local.modules[id] || null, to = manifest.modules?.[id]?.version || null;
    if (from !== to || files.some((f) => f.rel.startsWith(`modules/${id}/`)) || remove.some((r) => r.startsWith(`modules/${id}/`))) modules.push({ id, from, to });
  }
  let blocked = null;
  if (manifest.memi.needsInstaller && local.memi && compareVersions(local.memi, manifest.memi.needsInstaller) < 0) blocked = 'installer';
  else if (local.memi && compareVersions(manifest.memi.version, local.memi) < 0) blocked = 'downgrade';
  else if ((state.skip || []).includes(manifest.published)) blocked = 'failed-before';
  const upToDate = !files.length && !remove.length;
  return {
    published: manifest.published, memi: { from: local.memi, to: manifest.memi.version, needsInstaller: manifest.memi.needsInstaller || null },
    modules, files, remove, blocked, upToDate, restart: restartKind([...files.map((f) => f.rel), ...remove]),
    bytes: files.reduce((n, f) => n + f.size, 0),
  };
}

// ---- applying ------------------------------------------------------------------------------------------------
const abs = (root, rel) => path.join(root, ...rel.split('/'));
function move(from, to) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to); }
function copyDir(from, to) { if (fs.existsSync(from)) fs.cpSync(from, to, { recursive: true }); }
function pruneEmpty(dir, stop) {
  for (let d = dir; d.length > stop.length && d.startsWith(stop); d = path.dirname(d)) {
    try { if (fs.readdirSync(d).length) return; fs.rmdirSync(d); } catch { return; }
  }
}

function lock(root) {
  const file = path.join(root, '.update', 'lock');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    const st = fs.statSync(file);
    if (Date.now() - st.mtimeMs < 30 * 60e3) throw new Error('another update is running');
    fs.rmSync(file, { force: true });
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
  return () => fs.rmSync(file, { force: true });
}

// Runs `amem selftest` on a full candidate copy (current files + downloaded ones − removed ones).
function selftest(root, work, plan, incoming) {
  const cand = path.join(work, 'candidate');
  copyDir(path.join(root, 'app'), path.join(cand, 'app'));
  copyDir(path.join(root, 'modules'), path.join(cand, 'modules'));
  fs.mkdirSync(path.join(cand, 'modules'), { recursive: true });
  for (const r of plan.remove) fs.rmSync(abs(cand, r), { force: true });
  for (const f of plan.files) if (f.rel.startsWith('app/') || f.rel.startsWith('modules/')) { fs.mkdirSync(path.dirname(abs(cand, f.rel)), { recursive: true }); fs.copyFileSync(abs(incoming, f.rel), abs(cand, f.rel)); }
  const node = plan.files.some((f) => f.rel === 'node/node.exe') ? abs(incoming, 'node/node.exe')
    : fs.existsSync(abs(root, 'node/node.exe')) ? abs(root, 'node/node.exe') : process.execPath;
  let out;
  try {
    out = execFileSync(node, ['--no-warnings', path.join(cand, 'app', 'bin', 'amem.js'), 'selftest', '--json'], {
      env: { ...process.env, MEMI_MODULES: path.join(cand, 'modules'), AMEM_HOME: path.join(work, 'selftest-home') },
      timeout: 120e3, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    }).toString();
  } catch (e) { throw new Error(`the new version failed its self-test: ${String(e.stderr || e.message).trim().split('\n').slice(0, 6).join(' | ')}`); }
  const r = JSON.parse(out);
  if (r.version !== plan.memi.to) throw new Error(`self-test reports version ${r.version}, expected ${plan.memi.to}`);
  const bad = r.modules.filter((m) => m.status === 'error' || m.status === 'invalid');
  if (bad.length) throw new Error(`self-test: module ${bad.map((m) => `${m.id} (${m.problem})`).join(', ')} does not load`);
}

// Downloads, verifies, tests and swaps. Throws before touching the install folder when anything is wrong.
export async function applyUpdate(plan, { root, source, test = true }) {
  if (plan.blocked) throw new Error(`update blocked: ${plan.blocked}`);
  if (plan.upToDate) return { applied: false };
  const unlock = lock(root);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = path.join(root, '.update');
  const work = path.join(base, stamp);
  const incoming = path.join(work, 'new');
  try {
    fs.rmSync(path.join(base, 'trash'), { recursive: true, force: true }); // old files of running programs, free by now
    for (const f of plan.files) {
      const buf = f.from.url ? await fetchUrl(f.from.url) : await fetchFrom(source, f.from.rel);
      if (buf.length !== f.size || sha256(buf) !== f.sha256) throw new Error(`downloaded ${f.rel} does not match the manifest: update refused`);
      fs.mkdirSync(path.dirname(abs(incoming, f.rel)), { recursive: true });
      fs.writeFileSync(abs(incoming, f.rel), buf);
    }
    if (test) selftest(root, work, plan, incoming);

    const prev = path.join(base, 'previous');
    fs.rmSync(prev, { recursive: true, force: true });
    const journal = { ts: stamp, published: plan.published, from: plan.memi.from, to: plan.memi.to, modules: plan.modules, restart: plan.restart, phase: 'swapping', entries: [] };
    const writeJournal = () => fs.writeFileSync(path.join(base, 'journal.json'), JSON.stringify(journal, null, 1));
    writeJournal();
    try {
      const adds = new Set(plan.files.map((f) => f.rel));
      for (const rel of [...adds, ...plan.remove]) {
        const dst = abs(root, rel);
        const had = fs.existsSync(dst);
        if (had) move(dst, abs(prev, rel));
        journal.entries.push({ rel, had, added: adds.has(rel) });
        if (adds.has(rel)) move(abs(incoming, rel), dst);
        else pruneEmpty(path.dirname(dst), root);
      }
    } catch (e) {
      writeJournal();
      rollback(root);
      throw new Error(`could not replace the files (${e.message}): the previous version was put back`);
    }
    journal.phase = 'done';
    writeJournal();
    return { applied: true, journal, restart: plan.restart };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    unlock();
  }
}

// Puts back the files the last update replaced or removed, and takes away the ones it added.
export function rollback(root) {
  const base = path.join(root, '.update');
  const file = path.join(base, 'journal.json');
  if (!fs.existsSync(file)) throw new Error('nothing to roll back: no update journal');
  const journal = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (journal.phase === 'rolled-back') throw new Error('the last update was already rolled back');
  const prev = path.join(base, 'previous');
  const trash = path.join(base, 'trash', `${Date.now()}`);
  for (const e of [...journal.entries].reverse()) {
    const dst = abs(root, e.rel);
    if (e.added && fs.existsSync(dst)) {
      try { fs.rmSync(dst); } catch { move(dst, abs(trash, e.rel)); } // a running .exe can be renamed, not deleted
    }
    if (e.had && fs.existsSync(abs(prev, e.rel))) move(abs(prev, e.rel), dst);
    if (!e.had) pruneEmpty(path.dirname(dst), root);
  }
  journal.phase = 'rolled-back';
  fs.writeFileSync(file, JSON.stringify(journal, null, 1));
  return journal;
}

// ---- health --------------------------------------------------------------------------------------------------
// Waits until /health answers with `version` (true) or the time runs out (false).
export async function waitHealthy(version, { host, port, timeoutMs = 60e3 }) {
  const h = ['0.0.0.0', '::', '[::]'].includes(host) ? '127.0.0.1' : host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(`http://${h}:${port}/health`, { signal: AbortSignal.timeout(2500) });
      if (r.ok && (await r.json()).version === version) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}
