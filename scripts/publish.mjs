#!/usr/bin/env node
// Publishing Memi (design/modules-and-updates.md). In chat: «pubblica dev» → dev, «pubblica prod» / «pubblica production» → prod.
//
//   node scripts/publish.mjs keygen [--force]
//       creates the Ed25519 signing key in %USERPROFILE%\.memi-publish\ (never in the repo) and writes its public half
//       into src/update-key.js
//   node scripts/publish.mjs dev --message "<commit message>" (<path>… | --all) [--staged]
//       runs the tests, commits the given paths (only those: other work in the tree stays out) and pushes development;
//       --staged also commits what is already staged (hunks staged by hand)
//   node scripts/publish.mjs prod [--yes] [--skip-ci] [--needs-installer x.y.z]
//       builds the production branch from the pushed development commit (never from the working tree), checks that
//       every changed part has a higher version and a CHANGELOG entry, prints a summary and stops; with --yes it signs
//       the manifest, pushes production and, when the Memi version changed, tags vX.Y.Z (the release workflow then
//       publishes the installer)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY_FILE = path.join(os.homedir(), '.memi-publish', 'signing-key.pem');
const DEV = 'development', PROD = 'production';

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: REPO, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts });
// Never let git change line endings here: the manifest's SHA-256 must match the bytes GitHub serves.
const git = (args, opts) => run('git', ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', ...args], opts).trim();
const fail = (msg) => { const e = new Error(msg); e.publish = true; throw e; };

function parse(argv) {
  const pos = [], f = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, inline] = a.slice(2).split(/=(.*)/s);
      f[k] = inline !== undefined ? inline : argv[i + 1] && !argv[i + 1].startsWith('--') && ['message', 'needs-installer'].includes(k) ? argv[++i] : true;
    } else pos.push(a);
  }
  return { pos, f };
}

// ---- keygen ------------------------------------------------------------------------------------------------
export function keyModuleText(publicKeyPem) {
  return `// Public key that signs the production branch's manifest.json (Ed25519, PEM). Written by
// \`node scripts/publish.mjs keygen\`; the private key stays on the publisher's computer, outside the repository.
// While it is null this Memi accepts no online update.
export const PUBLIC_KEY = \`${publicKeyPem.trim()}
\`;
`;
}

function keygen(f) {
  if (fs.existsSync(KEY_FILE) && !f.force) fail(`a signing key already exists: ${KEY_FILE} (--force replaces it: installed Memi would then refuse updates until reinstalled)`);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
  fs.writeFileSync(KEY_FILE, privateKey, { mode: 0o600 });
  fs.writeFileSync(path.join(REPO, 'src', 'update-key.js'), keyModuleText(publicKey));
  return `signing key written to ${KEY_FILE}\npublic key written to src/update-key.js (commit it)\nBACK UP the private key: without it no update can be published to the Memi already installed.`;
}

// ---- tests ---------------------------------------------------------------------------------------------------
function testFiles(root) {
  const out = fs.readdirSync(path.join(root, 'test')).filter((n) => n.endsWith('.test.js')).map((n) => path.join(root, 'test', n));
  const mods = path.join(root, 'modules');
  for (const id of fs.existsSync(mods) ? fs.readdirSync(mods) : []) {
    const t = path.join(mods, id, 'test');
    if (fs.existsSync(t)) for (const n of fs.readdirSync(t)) if (n.endsWith('.test.js')) out.push(path.join(t, n));
  }
  return out;
}

function runTests(root) {
  execFileSync(process.execPath, ['--no-warnings', '--test', ...testFiles(root)], { cwd: root, stdio: 'inherit' });
}

function checkIdentity() {
  for (const k of ['user.name', 'user.email']) {
    let v = '';
    try { v = git(['config', '--local', k]); } catch { /* not set: good */ }
    if (v) fail(`git config --local ${k} is set (${v}): this repository must use the global identity`);
  }
  return git(['var', 'GIT_AUTHOR_IDENT']).replace(/\s+\d+\s+[+-]\d{4}$/, '');
}

// ---- dev -----------------------------------------------------------------------------------------------------
function dev(pos, f) {
  if (git(['branch', '--show-current']) !== DEV) fail(`switch to the ${DEV} branch first`);
  if (typeof f.message !== 'string' || !f.message.trim()) fail('--message "<commit message>" is required');
  if (!pos.length && !f.all) fail('name the paths to commit (only this work), or --all');
  const author = checkIdentity();
  const already = git(['diff', '--cached', '--name-only']).split('\n').filter(Boolean);
  // --staged: what is already staged belongs to this commit too (e.g. only some hunks of a file another session also edits).
  if (already.length && !f.all && !f.staged) {
    const inside = (p) => pos.some((x) => p === x.replace(/\\/g, '/') || p.startsWith(x.replace(/\\/g, '/').replace(/\/?$/, '/')));
    const foreign = already.filter((p) => !inside(p));
    if (foreign.length) fail(`already staged and not in the given paths (another session's work?): ${foreign.join(', ')}`);
  }
  runTests(REPO);
  git(['add', '-A', '--', ...(f.all ? ['.'] : pos)]);
  const staged = git(['diff', '--cached', '--name-only']).split('\n').filter(Boolean);
  if (staged.length) git(['commit', '-q', '-F', '-'], { input: f.message.trim() + '\n' });
  const ahead = Number(git(['rev-list', '--count', `origin/${DEV}..HEAD`]) || 0);
  if (!ahead) return 'nothing to publish: development is up to date';
  git(['push', '-q', 'origin', DEV]);
  const sha = git(['rev-parse', '--short', 'HEAD']);
  return `published ${sha} on ${DEV} as ${author} (${staged.length} files in the last commit, ${ahead} commit(s) pushed)\ntests on GitHub: https://github.com/GexyLab/memi/actions/workflows/test.yml`;
}

// ---- prod: what changed --------------------------------------------------------------------------------------
const semver = (v) => String(v).split('-')[0].split('.').map(Number);
const newer = (a, b) => { const x = semver(a), y = semver(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
const sameFiles = (a = {}, b = {}) => { const ka = Object.keys(a), kb = Object.keys(b); return ka.length === kb.length && ka.every((k) => b[k] && b[k].sha256 === a[k].sha256); };
const hasEntry = (text, v) => new RegExp(`^##\\s+${String(v).replace(/\./g, '\\.')}\\b`, 'm').test(text || '');

// Compares the manifest about to be published with the published one. Throws listing every problem.
export function publishDiff(prev, next, { changelog = '', moduleChangelogs = {}, satisfies = () => true } = {}) {
  const errors = [];
  const memiChanged = !prev || !sameFiles(prev.memi.files, next.memi.files);
  if (memiChanged && prev && !newer(next.memi.version, prev.memi.version)) errors.push(`Memi files changed but version ${next.memi.version} is not higher than the published ${prev.memi.version}: bump package.json`);
  if (memiChanged && !hasEntry(changelog, next.memi.version)) errors.push(`CHANGELOG.md has no "## ${next.memi.version}" section`);
  const modules = [];
  for (const [id, m] of Object.entries(next.modules)) {
    const old = prev?.modules?.[id];
    const changed = !old || !sameFiles(old.files, m.files);
    if (!changed) continue;
    if (old && !newer(m.version, old.version)) errors.push(`module ${id} changed but version ${m.version} is not higher than the published ${old.version}`);
    if (!hasEntry(moduleChangelogs[id], m.version)) errors.push(`modules/${id}/CHANGELOG.md has no "## ${m.version}" section`);
    if (m.memi && !satisfies(next.memi.version, m.memi)) errors.push(`module ${id} needs Memi ${m.memi}, the one being published is ${next.memi.version}`);
    modules.push({ id, from: old?.version || null, to: m.version });
  }
  for (const id of Object.keys(prev?.modules || {})) if (!next.modules[id]) modules.push({ id, from: prev.modules[id].version, to: null });
  if (errors.length) fail(`cannot publish:\n  - ${errors.join('\n  - ')}`);
  return { memiChanged, memi: { from: prev?.memi.version || null, to: next.memi.version }, modules, nothing: !memiChanged && !modules.length };
}

function copyFiltered(from, to) {
  fs.cpSync(from, to, { recursive: true, filter: (src) => { const n = path.basename(src); return !(n.startsWith('.') || n === 'test' || n === 'node_modules'); } });
}

// ---- prod ----------------------------------------------------------------------------------------------------
async function prod(f) {
  if (git(['branch', '--show-current']) !== DEV) fail(`switch to the ${DEV} branch first`);
  git(['fetch', '-q', 'origin', DEV, PROD, '--tags']);
  const head = git(['rev-parse', 'HEAD']);
  if (head !== git(['rev-parse', `origin/${DEV}`])) fail('the current commit is not the pushed development: run «pubblica dev» first');
  if (!f['skip-ci']) {
    let runs = [];
    try { runs = JSON.parse(run('gh', ['run', 'list', '--workflow', 'test.yml', '--commit', head, '--json', 'status,conclusion,url', '-L', '5'])); } catch (e) { fail(`cannot read the GitHub test results (gh): ${e.message.split('\n')[0]}`); }
    if (!runs.some((r) => r.conclusion === 'success')) fail(`the tests on GitHub for ${head.slice(0, 7)} are not green yet (${runs.map((r) => r.conclusion || r.status).join(', ') || 'no run'})`);
  }
  if (!fs.existsSync(KEY_FILE)) fail(`no signing key at ${KEY_FILE}: run node scripts/publish.mjs keygen (once)`);
  const author = checkIdentity();

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memi-publish-'));
  const wt = path.join(tmp, 'source'), out = path.join(tmp, 'production'), pwt = path.join(tmp, 'branch');
  const cleanup = () => {
    for (const w of [wt, pwt]) { try { git(['worktree', 'remove', '--force', w]); } catch { /* not created */ } }
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  try {
    git(['worktree', 'add', '-q', '--detach', wt, head]);
    // The install folder's layout, exactly as the installer builds it.
    run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(wt, 'packaging', 'build.ps1'), '-StageOnly', '-Cache', path.join(REPO, 'build', 'cache')], { stdio: 'inherit' });
    const stage = path.join(wt, 'build', 'stage');
    const pins = JSON.parse(fs.readFileSync(path.join(wt, 'packaging', 'downloads.json'), 'utf8'));
    const external = {};
    fs.cpSync(stage, path.join(out, 'memi'), { recursive: true });
    for (const p of Object.values(pins)) {
      if (!p?.external) continue;
      const file = path.join(REPO, 'build', 'cache', p.file);
      const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      if (sha !== p.sha256) fail(`cached ${p.file} does not match packaging/downloads.json`);
      external[p.installPath] = { url: p.url, sha256: p.sha256, size: fs.statSync(file).size };
      fs.rmSync(path.join(out, 'memi', ...p.installPath.split('/')));
    }
    const modSrc = path.join(wt, 'modules');
    const moduleChangelogs = {};
    for (const id of fs.existsSync(modSrc) ? fs.readdirSync(modSrc).sort() : []) {
      if (!fs.existsSync(path.join(modSrc, id, 'module.json'))) continue;
      copyFiltered(path.join(modSrc, id), path.join(out, 'modules', id));
      try { moduleChangelogs[id] = fs.readFileSync(path.join(modSrc, id, 'CHANGELOG.md'), 'utf8'); } catch { /* checked below */ }
    }

    const U = await import(pathToFileURL(path.join(wt, 'src', 'update.js')).href);
    const { satisfies } = await import(pathToFileURL(path.join(wt, 'src', 'module-manifest.js')).href);
    const { PUBLIC_KEY } = await import(pathToFileURL(path.join(wt, 'src', 'update-key.js')).href);
    let prev = null;
    try { prev = JSON.parse(git(['show', `origin/${PROD}:manifest.json`])); } catch { /* first publish */ }
    const published = new Date().toISOString();
    const next0 = U.buildManifest(out, { published, external });
    const needsInstaller = typeof f['needs-installer'] === 'string' ? f['needs-installer'] : prev?.memi.needsInstaller || next0.memi.version;
    const next = { ...next0, memi: { version: next0.memi.version, needsInstaller, files: next0.memi.files } };
    const d = publishDiff(prev, next, { changelog: fs.readFileSync(path.join(wt, 'CHANGELOG.md'), 'utf8'), moduleChangelogs, satisfies });
    if (d.nothing) return 'nothing new to publish: production already has this Memi and these modules';
    const tag = `v${next.memi.version}`;
    const tagged = d.memiChanged && (prev === null || prev.memi.version !== next.memi.version);
    if (tagged) {
      let at = '';
      try { at = git(['rev-parse', `refs/tags/${tag}^{commit}`]); } catch { /* new tag */ }
      if (at && at !== head) fail(`tag ${tag} already exists on another commit (${at.slice(0, 7)})`);
    }
    const summary = [
      `Publish to ${PROD} from ${head.slice(0, 7)} as ${author}:`,
      d.memiChanged ? `  Memi ${d.memi.from || '(first publish)'} → ${d.memi.to}${tagged ? `  (tag ${tag}: the release workflow builds the installer)` : ''}` : `  Memi ${d.memi.to} unchanged`,
      ...d.modules.map((m) => `  module ${m.id}: ${m.from || '(new)'} → ${m.to || '(removed)'}`),
      `  needs installer: Memi ${needsInstaller} or newer installed`,
      `  ${Object.keys(next.memi.files).length} Memi files, ${Object.keys(next.modules).length} modules`,
    ].join('\n');
    if (!f.yes) { process.exitCode = 3; return `${summary}\n\nNothing published yet: run again with --yes to publish.`; }

    const bytes = JSON.stringify(next, null, 1) + '\n';
    const sig = U.signManifest(bytes, fs.readFileSync(KEY_FILE, 'utf8'));
    if (!PUBLIC_KEY || !U.verifyManifest(bytes, sig, PUBLIC_KEY)) fail('the signing key does not match src/update-key.js of this commit: installed Memi would refuse the update');
    fs.writeFileSync(path.join(out, 'manifest.json'), bytes);
    fs.writeFileSync(path.join(out, 'manifest.sig'), sig + '\n');
    fs.writeFileSync(path.join(out, '.gitattributes'), '# Served byte for byte to the Memi updater: no line-ending conversion.\n* -text\n');
    fs.writeFileSync(path.join(out, 'README.md'), `# Memi — production\n\nGenerated by \`scripts/publish.mjs prod\` from [development](https://github.com/GexyLab/memi/tree/${head}); do not edit.\nInstalled Memi updates itself from here: \`manifest.json\` (signed in \`manifest.sig\`), \`memi/\` (the install folder), \`modules/\`.\n`);

    let base = null;
    try { base = git(['rev-parse', `origin/${PROD}`]); } catch { /* new branch */ }
    git(base ? ['worktree', 'add', '-q', '-B', PROD, pwt, `origin/${PROD}`] : ['worktree', 'add', '-q', '--orphan', '-b', PROD, pwt]);
    for (const n of fs.readdirSync(pwt)) if (n !== '.git') fs.rmSync(path.join(pwt, n), { recursive: true, force: true });
    fs.cpSync(out, pwt, { recursive: true });
    const gp = (args, opts) => run('git', ['-c', 'core.autocrlf=false', '-C', pwt, ...args], opts).trim();
    gp(['add', '-A']);
    const what = [d.memiChanged ? `Memi ${next.memi.version}` : null, ...d.modules.map((m) => `${m.id} ${m.to || 'removed'}`)].filter(Boolean).join(', ');
    gp(['commit', '-q', '-F', '-'], { input: `Publish ${what}\n\nFrom development ${head}, ${published}.\n` });
    gp(['push', '-q', 'origin', `${PROD}:${PROD}`]);
    if (tagged) {
      try { git(['rev-parse', `refs/tags/${tag}`]); } catch { git(['tag', tag, head]); }
      git(['push', '-q', 'origin', tag]);
    }
    return `${summary}\n\npublished ${PROD} ${gp(['rev-parse', '--short', 'HEAD'])}${tagged ? `; pushed ${tag} (installer: https://github.com/GexyLab/memi/actions/workflows/release.yml)` : ''}`;
  } finally { cleanup(); }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, f } = parse(rest);
  try {
    const out = cmd === 'keygen' ? keygen(f) : cmd === 'dev' ? dev(pos, f) : cmd === 'prod' || cmd === 'production' ? await prod(f) : null;
    if (out === null) { console.log('usage: node scripts/publish.mjs keygen | dev --message "…" <paths…>|--all | prod [--yes]'); process.exitCode = 2; return; }
    console.log(out);
  } catch (e) {
    console.error(e.publish ? e.message : `publish failed: ${e.stderr || e.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
