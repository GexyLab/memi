// End-to-end tests on a throw-away data folder: CLI-level API, Claude Code hook, MCP, REST, proxy.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'amem-test-'));
process.env.AMEM_HOME = HOME;
// Own config file, so an installed %ProgramData%\Memi\config.json never leaks into the tests.
process.env.MEMI_CONFIG = path.join(HOME, 'config.json');
fs.writeFileSync(process.env.MEMI_CONFIG, JSON.stringify({ _note: 'test', server: { allowedHosts: ['memi.test'] } }));
const ROOT = path.resolve(import.meta.dirname, '..');
// Test modules only (test/fixtures/modules), never the installed ones.
process.env.MEMI_MODULES = path.join(ROOT, 'test', 'fixtures', 'modules');
await (await import('../src/modules.js')).loadModules();
const { apiLearn, apiRecall, apiFeedback, apiEdit } = await import('../src/api.js');
const { addAgent } = await import('../src/store.js');
const { startServer } = await import('../src/server.js');

const claude = { agent: 'claude-code', family: 'claude' };
const deepseek = { agent: 'deepseek', family: 'deepseek' };
const servers = [];
const { close } = await import('../src/db.js');
after(() => { for (const s of servers) { s.closeAllConnections?.(); s.close(); } close(); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {} });

test('learn, merge duplicates, trigger on command, label other AIs', () => {
  const a = apiLearn({ text: 'Before git commit check the author identity', basis: 'user-correction', cmd: ['^git (commit|push)'] }, claude);
  const b = apiLearn({ text: 'before git commit check author identity', basis: 'observation' }, deepseek);
  assert.equal(b.merged, true); assert.equal(b.id, a.id);
  const own = apiRecall({ event: 'tool', command: 'git commit -m x', dryRun: true }, claude);
  assert.match(own.text, new RegExp(a.id));
  assert.doesNotMatch(own.text, /another AI/);
  const foreign = apiRecall({ event: 'tool', command: 'git commit -m x', dryRun: true }, deepseek);
  assert.match(foreign.text, /from Claude, another AI · confirmed here/); // deepseek confirmed it by learning it again
  const c = apiLearn({ text: 'User prefers tables over long lists', basis: 'user-stated', kw: ['tabella', 'table'] }, deepseek);
  const seen = apiRecall({ event: 'prompt', prompt: 'fammi una tabella', dryRun: true }, claude);
  assert.match(seen.text, new RegExp(`\\[${c.id}\\] \\(from DeepSeek, another AI · trust low · unconfirmed here\\)`));
});

test('contradictions lower trust and retire', () => {
  const r = apiLearn({ text: 'Always answer in French', basis: 'observation', kw: ['answer'] }, claude);
  apiFeedback({ id: r.id, verdict: 'contradict', reason: 'wrong', byUser: true }, claude);
  const hit = apiRecall({ event: 'prompt', prompt: 'answer me', dryRun: true }, claude);
  assert.doesNotMatch(hit.text, new RegExp(r.id));
});

test('secrets are refused', () => {
  assert.throws(() => apiLearn({ text: 'use api_key=sk-abcdefghijklmnopqrstuvwxyz123', basis: 'observation' }, claude), /secret/);
});

test('claude code hook: PreToolUse injects once per window, errors never break', () => {
  const run = (o) => execFileSync(process.execPath, ['--no-warnings', path.join(ROOT, 'src/adapters/claude-code.js')], { input: JSON.stringify(o), env: { ...process.env } }).toString();
  const ev = { hook_event_name: 'PreToolUse', session_id: 't1', cwd: ROOT, tool_name: 'Bash', tool_input: { command: 'git commit -m a' } };
  const first = JSON.parse(run(ev));
  assert.equal(first.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.match(first.hookSpecificOutput.additionalContext, /author identity/);
  assert.equal(run(ev), '');
  assert.equal(run({ hook_event_name: 'SessionStart', session_id: 't1', cwd: ROOT }).length > 0 || true, true);
  assert.equal(execFileSync(process.execPath, [path.join(ROOT, 'src/adapters/claude-code.js')], { input: 'not json' }).toString(), '');
});

test('commands: sub-commands, quoted text and heredocs, leading cd', async () => {
  const { commandParts, leadingCd } = await import('../src/text.js');
  apiLearn({ text: 'Adding a library needs its credit', basis: 'user-stated', kw: ['dipendenz'] }, claude);
  const cmd = `cd /c/Users/x && git add -A && git commit -q -F - <<'EOF'\nnessuna dipendenza\nEOF\ngit log -1`;
  assert.deepEqual(commandParts(cmd).parts, ['cd /c/Users/x', 'git add -A', 'git commit -q -F -', 'git log -1']);
  assert.equal(leadingCd(cmd, 'C:/a'), 'C:/Users/x');
  assert.equal(leadingCd('cd sub && ls', 'C:/a'), 'C:/a/sub');
  const r = apiRecall({ event: 'tool', command: cmd, dryRun: true }, claude);
  assert.match(r.text, /author identity/); // ^git commit matched after "cd … &&"
  assert.doesNotMatch(r.text, /credit/); // the word was only in the heredoc
  assert.doesNotMatch(apiRecall({ event: 'tool', command: 'git commit -m "nuova dipendenza"', dryRun: true }, claude).text, /credit/);
});

function req(port, method, p, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject); if (body) r.write(typeof body === 'string' ? body : JSON.stringify(body)); r.end();
  });
}

test('REST + MCP over HTTP: auth, host and origin checks', async () => {
  const port = 47901; servers.push(startServer(port));
  await new Promise((r) => setTimeout(r, 100));
  const token = addAgent({ id: 'codex', family: 'chatgpt' });
  assert.equal((await req(port, 'POST', '/v1/recall', { body: { query: 'x' } })).status, 401);
  assert.equal((await req(port, 'POST', '/v1/recall', { body: { query: 'x' }, headers: { authorization: `Bearer ${token}`, origin: 'http://evil.example' } })).status, 403);
  assert.equal((await req(port, 'POST', '/v1/recall', { body: { query: 'x' }, headers: { authorization: `Bearer ${token}`, host: 'evil.example:47901' } })).status, 403);
  const r = await req(port, 'POST', '/v1/recall', { body: { query: 'git commit', command: 'git commit -m x' }, headers: { authorization: `Bearer ${token}` } });
  assert.equal(r.status, 200); assert.match(JSON.parse(r.body).text, /from Claude, another AI · trust low/);
  const m = await req(port, 'POST', '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers: { authorization: `Bearer ${token}` } });
  assert.equal(JSON.parse(m.body).result.tools.filter((t) => t.name !== 'memory_hello').length, 6); // + the test module's tool
});

test('proxy injects memory into OpenAI and Anthropic requests and records the prompt', async () => {
  let seen;
  const up = http.createServer((q, s) => { let d = ''; q.on('data', (c) => (d += c)); q.on('end', () => { seen = JSON.parse(d); s.writeHead(200, { 'content-type': 'application/json' }); s.end('{"ok":true}'); }); });
  up.listen(47902, '127.0.0.1'); servers.push(up);
  const port = 47903; servers.push(startServer(port));
  await new Promise((r) => setTimeout(r, 100));
  apiLearn({ text: "Reply in the user's language", kind: 'core', basis: 'user-stated' }, claude);
  const tok = addAgent({ id: 'ollama-test', family: 'local', upstream: 'http://127.0.0.1:47902', style: 'openai' });
  const r = await req(port, 'POST', `/p/${tok}/v1/chat/completions`, { body: { model: 'm', messages: [{ role: 'user', content: 'no, prima del git commit controlla sempre' }] }, headers: { authorization: 'Bearer upstream-key' } });
  assert.equal(r.status, 200);
  assert.equal(seen.messages[0].role, 'system');
  assert.match(seen.messages[0].content, /Memi —[\s\S]*from Claude, another AI · trust low/);
  assert.equal(seen.messages[1].content, 'no, prima del git commit controlla sempre');
  const tokA = addAgent({ id: 'anth-test', family: 'claude', upstream: 'http://127.0.0.1:47902', style: 'anthropic' });
  await req(port, 'POST', `/p/${tokA}/v1/messages`, { body: { model: 'm', system: 'base', messages: [{ role: 'user', content: [{ type: 'text', text: 'git commit now' }] }] } });
  assert.match(seen.system, /^base\n\nMemi —/);
  const { apiDigest } = await import('../src/api.js');
  assert.ok(apiDigest({}).some((e) => e.agent === 'ollama-test' && e.flag === 'correction'));
});

test('config: file overrides defaults, env overrides file, errors are listed', async () => {
  const { loadConfig, DEFAULTS } = await import('../src/config.js');
  const file = path.join(HOME, 'cfg-a.json');
  const env = (extra = {}) => ({ MEMI_CONFIG: file, ...extra });
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify({ dataDir: '%MEMI_T%/data', server: { port: 5001 }, recall: { budget: { tool: 500 } } }));
  const c = loadConfig(env({ MEMI_T: HOME }));
  assert.equal(c.server.port, 5001);
  assert.equal(c.server.host, '127.0.0.1');
  assert.equal(c.recall.budget.tool, 500);
  assert.equal(c.recall.budget.session, DEFAULTS.recall.budget.session);
  assert.equal(c.dataDir, path.resolve(HOME, 'data'));
  assert.equal(loadConfig(env({ AMEM_PORT: '5002', AMEM_HOME: HOME })).server.port, 5002);
  fs.writeFileSync(file, JSON.stringify({ server: { port: 'x', hots: 1 }, recall: { budget: { nope: 1 } } }));
  assert.throws(() => loadConfig(env()), (e) => /server\.port" must be a number/.test(e.message) && /unknown setting "server\.hots"/.test(e.message) && /recall\.budget\.nope/.test(e.message));
  fs.writeFileSync(file, JSON.stringify({ server: { host: '0.0.0.0' } }));
  assert.throws(() => loadConfig(env()), /allowRemote/);
  fs.writeFileSync(file, JSON.stringify({ server: { host: '0.0.0.0', allowRemote: true } }));
  assert.equal(loadConfig(env()).server.host, '0.0.0.0');
  fs.writeFileSync(file, '{ not json');
  assert.throws(() => loadConfig(env()), /not valid JSON/);
  assert.throws(() => loadConfig({ MEMI_CONFIG: path.join(HOME, 'missing.json') }), /cannot read config/);
});

test('config: allowedHosts are accepted by the server, CLI reports the config', async () => {
  const port = 47904; servers.push(startServer(port));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await req(port, 'GET', '/health', { headers: { host: `memi.test:${port}` } })).status, 200);
  assert.equal((await req(port, 'GET', '/health', { headers: { host: `other.test:${port}` } })).status, 403);
  const cli = (...a) => execFileSync(process.execPath, ['--no-warnings', path.join(ROOT, 'bin/amem.js'), ...a], { env: { ...process.env } }).toString();
  assert.match(cli('config', 'check'), /config ok: .*config\.json/);
  assert.deepEqual(JSON.parse(cli('config')).server.allowedHosts, ['memi.test']);
});

test('edit: a new scope gets its key, a project scope never ends up without a project', () => {
  const r = apiLearn({ text: 'Packaging the desktop studio needs the release script', basis: 'user-stated', kw: ['packaging'] }, claude);
  const moved = apiEdit({ id: r.id, scope: 'project', project: 'example.com/acme/studio' }, claude);
  assert.equal(moved.scope_key, 'example.com/acme/studio');
  const ask = (project) => apiRecall({ event: 'prompt', prompt: 'packaging time', project, dryRun: true }, claude).text;
  assert.match(ask('example.com/acme/studio'), new RegExp(r.id));
  assert.doesNotMatch(ask('example.com/acme/other'), new RegExp(r.id));
  assert.throws(() => apiEdit({ id: r.id, scope: 'project', cwd: HOME }, claude), /no project found/);
  assert.equal(apiEdit({ id: r.id, scope: 'person' }, claude).scope_key, null);
});

test('exact rules fire on their triggers only, not on words shared with the text', () => {
  const r = apiLearn({ text: 'User says "ship console" -> build the console package exe and report it', basis: 'user-stated', kw: ['ship console'], exact: true, force: true }, claude);
  const ask = (prompt) => apiRecall({ event: 'prompt', prompt, dryRun: true }, claude).text;
  assert.match(ask('ok, ship console now'), new RegExp(r.id));
  assert.doesNotMatch(ask('build the console package exe'), new RegExp(r.id));
  apiEdit({ id: r.id, triggers: { exact: false } }, claude);
  assert.match(ask('build the console package exe'), new RegExp(r.id));
});

test('config layers: personal file over computer file, computer keys refused there, changes validated first', async () => {
  const { loadConfig, changeConfig } = await import('../src/config.js');
  const dir = fs.mkdtempSync(path.join(HOME, 'layers-'));
  const file = path.join(dir, 'config.json');
  const env = { MEMI_CONFIG: file };
  fs.writeFileSync(file, JSON.stringify({ _help: 'note', dataDir: dir, server: { port: 5010 }, recall: { budget: { tool: 700 } } }));
  const user = path.join(dir, 'settings.json');
  fs.writeFileSync(user, JSON.stringify({ _mine: 'note', recall: { budget: { tool: 300 } }, identity: { family: 'gemini' } }));
  let c = loadConfig(env);
  assert.equal(c.userFile, user);
  assert.equal(c.recall.budget.tool, 300);
  assert.equal(c.recall.budget.session, 3200);
  assert.equal(c.identity.family, 'gemini');
  assert.equal(c.identity.agent, 'claude-code');
  fs.writeFileSync(user, JSON.stringify({ server: { port: 1 } }));
  assert.throws(() => loadConfig(env), /"server" is a computer setting/);
  fs.writeFileSync(user, JSON.stringify({ learn: { mergeSimilarity: 'x' } }));
  assert.throws(() => loadConfig(env), /learn\.mergeSimilarity" must be a number.*settings\.json/);
  fs.rmSync(user);

  assert.equal(changeConfig({ values: { 'recall.minScore.tool': 0.5, 'recall.budget.session': 100 } }, env).target, 'user');
  assert.equal(loadConfig(env).recall.minScore.tool, 0.5);
  assert.throws(() => changeConfig({ target: 'user', values: { 'server.port': 5011 } }, env), /computer setting/);
  assert.throws(() => changeConfig({ values: { 'server.port': 70000 } }, env), /server\.port/);
  assert.throws(() => changeConfig({ values: { 'server.nope': 1 } }, env), /unknown setting/);
  assert.throws(() => changeConfig({ values: { recall: 1 } }, env), /is a group/);
  assert.equal(loadConfig(env).server.port, 5010); // refused changes wrote nothing
  assert.equal(changeConfig({ values: { 'server.port': 5011, 'server.allowedHosts': ['a.test'] } }, env).target, 'machine');
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(doc._help, 'note'); assert.equal(doc.server.port, 5011); assert.equal(doc.recall.budget.tool, 700);
  changeConfig({ unset: ['recall.minScore.tool', 'recall.budget.session'] }, env);
  assert.deepEqual(JSON.parse(fs.readFileSync(user, 'utf8')), {});
  assert.equal(loadConfig(env).recall.minScore.tool, 0.3);
});

test('a running process picks up personal settings changes', async () => {
  const { config } = await import('../src/config.js');
  const before = config().diary.digestNotice;
  fs.writeFileSync(config().userFile, JSON.stringify({ diary: { digestNotice: before + 5 } }));
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(config().diary.digestNotice, before + 5);
  fs.writeFileSync(config().userFile, JSON.stringify({ server: { port: 1 } })); // invalid: kept the last good ones
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(config().diary.digestNotice, before + 5);
  fs.rmSync(config().userFile);
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(config().diary.digestNotice, before);
});

test('rpc bridge for the Memi window: batch, rules written there trusted by every AI, delete only when retired', () => {
  const rpc = (req) => JSON.parse(execFileSync(process.execPath, ['--no-warnings', path.join(ROOT, 'bin/amem.js'), 'rpc'], { input: JSON.stringify(req), env: { ...process.env } }).toString());
  const [learned, info] = rpc([{ method: 'learn', params: { text: 'Invoices go in the shared folder, never by mail', kw: ['fattura', 'invoice'] } }, { method: 'info' }]);
  assert.equal(learned.ok, true); assert.equal(info.ok, true);
  assert.match(info.result.version, /^\d+\.\d+\.\d+/);
  const id = learned.result.id;
  for (const who of [claude, deepseek]) {
    const t = apiRecall({ event: 'prompt', prompt: 'manda la fattura', dryRun: true }, who).text;
    assert.ok(t.includes(`[${id}] Invoices`), t); // no "another AI" label
  }
  const node = rpc({ method: 'list' }).result.find((n) => n.id === id);
  assert.equal(node.source_family, 'user'); assert.deepEqual(node.triggers.kw, ['fattura', 'invoice']);
  assert.match(rpc({ method: 'delete', params: { id } }).error, /retire it/);
  assert.equal(rpc({ method: 'retire', params: { id } }).result.status, 'retired');
  assert.equal(rpc({ method: 'restore', params: { id } }).result.status, 'active');
  rpc({ method: 'retire', params: { id } });
  assert.equal(rpc({ method: 'delete', params: { id } }).ok, true);
  assert.equal(rpc({ method: 'show', params: { id } }).result, null);
  assert.match(rpc({ method: 'nope' }).error, /unknown method/);
  const cfg = rpc({ method: 'configGet' }).result;
  assert.equal(cfg.values.server.port, 4777); assert.ok(cfg.personal.includes('recall'));
  const a = rpc({ method: 'agentAdd', params: { id: 'win-test', family: 'Local', upstream: 'http://127.0.0.1:1' } }).result;
  assert.match(a.token, /^amem_/); assert.match(a.proxy, /\/p\/amem_.*\/v1$/);
  assert.equal(rpc({ method: 'agents' }).result.find((x) => x.id === 'win-test').family, 'local');
});

test('modules: discovery, statuses, broken modules never break Memi', async () => {
  const { listModules } = await import('../src/modules.js');
  const by = Object.fromEntries(listModules().map((m) => [m.id, m]));
  assert.equal(by.hello.status, 'ok'); assert.equal(by.hello.enabled, true); assert.equal(by.hello.version, '1.2.0');
  assert.deepEqual(by.hello.commands, ['hello']); // "learn" is a core command
  assert.equal(by.faulty.status, 'ok');
  assert.equal(by.broken.status, 'error'); assert.match(by.broken.problem, /boom at import/);
  assert.equal(by.badmanifest.status, 'invalid'); assert.match(by.badmanifest.problem, /"id"/);
  assert.equal(by.future.status, 'incompatible'); assert.match(by.future.problem, /needs Memi >=99/);
  const r = apiRecall({ event: 'prompt', prompt: 'hello there', dryRun: true }, claude);
  assert.match(r.text, /- hello module: Hello \(prompt\)/);
  assert.match(fs.readFileSync(path.join(HOME, 'module-errors.log'), 'utf8'), /\[faulty\] recall prompt: Error: faulty recall/);
  assert.doesNotMatch(apiRecall({ event: 'prompt', prompt: 'nothing to greet', dryRun: true }, claude).text, /hello module/);
  const { satisfies } = await import('../src/module-manifest.js');
  assert.ok(satisfies('0.5.0', '>=0.5.0 <1.0.0') && satisfies('0.5.3', '^0.5.0') && !satisfies('0.6.0', '^0.5.0') && satisfies('1.4.0', '^1.2.0'));
});

test('modules: per-user on/off and settings, validated, applied without a restart', async () => {
  const { changeConfig, loadConfig, config } = await import('../src/config.js');
  const say = () => apiRecall({ event: 'query', query: 'hello', dryRun: true }, claude).text;
  changeConfig({ values: { 'modules.hello.greeting': 'Ciao', 'modules.hello.times': 2, 'modules.hello.style': 'loud' } });
  await new Promise((r) => setTimeout(r, 1100));
  assert.match(say(), /hello module: CIAO CIAO \(query\)/);
  assert.equal(JSON.parse(fs.readFileSync(config().userFile, 'utf8')).modules.hello.times, 2);
  assert.throws(() => changeConfig({ values: { 'modules.hello.times': 9 } }), /modules\.hello\.times" must be <= 5/);
  assert.throws(() => changeConfig({ values: { 'modules.hello.style': 'shy' } }), /must be one of plain, loud/);
  assert.throws(() => changeConfig({ values: { 'modules.hello.nope': 1 } }), /unknown setting "modules\.hello\.nope"/);
  assert.throws(() => changeConfig({ values: { 'modules.ghost.enabled': true } }), /unknown module "ghost"/);
  assert.throws(() => changeConfig({ target: 'user', values: { 'modules.hello': {} } }), /is a group/);
  changeConfig({ values: { 'modules.hello.enabled': false } });
  await new Promise((r) => setTimeout(r, 1100));
  assert.doesNotMatch(say(), /hello module/);
  // A module that is not installed any more never makes the settings invalid.
  const doc = JSON.parse(fs.readFileSync(config().userFile, 'utf8'));
  doc.modules.removed = { enabled: true, anything: 1 };
  fs.writeFileSync(config().userFile, JSON.stringify(doc));
  assert.equal(loadConfig().modules.hello.enabled, false);
  changeConfig({ unset: ['modules'] });
  await new Promise((r) => setTimeout(r, 1100));
  assert.match(say(), /hello module: Hello \(query\)/);
});

test('modules: commands, MCP tools, rpc listing', async () => {
  const cli = (...a) => execFileSync(process.execPath, ['--no-warnings', path.join(ROOT, 'bin/amem.js'), ...a], { env: { ...process.env } }).toString().trim();
  assert.equal(cli('hello', 'Eugenio'), 'Hello, Eugenio');
  assert.match(cli('help'), /hello \[name\] .*\(module hello\)/);
  const list = cli('modules');
  assert.match(list, /^badmanifest +\? +invalid +badmanifest$/m);
  assert.match(list, /^broken +0\.1\.0 +error +Broken\n +boom at import$/m);
  assert.match(list, /^hello +1\.2\.0 +on +Hello$/m);
  cli('modules', 'disable', 'hello');
  assert.throws(() => execFileSync(process.execPath, ['--no-warnings', path.join(ROOT, 'bin/amem.js'), 'hello'], { env: { ...process.env }, stdio: 'pipe' }), /module hello is turned off/);
  cli('modules', 'enable', 'hello');
  const { handleRpc } = await import('../src/mcp.js');
  await new Promise((r) => setTimeout(r, 1100));
  const names = (await handleRpc({ id: 1, method: 'tools/list' }, claude)).result.tools.map((t) => t.name);
  assert.ok(names.includes('memory_hello'));
  assert.equal(names.filter((n) => n === 'memory_recall').length, 1);
  const call = await handleRpc({ id: 2, method: 'tools/call', params: { name: 'memory_hello', arguments: {} } }, { ...claude, perms: 'r' });
  assert.equal(call.result.content[0].text, 'Hello claude-code');
  const rpc = JSON.parse(execFileSync(process.execPath, ['--no-warnings', path.join(ROOT, 'bin/amem.js'), 'rpc'], { input: '{"method":"modules"}', env: { ...process.env } }).toString());
  assert.equal(rpc.result.find((m) => m.id === 'hello').settings.times.max, 5);
  const { open } = await import('../src/db.js');
  assert.ok(open().prepare("SELECT name FROM sqlite_master WHERE name = 'm_hello_seen'").get());
});

test('updates: signed manifest, plan, download check, self-test, swap, rollback', async () => {
  const U = await import('../src/update.js');
  const crypto = await import('node:crypto');
  const FIX = path.join(ROOT, 'test', 'fixtures', 'modules');
  const T = fs.mkdtempSync(path.join(HOME, 'upd-'));
  const root = path.join(T, 'install'), prod = path.join(T, 'production');
  const copyApp = (dst, version) => {
    for (const p of ['bin', 'src']) fs.cpSync(path.join(ROOT, p), path.join(dst, 'app', p), { recursive: true });
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    fs.writeFileSync(path.join(dst, 'app', 'package.json'), JSON.stringify({ ...pkg, version }));
  };
  const snapshot = (dir) => {
    const out = {};
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const f = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== '.update') walk(f); } else out[path.relative(dir, f)] = U.sha256File(f);
      }
    };
    walk(dir);
    return out;
  };
  // Installed: Memi 0.4.0 + modules hello 1.2.0 and faulty; an old status icon; a source file the new version drops.
  copyApp(root, '0.4.0');
  fs.writeFileSync(path.join(root, 'memi-tray.exe'), 'old tray');
  fs.writeFileSync(path.join(root, 'app', 'src', 'stale.js'), '// not in the new version');
  for (const id of ['hello', 'faulty']) fs.cpSync(path.join(FIX, id), path.join(root, 'modules', id), { recursive: true });
  // Production: Memi 0.9.0, a new status icon, hello 1.3.0, new module greet, no faulty.
  copyApp(path.join(prod, 'memi'), '0.9.0');
  fs.writeFileSync(path.join(prod, 'memi', 'memi-tray.exe'), 'new tray');
  fs.cpSync(path.join(FIX, 'hello'), path.join(prod, 'modules', 'hello'), { recursive: true });
  const hm = JSON.parse(fs.readFileSync(path.join(prod, 'modules', 'hello', 'module.json'), 'utf8'));
  fs.writeFileSync(path.join(prod, 'modules', 'hello', 'module.json'), JSON.stringify({ ...hm, version: '1.3.0' }));
  fs.mkdirSync(path.join(prod, 'modules', 'greet'));
  fs.writeFileSync(path.join(prod, 'modules', 'greet', 'module.json'), JSON.stringify({ id: 'greet', version: '0.1.0', name: { en: 'Greet' } }));
  const greet = path.join(prod, 'modules', 'greet', 'index.js');

  const pair = () => crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const { publicKey, privateKey } = pair();
  const publish = (manifest = U.buildManifest(prod, { published: '2026-12-01T10:00:00.000Z' })) => {
    const bytes = JSON.stringify(manifest, null, 1);
    fs.writeFileSync(path.join(prod, 'manifest.json'), bytes);
    fs.writeFileSync(path.join(prod, 'manifest.sig'), U.signManifest(bytes, privateKey));
    return manifest;
  };
  const read = () => U.readManifest({ source: prod, publicKey });
  const before = snapshot(root);

  // A module that does not load: the self-test stops the update, nothing installed changes.
  fs.writeFileSync(greet, 'throw new Error("bad greet");\n');
  publish();
  await assert.rejects(U.applyUpdate(U.planUpdate(await read(), { root }), { root, source: prod }), /self-test: module greet/);
  assert.deepEqual(snapshot(root), before);

  fs.writeFileSync(greet, 'export default { recall: () => null };\n');
  const m = publish();
  // Signature: another key, or one changed byte, and the manifest is refused.
  await assert.rejects(U.readManifest({ source: prod, publicKey: pair().publicKey }), /signature is not valid/);
  const good = fs.readFileSync(path.join(prod, 'manifest.json'), 'utf8');
  fs.writeFileSync(path.join(prod, 'manifest.json'), good.replace('0.9.0', '0.9.1'));
  await assert.rejects(read(), /signature is not valid/);
  fs.writeFileSync(path.join(prod, 'manifest.json'), good);
  await assert.rejects(U.readManifest({ source: prod, publicKey: null }), /no update key/);

  const plan = U.planUpdate(await read(), { root });
  assert.deepEqual(plan.memi, { from: '0.4.0', to: '0.9.0', needsInstaller: null });
  assert.deepEqual(plan.modules.map((x) => `${x.id} ${x.from}->${x.to}`).sort(), ['faulty 0.1.0->null', 'greet null->0.1.0', 'hello 1.2.0->1.3.0']);
  assert.ok(plan.files.some((f) => f.rel === 'memi-tray.exe') && plan.files.some((f) => f.rel === 'app/package.json'));
  assert.ok(!plan.files.some((f) => f.rel === 'modules/hello/index.js')); // unchanged: not downloaded
  assert.ok(plan.remove.includes('app/src/stale.js') && plan.remove.includes('modules/faulty/index.js'));
  assert.equal(plan.restart, 'child');
  assert.equal(plan.blocked, null);

  // A file that changed after signing: refused before anything is touched.
  fs.writeFileSync(path.join(prod, 'memi', 'memi-tray.exe'), 'tampered');
  await assert.rejects(U.applyUpdate(plan, { root, source: prod }), /memi-tray\.exe does not match the manifest/);
  assert.deepEqual(snapshot(root), before);
  fs.writeFileSync(path.join(prod, 'memi', 'memi-tray.exe'), 'new tray');

  const res = await U.applyUpdate(plan, { root, source: prod });
  assert.equal(res.applied, true);
  assert.equal(fs.readFileSync(path.join(root, 'memi-tray.exe'), 'utf8'), 'new tray');
  assert.equal(fs.readFileSync(path.join(root, '.update', 'previous', 'memi-tray.exe'), 'utf8'), 'old tray');
  assert.ok(!fs.existsSync(path.join(root, 'app', 'src', 'stale.js')) && !fs.existsSync(path.join(root, 'modules', 'faulty')));
  assert.equal(U.localVersions(root).memi, '0.9.0');
  assert.equal(U.planUpdate(await read(), { root }).upToDate, true);
  assert.deepEqual(fs.readdirSync(path.join(root, '.update')).sort(), ['journal.json', 'previous']);

  // Older, needs-installer and failed-before updates are not applied.
  assert.equal(U.planUpdate({ ...m, memi: { ...m.memi, version: '0.5.0' } }, { root }).blocked, 'downgrade');
  assert.equal(U.planUpdate({ ...m, memi: { ...m.memi, needsInstaller: '1.0.0' } }, { root }).blocked, 'installer');
  assert.equal(U.planUpdate(m, { root, state: { skip: [m.published] } }).blocked, 'failed-before');

  // Rollback puts back exactly what was there.
  U.rollback(root);
  assert.deepEqual(snapshot(root), before);
  assert.throws(() => U.rollback(root), /already rolled back/);

  // A signed manifest with a path that leaves the install folder is refused.
  publish({ ...m, memi: { ...m.memi, files: { ...m.memi.files, '../evil.txt': m.memi.files['memi-tray.exe'] } } });
  await assert.rejects(read(), /unsafe path/);
  assert.equal(U.restartKind(['modules/hello/index.js']), 'child');
  assert.equal(U.restartKind(['memi-tray.exe']), 'none');
  assert.equal(U.restartKind(['node/node.exe', 'app/bin/amem.js']), 'service');
});

test('supervisor: runs serve, takes update-check requests, rate-limits them', async () => {
  const { spawn, execFileSync: run } = await import('node:child_process');
  const port = 47911;
  const state = fs.mkdtempSync(path.join(HOME, 'state-'));
  const sup = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'bin/amem.js'), 'supervise'], {
    env: { ...process.env, AMEM_PORT: String(port), MEMI_STATE_DIR: state }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let outText = '';
  sup.stdout.on('data', (d) => { outText += d; });
  try {
    const { waitHealthy } = await import('../src/update.js');
    assert.ok(await waitHealthy(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, { host: '127.0.0.1', port, timeoutMs: 20e3 }));
    assert.equal((await req(port, 'POST', '/update/check', { body: {} })).status, 202);
    assert.equal((await req(port, 'POST', '/update/check', { body: {} })).status, 429);
    let st = {};
    for (let i = 0; i < 20 && !st.lastResult; i++) { await new Promise((r) => setTimeout(r, 250)); try { st = JSON.parse(fs.readFileSync(path.join(state, 'update.json'), 'utf8')); } catch { /* not yet */ } }
    assert.equal(st.lastResult, 'not-installed'); // a source checkout never updates itself
    assert.match(outText, /supervising serve/);
  } finally {
    // The supervisor and its serve child, as a tree.
    if (process.platform === 'win32') { try { run('taskkill', ['/pid', String(sup.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } else sup.kill();
  }
  // A plain `serve` (not supervised) refuses the request.
  const plain = 47912; servers.push(startServer(plain));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await req(plain, 'POST', '/update/check', { body: {} })).status, 409);
});

test('publish prod: every changed part needs a higher version and a CHANGELOG entry', async () => {
  const { publishDiff, keyModuleText } = await import('../scripts/publish.mjs');
  const f = (h) => ({ 'app/x.js': { sha256: h.repeat(64), size: 1 } });
  const man = (memiV, memiH, mods = {}) => ({ memi: { version: memiV, files: f(memiH) }, modules: Object.fromEntries(Object.entries(mods).map(([id, [v, h, r]]) => [id, { version: v, files: f(h), ...(r ? { memi: r } : {}) }])) });
  const log = '# Changelog\n\n## 0.6.0 - 2026-12-02\n\n- x\n';
  const prev = man('0.5.0', 'a', { hello: ['1.0.0', 'b'] });

  assert.equal(publishDiff(prev, man('0.5.0', 'a', { hello: ['1.0.0', 'b'] }), { changelog: log }).nothing, true);
  const ok = publishDiff(prev, man('0.6.0', 'c', { hello: ['1.1.0', 'd'], greet: ['0.1.0', 'e'] }), { changelog: log, moduleChangelogs: { hello: '## 1.1.0\n', greet: '## 0.1.0\n' } });
  assert.deepEqual(ok.memi, { from: '0.5.0', to: '0.6.0' });
  assert.deepEqual(ok.modules, [{ id: 'hello', from: '1.0.0', to: '1.1.0' }, { id: 'greet', from: null, to: '0.1.0' }]);
  // Only a module changed: Memi needs neither a new version nor a CHANGELOG entry.
  assert.equal(publishDiff(prev, man('0.5.0', 'a', { hello: ['1.0.1', 'z'] }), { moduleChangelogs: { hello: '## 1.0.1 - today' } }).memiChanged, false);
  assert.deepEqual(publishDiff(prev, man('0.5.0', 'a'), {}).modules, [{ id: 'hello', from: '1.0.0', to: null }]);

  assert.throws(() => publishDiff(prev, man('0.5.0', 'c'), { changelog: log }), /Memi files changed but version 0\.5\.0 is not higher/);
  assert.throws(() => publishDiff(prev, man('0.6.1', 'c'), { changelog: log }), /CHANGELOG\.md has no "## 0\.6\.1" section/);
  assert.throws(() => publishDiff(prev, man('0.5.0', 'a', { hello: ['1.0.0', 'z'] }), { moduleChangelogs: { hello: '## 1.0.0' } }), /module hello changed but version 1\.0\.0 is not higher/);
  assert.throws(() => publishDiff(prev, man('0.5.0', 'a', { hello: ['1.0.1', 'z'] }), {}), /modules\/hello\/CHANGELOG\.md has no "## 1\.0\.1"/);
  const { satisfies } = await import('../src/module-manifest.js');
  assert.throws(() => publishDiff(prev, man('0.5.0', 'a', { hello: ['1.0.1', 'z', '>=0.6.0'] }), { moduleChangelogs: { hello: '## 1.0.1' }, satisfies }), /needs Memi >=0\.6\.0/);
  assert.equal(publishDiff(null, man('0.5.0', 'a'), { changelog: '## 0.5.0' }).memi.from, null); // first publish

  // keygen writes a key module that update.js can use.
  const crypto = await import('node:crypto');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const file = path.join(HOME, 'update-key.mjs');
  fs.writeFileSync(file, keyModuleText(publicKey));
  const { PUBLIC_KEY } = await import(`file:///${file.replace(/\\/g, '/')}`);
  const U = await import('../src/update.js');
  assert.ok(U.verifyManifest('{"a":1}', U.signManifest('{"a":1}', privateKey), PUBLIC_KEY));
});

test('MCP 2026-07-28 and older clients: discover, stateless requests, errors, HTTP headers', async () => {
  const { handleRpc, SUPPORTED } = await import('../src/mcp.js');
  const meta = (v = '2026-07-28', caps = {}) => ({ 'io.modelcontextprotocol/protocolVersion': v, 'io.modelcontextprotocol/clientCapabilities': caps, 'io.modelcontextprotocol/clientInfo': { name: 't', version: '1' } });
  const d = (await handleRpc({ jsonrpc: '2.0', id: 'd', method: 'server/discover', params: { _meta: meta() } }, claude)).result;
  assert.equal(d.resultType, 'complete'); assert.deepEqual(d.supportedVersions, SUPPORTED);
  assert.equal(d.capabilities.tools.listChanged, true); assert.equal(d._meta['io.modelcontextprotocol/serverInfo'].name, 'memi');
  const l = (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta() } }, claude)).result;
  assert.equal(l.resultType, 'complete'); assert.ok(l.tools.some((t) => t.name === 'memory_recall'));
  assert.equal(typeof l.ttlMs, 'number'); assert.ok(['public', 'private'].includes(l.cacheScope)); // Claude Code requires both
  const c = (await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_recall', arguments: { query: 'x' }, _meta: meta() } }, claude)).result;
  assert.equal(c.resultType, 'complete'); assert.equal(c.content[0].type, 'text');
  const noCaps = await handleRpc({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } }, claude);
  assert.equal(noCaps.error.code, -32602);
  const old = await handleRpc({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: { _meta: meta('2099-01-01') } }, claude);
  assert.equal(old.error.code, -32022); assert.deepEqual(old.error.data, { supported: SUPPORTED, requested: '2099-01-01' });
  assert.equal((await handleRpc({ jsonrpc: '2.0', id: 5, method: 'nope', params: { _meta: meta() } }, claude)).error.code, -32601);
  assert.equal((await handleRpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'nope', _meta: meta() } }, claude)).error.code, -32602);
  // Older clients: initialize picks the version they asked for when known, else the newest older one.
  assert.equal((await handleRpc({ id: 7, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, claude)).result.protocolVersion, '2025-06-18');
  assert.equal((await handleRpc({ id: 8, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, claude)).result.protocolVersion, '2025-11-25');
  assert.equal((await handleRpc({ id: 9, method: 'tools/list' }, claude)).result.resultType, undefined);

  const port = 47921; servers.push(startServer(port));
  await new Promise((r) => setTimeout(r, 100));
  const token = addAgent({ id: 'mcp-modern', family: 'gemini' });
  const post = (body, h = {}) => req(port, 'POST', '/mcp', { body, headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', ...h } });
  const hdr = (method, name) => ({ 'mcp-protocol-version': '2026-07-28', 'mcp-method': method, ...(name && { 'mcp-name': name }) });
  const ok = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta() } }, hdr('tools/list'));
  assert.equal(ok.status, 200); assert.equal(JSON.parse(ok.body).result.resultType, 'complete');
  const mis = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: meta() } }, hdr('tools/call'));
  assert.equal(mis.status, 400); assert.equal(JSON.parse(mis.body).error.code, -32020);
  const noName = await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'memory_recall', arguments: { query: 'x' }, _meta: meta() } }, hdr('tools/call'));
  assert.equal(noName.status, 400);
  const b64 = `=?base64?${Buffer.from('memory_recall').toString('base64')}?=`;
  const named = await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'memory_recall', arguments: { query: 'x' }, _meta: meta() } }, hdr('tools/call', b64));
  assert.equal(named.status, 200);
  assert.equal((await post({ jsonrpc: '2.0', id: 5, method: 'nope', params: { _meta: meta() } }, hdr('nope'))).status, 404);
  assert.equal((await post({ jsonrpc: '2.0', id: 6, method: 'tools/list', params: { _meta: meta('2099-01-01') } }, { ...hdr('tools/list'), 'mcp-protocol-version': '2099-01-01' })).status, 400);
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized', params: { _meta: meta() } }, hdr('notifications/initialized'))).status, 202);
  assert.equal((await req(port, 'GET', '/mcp', { headers: { authorization: `Bearer ${token}` } })).status, 405);
});

test('MCP tool list changes reach listening clients: stdio (old and new) and an HTTP stream', async () => {
  const { spawn } = await import('node:child_process');
  const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
  const until = async (f, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
  const cli = (...a) => execFileSync(process.execPath, ['--no-warnings', path.join(ROOT, 'bin/amem.js'), ...a], { env: { ...process.env } });

  // stdio: an older client (initialize) and a new one (subscriptions/listen) on the same process.
  const child = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'src/adapters/mcp-stdio.js')], { env: { ...process.env } });
  const lines = [];
  let pending = '';
  child.stdout.on('data', (c) => { pending += c; let i; while ((i = pending.indexOf('\n')) >= 0) { lines.push(JSON.parse(pending.slice(0, i))); pending = pending.slice(i + 1); } });
  const write = (m) => child.stdin.write(JSON.stringify(m) + '\n');
  write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
  write({ jsonrpc: '2.0', id: 'listen-1', method: 'subscriptions/listen', params: { _meta: meta, notifications: { toolsListChanged: true, promptsListChanged: true } } });
  assert.ok(await until(() => lines.some((m) => m.method === 'notifications/subscriptions/acknowledged')));
  assert.equal(lines.find((m) => m.id === 1).result.capabilities.tools.listChanged, true);
  const ack = lines.find((m) => m.method === 'notifications/subscriptions/acknowledged');
  assert.deepEqual(ack.params, { _meta: { 'io.modelcontextprotocol/subscriptionId': 'listen-1' }, notifications: { toolsListChanged: true } });
  assert.ok(!lines.some((m) => m.id === 'listen-1')); // no response while the subscription is open

  // HTTP: the listen POST answers with an SSE stream; its first event is the acknowledgment.
  const port = 47922; servers.push(startServer(port));
  await new Promise((r) => setTimeout(r, 100));
  const token = addAgent({ id: 'mcp-listen', family: 'chatgpt' });
  const events = [];
  const body = JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'subscriptions/listen', params: { _meta: meta, notifications: { toolsListChanged: true } } });
  const sse = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/mcp', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'subscriptions/listen' } }, (res) => {
    assert.match(res.headers['content-type'], /text\/event-stream/);
    let b = ''; res.on('data', (c) => { b += c; let i; while ((i = b.indexOf('\n\n')) >= 0) { const e = b.slice(0, i); b = b.slice(i + 2); if (e.startsWith('data: ')) events.push(JSON.parse(e.slice(6))); } });
  });
  sse.on('error', () => {}); sse.end(body);
  assert.ok(await until(() => events.length > 0));
  assert.equal(events[0].method, 'notifications/subscriptions/acknowledged');
  await new Promise((r) => setTimeout(r, 2300)); // both watchers have taken their first look at the list

  try {
    cli('modules', 'disable', 'hello'); // the module's tool leaves the list: everyone listening is told
    assert.ok(await until(() => lines.some((m) => m.method === 'notifications/tools/list_changed' && m.params?._meta?.['io.modelcontextprotocol/subscriptionId'] === 'listen-1')), 'new stdio client notified');
    assert.ok(lines.some((m) => m.method === 'notifications/tools/list_changed' && !m.params), 'older stdio client notified');
    assert.ok(await until(() => events.some((m) => m.method === 'notifications/tools/list_changed' && m.params._meta['io.modelcontextprotocol/subscriptionId'] === 7)), 'HTTP stream notified');
  } finally {
    cli('modules', 'enable', 'hello');
    sse.destroy();
    child.stdin.end();
    await new Promise((r) => child.once('exit', r));
  }
});
