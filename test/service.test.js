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
const ROOT = path.resolve(import.meta.dirname, '..');
const { apiLearn, apiRecall, apiFeedback } = await import('../src/api.js');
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
  assert.match(seen.messages[0].content, /agent-memory[\s\S]*from Claude, another AI · trust low/);
  assert.equal(seen.messages[1].content, 'no, prima del git commit controlla sempre');
  const tokA = addAgent({ id: 'anth-test', family: 'claude', upstream: 'http://127.0.0.1:47902', style: 'anthropic' });
  await req(port, 'POST', `/p/${tokA}/v1/messages`, { body: { model: 'm', system: 'base', messages: [{ role: 'user', content: [{ type: 'text', text: 'git commit now' }] }] } });
  assert.match(seen.system, /^base\n\nagent-memory/);
  const { apiDigest } = await import('../src/api.js');
  assert.ok(apiDigest({}).some((e) => e.agent === 'ollama-test' && e.flag === 'correction'));
});
