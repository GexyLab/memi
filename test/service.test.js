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
  assert.equal(JSON.parse(m.body).result.tools.length, 6);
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
