// Release workflow only: builds a local production folder from the Memi installed on the runner, signed with a test key
// that the installed Memi is made to trust, so a real online update (service, supervisor, swap, rollback) can be
// exercised end to end. Never used on a real computer: it replaces the installed update key.
//   node update-e2e.mjs <install folder> <production folder> <version> [--broken]
// The update brings: app\package.json with <version>, a new file app\src\e2e-marker.js, and the test module "hello"
// (with --broken its entry file throws while loading, so the self-test must refuse the update).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [installDir, prodDir, version] = process.argv.slice(2);
const broken = process.argv.includes('--broken');
if (!installDir || !prodDir || !version) throw new Error('usage: node update-e2e.mjs <install folder> <production folder> <version> [--broken]');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const U = await import(pathToFileURL(path.join(repo, 'src', 'update.js')).href);
const { keyModuleText } = await import(pathToFileURL(path.join(repo, 'scripts', 'publish.mjs')).href);

// One test key for the whole run, kept next to the production folder.
const keyFile = path.join(path.dirname(prodDir), 'e2e-signing-key.pem');
if (!fs.existsSync(keyFile)) {
  const { privateKey } = crypto.generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  fs.writeFileSync(keyFile, privateKey);
}
const privateKey = fs.readFileSync(keyFile, 'utf8');
const publicKey = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
// The installed Memi trusts the test key (the update carries the same file, so it does not change it back).
fs.writeFileSync(path.join(installDir, 'app', 'src', 'update-key.js'), keyModuleText(publicKey));

const pins = JSON.parse(fs.readFileSync(path.join(repo, 'packaging', 'downloads.json'), 'utf8'));
const external = Object.fromEntries(Object.values(pins).filter((p) => p?.external).map((p) => {
  const file = path.join(installDir, ...p.installPath.split('/'));
  const buf = fs.readFileSync(file);
  return [p.installPath, { url: p.url, sha256: crypto.createHash('sha256').update(buf).digest('hex'), size: buf.length }];
}));
// Not in the branch: the update's own folders, the installed modules (the update brings its own), the downloads
// the manifest points to, and the uninstaller (installer-owned).
const externalRels = new Set(Object.keys(external).map((k) => k.split('/').join(path.sep)));
const keep = (src) => {
  const rel = path.relative(installDir, src);
  if (!rel) return true;
  const top = rel.split(path.sep)[0];
  return top !== '.update' && top !== 'modules' && !externalRels.has(rel) && !/^unins\d+\./i.test(rel);
};

fs.rmSync(prodDir, { recursive: true, force: true });
fs.cpSync(installDir, path.join(prodDir, 'memi'), { recursive: true, filter: keep });
const pkgFile = path.join(prodDir, 'memi', 'app', 'package.json');
fs.writeFileSync(pkgFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(pkgFile, 'utf8')), version }, null, 2) + '\n');
fs.writeFileSync(path.join(prodDir, 'memi', 'app', 'src', 'e2e-marker.js'), `// end-to-end update test: Memi ${version}\n`);
fs.cpSync(path.join(repo, 'test', 'fixtures', 'modules', 'hello'), path.join(prodDir, 'modules', 'hello'), { recursive: true });
if (broken) fs.writeFileSync(path.join(prodDir, 'modules', 'hello', 'index.js'), "throw new Error('broken on purpose by update-e2e.mjs');\n");

const manifest = U.buildManifest(prodDir, { needsInstaller: '0.5.0', external });
const bytes = JSON.stringify(manifest, null, 1) + '\n';
fs.writeFileSync(path.join(prodDir, 'manifest.json'), bytes);
fs.writeFileSync(path.join(prodDir, 'manifest.sig'), U.signManifest(bytes, privateKey) + '\n');
console.log(`test production ${version}${broken ? ' (broken)' : ''}: ${Object.keys(manifest.memi.files).length} Memi files, modules ${Object.keys(manifest.modules).join(', ')}, in ${prodDir}`);
