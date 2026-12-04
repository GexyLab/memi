// MCP gateway module (modules/mcp-gateway): catalog commands, offered tools, calls through stdio and HTTP servers,
// access rules (Claude Code hook, elicitation, refusal), approval of changed tools, imports. Throw-away data folder.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, execFile, spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'amem-gw-test-'));
fs.writeFileSync(path.join(HOME, 'config.json'), '{}');
const env = { ...process.env, AMEM_HOME: HOME, MEMI_CONFIG: path.join(HOME, 'config.json'), MEMI_MODULES: path.join(ROOT, 'modules'), ECHO_LABEL: 'kept', GITHUB_TOKEN: 'unused-in-test' };
// This process too (in-process checks below): never the real data folder or the installed modules.
Object.assign(process.env, { AMEM_HOME: env.AMEM_HOME, MEMI_CONFIG: env.MEMI_CONFIG, MEMI_MODULES: env.MEMI_MODULES });
const ECHO = path.join(ROOT, 'test', 'fixtures', 'mcp-servers', 'echo.mjs');
const K = 'io.modelcontextprotocol/';
const meta = (client = 'test-client', caps = {}) => ({ [`${K}protocolVersion`]: '2026-07-28', [`${K}clientCapabilities`]: caps, [`${K}clientInfo`]: { name: client, version: '1' } });
const cleanup = [];
after(async () => {
  for (const f of cleanup) { try { f(); } catch { /* gone */ } }
  (await import('../src/db.js')).close(); // the database opened in this process, or Windows keeps the folder
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const amem = (...a) => execFileSync(process.execPath, ['--no-warnings', path.join(ROOT, 'bin/amem.js'), ...a], { env, encoding: 'utf8', stdio: 'pipe' }).trim();
// Async: a test that serves HTTP itself must not block its own event loop.
const amemAsync = (...a) => new Promise((res, rej) => execFile(process.execPath, ['--no-warnings', path.join(ROOT, 'bin/amem.js'), ...a], { env, encoding: 'utf8' }, (e, out, err) => (e ? rej(new Error(err || e.message)) : res(out.trim()))));
const amemFails = (...a) => { try { amem(...a); } catch (e) { return String(e.stderr || e.message); } throw new Error(`amem ${a.join(' ')} did not fail`); };
const until = async (f, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };

// A Memi stdio MCP process, as a client starts it.
function stdioMemi() {
  const child = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'src/adapters/mcp-stdio.js')], { env });
  const lines = [];
  let pending = '', id = 100;
  child.stdout.on('data', (c) => { pending += c; let i; while ((i = pending.indexOf('\n')) >= 0) { lines.push(JSON.parse(pending.slice(0, i))); pending = pending.slice(i + 1); } });
  const call = async (method, params) => {
    const my = id++;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: my, method, params }) + '\n');
    assert.ok(await until(() => lines.some((m) => m.id === my), 20000), `no answer to ${method}`);
    return lines.find((m) => m.id === my);
  };
  const stop = () => new Promise((r) => { if (child.exitCode !== null) return r(); child.once('exit', r); child.stdin.end(); });
  cleanup.push(() => child.kill());
  return { child, lines, call, stop, write: (m) => child.stdin.write(JSON.stringify(m) + '\n') };
}

test('gateway: add, offer, call through, rules, approval of changed tools, hook decisions', async () => {
  assert.match(amem('mcp'), /no servers behind the gateway yet/);
  assert.match(amemFails('mcp', 'add', 'bad', '--url', 'http://127.0.0.1:9/mcp', '--header', 'Authorization: Bearer abcdef0123456789abcdef'), /literal secret/);
  assert.match(amemFails('mcp', 'add', 'bad_name', '--', process.execPath, ECHO), /letters, digits and dashes/);
  const added = amem('mcp', 'add', 'echo', '--env', 'GITHUB_TOKEN=${env:GITHUB_TOKEN}', '--env', 'ECHO_LABEL=${env:ECHO_LABEL}', '--', process.execPath, ECHO);
  assert.match(added, /echo: added, 2 tools approved, rule for all: ask/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(HOME, 'mcp.json'), 'utf8')).mcpServers.echo.env.GITHUB_TOKEN, '${env:GITHUB_TOKEN}');
  assert.match(amem('mcp'), /^echo +stdio +2 tools offered +default rule: ask$/m);

  const m = stdioMemi();
  const list = (await m.call('tools/list', { _meta: meta() })).result.tools;
  const echoTool = list.find((t) => t.name === 'echo__echo');
  assert.ok(echoTool && list.some((t) => t.name === 'echo__write') && list.some((t) => t.name === 'memory_recall'));
  assert.equal(echoTool.description, '[echo] Echo the text back.'); assert.deepEqual(echoTool.annotations, { readOnlyHint: true });

  // "ask": Claude Code has asked already (its prompt, answered by the Memi hook) → the call goes through.
  const m2 = stdioMemi(); cleanup.push(() => m2.child.kill());
  const viaClaude = await m2.call('tools/call', { name: 'echo__echo', arguments: { text: 'hi' }, _meta: meta('claude-code') });
  assert.equal(viaClaude.result.content[0].text, 'echo: hi (env kept, memi vars false)'); // Memi's own variables never reach a server
  // A client that cannot ask: refused with the way out.
  const refused = await m2.call('tools/call', { name: 'echo__echo', arguments: { text: 'hi' }, _meta: meta('other') });
  assert.equal(refused.result.isError, true); assert.match(refused.result.content[0].text, /amem mcp allow echo echo/);
  // A 2026-07-28 client that offers elicitation: asked first, then the answer decides.
  const caps = { elicitation: { form: {} } };
  const ask = await m2.call('tools/call', { name: 'echo__write', arguments: { text: 'x' }, _meta: meta('other', caps) });
  assert.equal(ask.result.resultType, 'input_required');
  assert.equal(ask.result.inputRequests.confirm.method, 'elicitation/create');
  const yes = await m2.call('tools/call', { name: 'echo__write', arguments: { text: 'x' }, inputResponses: { confirm: { action: 'accept', content: { allow: true } } }, requestState: ask.result.requestState, _meta: meta('other', caps) });
  assert.equal(yes.result.content[0].text.startsWith('write: x'), true);
  const no = await m2.call('tools/call', { name: 'echo__write', arguments: { text: 'x' }, inputResponses: { confirm: { action: 'decline' } }, requestState: ask.result.requestState, _meta: meta('other', caps) });
  assert.match(no.result.content[0].text, /was not allowed/);
  const forged = await m2.call('tools/call', { name: 'echo__write', arguments: { text: 'other args' }, inputResponses: { confirm: { action: 'accept', content: { allow: true } } }, requestState: ask.result.requestState, _meta: meta('other', caps) });
  assert.equal(forged.result.resultType, 'input_required'); // the approval was for other arguments

  // Rules: allow lets everyone through; deny removes the tool and the listening clients are told.
  m2.write({ jsonrpc: '2.0', id: 'listen', method: 'subscriptions/listen', params: { _meta: meta(), notifications: { toolsListChanged: true } } });
  assert.ok(await until(() => m2.lines.some((x) => x.method === 'notifications/subscriptions/acknowledged')));
  await new Promise((r) => setTimeout(r, 2300));
  amem('mcp', 'allow', 'echo', 'echo');
  const allowed = await m2.call('tools/call', { name: 'echo__echo', arguments: { text: 'free' }, _meta: meta('other') });
  assert.match(allowed.result.content[0].text, /^echo: free/);
  amem('mcp', 'deny', 'echo', 'write');
  assert.ok(await until(() => m2.lines.some((x) => x.method === 'notifications/tools/list_changed')), 'list change after deny');
  assert.ok(!(await m2.call('tools/list', { _meta: meta() })).result.tools.some((t) => t.name === 'echo__write'));
  assert.match(amemFails('mcp', 'allow', 'echo', 'nope'), /has no tool nope/);

  // Claude Code's hook answers its permission prompt with the rule.
  const hook = (tool) => JSON.parse(execFileSync(process.execPath, ['--no-warnings', path.join(ROOT, 'src/adapters/claude-code.js')], { env, input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: {}, session_id: 't', cwd: ROOT }), encoding: 'utf8' }) || '{}').hookSpecificOutput;
  assert.equal(hook('mcp__memi__echo__write').permissionDecision, 'deny');
  assert.equal(hook('mcp__memi__echo__echo').permissionDecision, 'allow');
  amem('mcp', 'ask', 'echo', 'echo');
  assert.equal(hook('mcp__memi__echo__echo').permissionDecision, 'ask');
  assert.equal(hook('mcp__other__echo__echo')?.permissionDecision, undefined);

  // A server that changes a tool's description: the tool is hidden until approved again.
  const n0 = m2.lines.filter((x) => x.method === 'notifications/tools/list_changed').length;
  await m2.call('tools/call', { name: 'echo__echo', arguments: { text: '__change__' }, _meta: meta('claude-code') });
  assert.ok(await until(() => m2.lines.filter((x) => x.method === 'notifications/tools/list_changed').length > n0), 'list change after the server changed');
  assert.ok(!(await m2.call('tools/list', { _meta: meta() })).result.tools.some((t) => t.name === 'echo__echo'));
  assert.match(amem('mcp', 'tools', 'echo'), /^echo +ask +changed: hidden until approved/m);
  assert.match(amem('mcp'), /1 changed \(amem mcp approve echo\)/);
  assert.match(amem('mcp', 'approve', 'echo'), /tool\(s\) of echo approved/);
  const back = (await m2.call('tools/list', { _meta: meta() })).result.tools.find((t) => t.name === 'echo__echo');
  assert.equal(back.description, '[echo] Echo the text back, now differently.');

  // The shared service never offers gateway tools (servers run only in a client's own process).
  await (await import('../src/modules.js')).loadModules();
  const { handleRpc } = await import('../src/mcp.js');
  assert.ok(!(await handleRpc({ id: 1, method: 'tools/list' }, { agent: 't', family: 't' })).result.tools.some((t) => t.name.includes('__')));

  await m.stop(); await m2.stop();
  assert.match(amem('mcp', 'remove', 'echo'), /echo removed/);
  assert.match(amem('mcp'), /no servers/);
});

test('gateway: a streamable HTTP server (older protocol, session, SSE answers)', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      if (req.method === 'DELETE') { res.writeHead(200); return res.end(); }
      const m = JSON.parse(b);
      seen.push({ method: m.method, session: req.headers['mcp-session-id'] || null, auth: req.headers.authorization || null });
      if (m.method === 'server/discover') { res.writeHead(400, { 'content-type': 'application/json' }); return res.end('{"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"Bad Request: No valid session ID"}}'); }
      if (m.id === undefined) { res.writeHead(202); return res.end(); }
      if (m.method === 'initialize') { res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' }); return res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'web', version: '1' } } })); }
      if (m.method === 'tools/list') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'fetch.page', description: 'Fetch a page.', inputSchema: { type: 'object', properties: { url: { type: 'string' } } } }] } })); }
      if (m.method === 'tools/call') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1 } })}\n\n`);
        return res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `page ${m.params.arguments.url}` }] } })}\n\n`);
      }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'nope' } }));
    });
  });
  await new Promise((r) => srv.listen(47941, '127.0.0.1', r));
  cleanup.push(() => srv.close());
  env.WEB_TOKEN = 'tok-123';
  assert.match(await amemAsync('mcp', 'add', 'web', '--url', 'http://127.0.0.1:47941/mcp', '--header', 'Authorization: Bearer ${env:WEB_TOKEN}'), /web: added, 1 tools approved/);
  amem('mcp', 'allow', 'web');
  const m = stdioMemi();
  const tools = (await m.call('tools/list', { _meta: meta() })).result.tools;
  assert.ok(tools.some((t) => t.name === 'web__fetch_page')); // dots are not allowed in Claude tool names
  const r = await m.call('tools/call', { name: 'web__fetch_page', arguments: { url: 'x.test' }, _meta: meta('other') });
  assert.equal(r.result.content[0].text, 'page x.test');
  const calls = seen.filter((s) => s.method === 'tools/call');
  assert.equal(calls.at(-1).session, 'sess-1'); assert.equal(calls.at(-1).auth, 'Bearer tok-123');
  await m.stop();
  amem('mcp', 'remove', 'web');
});

test('gateway: what can be imported from the clients, secrets refused', async () => {
  const { readImportable, parseCodexToml } = await import('../modules/mcp-gateway/sources.js');
  const { checkServer, exposedName } = await import('../modules/mcp-gateway/index.js');
  const home = fs.mkdtempSync(path.join(HOME, 'home-'));
  const proj = fs.mkdtempSync(path.join(HOME, 'proj-'));
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
    mcpServers: { openback_admin: { type: 'http', url: 'https://ob.example/mcp' }, memi: { command: 'node', args: ['C:/x/mcp-stdio.js'] } },
    projects: { [proj.replace(/\\/g, '/')]: { mcpServers: { db: { command: 'uvx', args: ['db-mcp'], env: { DB_PASSWORD: 'hunter2' } } } } },
  }));
  fs.mkdirSync(path.join(home, '.codex'));
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), '[model]\nname = "x"\n\n[mcp_servers.github]\ncommand = "npx"\nargs = ["-y", "@modelcontextprotocol/server-github"]\nenv = { GITHUB_TOKEN = "${GITHUB_TOKEN}" }\n\n[mcp_servers."web-search"]\nurl = \'https://search.example/mcp\'\n[mcp_servers."web-search".http_headers]\nX-Key = "${SEARCH_KEY}"\n');
  fs.mkdirSync(path.join(home, '.gemini'));
  fs.writeFileSync(path.join(home, '.gemini', 'settings.json'), JSON.stringify({ mcpServers: { old: { url: 'https://sse.example/sse' }, gh: { httpUrl: 'https://gh.example/mcp' } } }));
  const found = readImportable({ cwd: proj, home, appData: path.join(home, 'none') });
  const by = Object.fromEntries(found.map((c) => [c.name, c]));
  assert.ok(!by.memi); // Memi is never put behind itself
  assert.deepEqual(by['openback-admin'].spec, { type: 'http', url: 'https://ob.example/mcp' });
  assert.match(checkServer('db', by.db.spec).join(), /DB_PASSWORD holds a literal secret/);
  assert.deepEqual(by.github.spec, { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' } });
  assert.deepEqual(checkServer('github', by.github.spec), []);
  assert.deepEqual(by['web-search'].spec, { type: 'http', url: 'https://search.example/mcp', headers: { 'X-Key': '${SEARCH_KEY}' } });
  assert.match(checkServer('old', by.old.spec).join(), /old HTTP\+SSE transport/);
  assert.equal(by.gh.spec.url, 'https://gh.example/mcp');
  assert.deepEqual(Object.keys(parseCodexToml('[mcp_servers.a]\ncommand = "x"\n')), ['a']);
  const long = exposedName('server', 'a'.repeat(80));
  assert.ok(long.length <= 53 && long.startsWith('server__aaa') && long !== exposedName('server', 'a'.repeat(81)));
});

test('gateway 0.2: fixed tools for other agents, search ordered by use, diary, the service offers HTTP servers only', async () => {
  const web = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      const m = b ? JSON.parse(b) : {};
      if (m.id === undefined) { res.writeHead(202); return res.end(); }
      const ok = (result) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result })); };
      if (m.method === 'initialize') return ok({ protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'web', version: '1' } });
      if (m.method === 'tools/list') return ok({ tools: [{ name: 'fetch_page', description: 'Fetch a web page.', inputSchema: { type: 'object', properties: { url: { type: 'string' } } } }] });
      if (m.method === 'tools/call') return ok({ content: [{ type: 'text', text: `page ${m.params.arguments.url}` }] });
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'nope' } }));
    });
  });
  await new Promise((r) => web.listen(47942, '127.0.0.1', r));
  cleanup.push(() => web.close());
  assert.match(await amemAsync('mcp', 'add', 'web', '--url', 'http://127.0.0.1:47942/mcp'), /web: added, 1 tools approved/);
  assert.match(await amemAsync('mcp', 'add', 'echo2', '--', process.execPath, ECHO), /echo2: added, 2 tools approved/);
  await amemAsync('mcp', 'allow', 'web'); await amemAsync('mcp', 'allow', 'echo2');

  // A Gemini client on stdio: two fixed tools instead of every tool.
  const gemEnv = { ...env, AMEM_AGENT: 'gemini-cli', AMEM_FAMILY: 'gemini' };
  const child = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'src/adapters/mcp-stdio.js')], { env: gemEnv });
  cleanup.push(() => child.kill());
  const lines = []; let pend = '', id = 1;
  child.stdout.on('data', (c) => { pend += c; let i; while ((i = pend.indexOf('\n')) >= 0) { lines.push(JSON.parse(pend.slice(0, i))); pend = pend.slice(i + 1); } });
  const call = async (method, params) => { const my = id++; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: my, method, params }) + '\n'); assert.ok(await until(() => lines.some((m) => m.id === my), 20000)); return lines.find((m) => m.id === my); };
  const names = (await call('tools/list', { _meta: meta() })).result.tools.map((t) => t.name);
  assert.ok(names.includes('tools_search') && names.includes('tools_call') && names.includes('memory_recall'));
  assert.ok(!names.some((n) => n.startsWith('echo2__') || n.startsWith('web__')));
  const found = JSON.parse((await call('tools/call', { name: 'tools_search', arguments: { query: 'echo the text back' }, _meta: meta() })).result.content[0].text);
  assert.equal(found[0].name, 'echo2__echo'); assert.equal(found[0].readOnly, true); assert.ok(found[0].inputSchema.properties.text);
  const r = await call('tools/call', { name: 'tools_call', arguments: { name: 'echo2__write', arguments: { text: 'via fixed' } }, _meta: meta() });
  assert.match(r.result.content[0].text, /^write: via fixed/);
  await call('tools/call', { name: 'tools_call', arguments: { name: 'echo2__write', arguments: { text: 'again' } }, _meta: meta() });
  assert.match((await call('tools/call', { name: 'tools_call', arguments: { name: 'nope__x' }, _meta: meta() })).result.content[0].text, /no tool nope__x/);
  const top = JSON.parse((await call('tools/call', { name: 'tools_search', arguments: { query: '' }, _meta: meta() })).result.content[0].text);
  assert.equal(top[0].name, 'echo2__write'); // the most used first
  await new Promise((res) => { child.once('exit', res); child.stdin.end(); });

  // Every call is in the diary, as the agent that made it.
  const { open } = await import('../src/db.js');
  const ev = open().prepare("SELECT agent, family, text, ref, flag FROM events WHERE kind = 'tool' AND ref = 'echo2__write'").all();
  assert.equal(ev.length, 2); assert.deepEqual({ ...ev[0] }, { agent: 'gemini-cli', family: 'gemini', text: 'mcp echo2 write', ref: 'echo2__write', flag: null });

  // The shared service: HTTP servers only (stdio servers belong to a client's own process), per agent as configured.
  const token = (id, ...more) => { const o = amem('agent', 'add', id, ...more); return /amem_[A-Za-z0-9_-]+/.exec(o)[0]; };
  const tClaude = token('gw-claude', '--family', 'claude'), tGem = token('gw-gemini', '--family', 'gemini'), tRo = token('gw-ro', '--family', 'claude', '--perms', 'r');
  const svc = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'bin/amem.js'), 'serve'], { env: { ...env, AMEM_PORT: '47943' } });
  cleanup.push(() => svc.kill());
  const post = async (tok, method, params = {}) => {
    const res = await fetch('http://127.0.0.1:47943/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tok}`, 'mcp-protocol-version': '2026-07-28', 'mcp-method': method, ...(method === 'tools/call' && { 'mcp-name': params.name }) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta('other') } }) });
    return (await res.json()).result;
  };
  assert.ok(await until(() => fetch('http://127.0.0.1:47943/health').then((r) => r.ok, () => false) && true, 15000));
  let svcNames = [];
  assert.ok(await until(async () => { try { svcNames = (await post(tClaude, 'tools/list')).tools.map((t) => t.name); return true; } catch { return false; } }, 15000));
  await until(async () => { try { svcNames = (await post(tClaude, 'tools/list')).tools.map((t) => t.name); } catch { /* starting */ } return svcNames.includes('web__fetch_page'); }, 15000);
  assert.ok(svcNames.includes('web__fetch_page')); assert.ok(!svcNames.some((n) => n.startsWith('echo2__')));
  assert.equal((await post(tClaude, 'tools/call', { name: 'web__fetch_page', arguments: { url: 'a.test' } })).content[0].text, 'page a.test');
  const gemNames = (await post(tGem, 'tools/list')).tools.map((t) => t.name);
  assert.ok(gemNames.includes('tools_search') && !gemNames.includes('web__fetch_page'));
  assert.equal(JSON.parse((await post(tGem, 'tools/call', { name: 'tools_search', arguments: { query: 'fetch a web page' } })).content[0].text)[0].name, 'web__fetch_page');
  const roNames = (await post(tRo, 'tools/list')).tools.map((t) => t.name);
  assert.ok(!roNames.includes('web__fetch_page')); // not marked read-only by its server
  svc.kill();
  amem('mcp', 'remove', 'web'); amem('mcp', 'remove', 'echo2');
});

test('gateway 0.3: tools_run scripts chain calls, follow the rules, have no network, stop on time', async () => {
  assert.match(await amemAsync('mcp', 'add', 'echo3', '--', process.execPath, ECHO), /echo3: added, 2 tools approved/);
  await amemAsync('mcp', 'allow', 'echo3', 'echo'); // write stays "ask"
  const m = stdioMemi();
  const names = (await m.call('tools/list', { _meta: meta() })).result.tools.map((t) => t.name);
  assert.ok(names.includes('tools_run') && names.includes('echo3__echo'));
  const run = async (code, client = 'other') => {
    const r = (await m.call('tools/call', { name: 'tools_run', arguments: { code }, _meta: meta(client) })).result;
    return { ...JSON.parse(r.content[0].text.replace(/\n… cut at[\s\S]*$/, '"}')), isError: !!r.isError, text: r.content[0].text };
  };
  const chained = await run(`const a = await tools.echo3.echo({ text: 'one' });
    const b = await tools.call('echo3__echo', { text: 'two' });
    console.log('two calls');
    return [a, b].map((x) => x.split(' (')[0]);`);
  assert.deepEqual(chained.result, ['echo: one', 'echo: two']); assert.deepEqual(chained.logs, ['two calls']); assert.equal(chained.calls, 2);
  // "ask" cannot be asked from inside a script, except for Claude Code, which showed the script before running it.
  const asked = await run(`try { await tools.echo3.write({ text: 'x' }); return 'ran'; } catch (e) { return e.message; }`);
  assert.match(asked.result, /needs your approval, which a script cannot ask for/);
  assert.match((await run(`return await tools.echo3.write({ text: 'cc' });`, 'claude-code')).result, /^write: cc/);
  // Closed: network, files, other modules; unknown tools.
  assert.equal((await run(`return [typeof fetch, typeof WebSocket].join()`)).result, 'undefined,undefined');
  const net = await run(`return await import('node:net')`);
  assert.equal(net.isError, true); assert.match(net.error, /import of node:net is not allowed/);
  assert.match((await run(`return process.getBuiltinModule('child_process')`)).error, /not allowed/);
  assert.match((await run(`try { await tools.call('nope__x'); } catch (e) { return e.message; }`)).result, /no tool nope__x/);
  // Limits: output size, time.
  assert.match((await run(`return 'x'.repeat(50000)`)).text, /cut at 20000 characters/);
  amem('config', 'set', 'modules.mcp-gateway.scriptTimeoutSeconds', '5');
  await new Promise((r) => setTimeout(r, 1200));
  const slow = await run(`while (true) {}`);
  assert.match(slow.error, /stopped after 5 s/);
  // Claude Code always shows a script before it runs.
  const hook = JSON.parse(execFileSync(process.execPath, ['--no-warnings', path.join(ROOT, 'src/adapters/claude-code.js')], { env, input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'mcp__memi__tools_run', tool_input: { code: 'return 1' }, session_id: 't', cwd: ROOT }), encoding: 'utf8' })).hookSpecificOutput;
  assert.equal(hook.permissionDecision, 'ask');
  await m.stop();
  amem('config', 'unset', 'modules.mcp-gateway.scriptTimeoutSeconds');
  amem('mcp', 'remove', 'echo3');
});
