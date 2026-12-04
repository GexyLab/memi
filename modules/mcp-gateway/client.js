// MCP client for the servers behind the gateway: stdio (started as the user, in the client's own Memi process) or
// streamable HTTP. It speaks 2026-07-28 when the server answers server/discover, else the older protocol
// (initialize), the way the spec tells clients to probe.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const MODERN = '2026-07-28';
export const LEGACY = '2025-11-25';
const K = 'io.modelcontextprotocol/';
const CLIENT = { name: 'memi-gateway', version: '0.1.0' };

// ${VAR}, ${env:VAR}, ${VAR:-default}, taken from the environment when the server starts.
export function expand(v, env = process.env) {
  return String(v).replace(/\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (m, name, def) => {
    const val = env[name];
    if (val !== undefined && val !== '') return val;
    if (def !== undefined) return def;
    throw new Error(`environment variable ${name} is not set`);
  });
}

class McpError extends Error {
  constructor(message, code, data) { super(message); this.code = code; this.data = data; }
}

class Client {
  constructor(name, spec, { timeoutMs = 60e3, onToolsChanged } = {}) {
    this.name = name; this.spec = spec; this.timeoutMs = timeoutMs; this.onToolsChanged = onToolsChanged;
    this.pending = new Map(); this.nextId = 1; this.era = null; this.closed = false;
  }

  meta() { return { [`${K}protocolVersion`]: MODERN, [`${K}clientCapabilities`]: {}, [`${K}clientInfo`]: CLIENT }; }

  // Probe with server/discover; anything but a discover result means an older server (spec: never key the
  // fallback to one error code).
  async start() {
    try {
      const r = await this.send({ jsonrpc: '2.0', id: this.nextId++, method: 'server/discover', params: { _meta: this.meta() } }, Math.min(this.timeoutMs, 10e3), true);
      if (Array.isArray(r?.supportedVersions) && r.supportedVersions.includes(MODERN)) { this.era = 'modern'; this.info = r; return this; }
    } catch (e) { if (this.closed) throw e; }
    this.era = 'legacy';
    const init = await this.send({ jsonrpc: '2.0', id: this.nextId++, method: 'initialize', params: { protocolVersion: LEGACY, capabilities: {}, clientInfo: CLIENT } }, this.timeoutMs);
    this.info = init; this.protocolVersion = init?.protocolVersion || LEGACY;
    this.post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return this;
  }

  request(method, params = {}, timeoutMs = this.timeoutMs) {
    const p = this.era === 'modern' ? { ...params, _meta: { ...params._meta, ...this.meta() } } : params;
    return this.send({ jsonrpc: '2.0', id: this.nextId++, method, params: p }, timeoutMs);
  }

  async listTools() {
    const tools = [];
    let cursor;
    do {
      const r = await this.request('tools/list', cursor ? { cursor } : {});
      tools.push(...(Array.isArray(r?.tools) ? r.tools : []));
      cursor = r?.nextCursor;
    } while (cursor && tools.length < 2000);
    return tools;
  }

  callTool(name, args) { return this.request('tools/call', { name, arguments: args || {} }); }

  // A message from the server: a response, a request to us, or a notification.
  receive(m) {
    if (!m || typeof m !== 'object') return;
    if (m.id !== undefined && m.id !== null && !m.method) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id); clearTimeout(p.timer);
      if (m.error) p.reject(new McpError(`${this.name}: ${m.error.message || 'error'}`, m.error.code, m.error.data));
      else p.resolve(m.result);
      return;
    }
    if (m.method && m.id !== undefined) { // requests from the server (roots, sampling…): not offered
      this.post({ jsonrpc: '2.0', id: m.id, ...(m.method === 'ping' ? { result: {} } : { error: { code: -32601, message: 'not supported by the Memi gateway' } }) });
      return;
    }
    if (m.method === 'notifications/tools/list_changed') { try { this.onToolsChanged?.(); } catch { /* never breaks the client */ } }
  }

  failAll(err) {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }
}

// ---- stdio ------------------------------------------------------------------------------------------
// Memi's own variables never reach the servers.
const cleanEnv = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !/^(AMEM_|MEMI_)/i.test(k)));

function whichWin(cmd, env) {
  if (/[\\/]/.test(cmd)) return fs.existsSync(cmd) ? cmd : null;
  const exts = path.extname(cmd) ? [''] : (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';');
  for (const dir of (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)) {
    for (const e of exts) { const f = path.join(dir, cmd + e); if (fs.existsSync(f)) return f; }
  }
  return null;
}

const quoteCmd = (a) => (/^[\w@%+=:,./\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);

class StdioClient extends Client {
  open() {
    const { command, args = [], env = {}, cwd } = this.spec;
    const childEnv = { ...cleanEnv(process.env), ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, expand(v)])) };
    let file = expand(command);
    let argv = args.map((a) => expand(a));
    const opts = { cwd: cwd ? expand(cwd) : undefined, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true };
    if (process.platform === 'win32') {
      const found = whichWin(file, childEnv);
      if (!found || !/\.(exe|com)$/i.test(found)) { // npx, uvx… are .cmd files: they need cmd.exe
        argv = ['/d', '/s', '/c', `"${[found || file, ...argv].map(quoteCmd).join(' ')}"`];
        file = process.env.ComSpec || 'cmd.exe';
        opts.windowsVerbatimArguments = true;
      } else file = found;
    }
    this.stderr = '';
    this.child = spawn(file, argv, opts);
    let buf = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        try { this.receive(JSON.parse(line)); } catch { /* not a message: ignored */ }
      }
    });
    this.child.stderr.on('data', (c) => { this.stderr = (this.stderr + c).slice(-2000); });
    const gone = (why) => {
      if (this.closed) return;
      this.closed = true;
      this.failAll(new Error(`${this.name}: ${why}${this.stderr.trim() ? `: ${this.stderr.trim().split('\n').slice(-3).join(' | ')}` : ''}`));
    };
    this.child.on('error', (e) => gone(`cannot start: ${e.message}`));
    this.child.on('exit', (code) => gone(`server exited (code ${code})`));
    this.child.stdin.on('error', () => {});
    return this;
  }

  post(m) { if (!this.closed) this.child.stdin.write(JSON.stringify(m) + '\n'); }

  send(m, timeoutMs) {
    if (this.closed) return Promise.reject(new Error(`${this.name}: server is not running`));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(m.id); reject(new Error(`${this.name}: no answer to ${m.method} within ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs);
      this.pending.set(m.id, { resolve, reject, timer });
      this.post(m);
    });
  }

  close() {
    if (!this.child) return;
    const pid = this.child.pid;
    this.closed = true;
    this.failAll(new Error(`${this.name}: closed`));
    try { this.child.stdin.end(); } catch { /* already closed */ }
    if (this.child.exitCode !== null) return;
    // A server started through cmd.exe is a tree: end all of it.
    if (process.platform === 'win32' && pid) { try { execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* gone */ } }
    else this.child.kill();
  }
}

// ---- streamable HTTP --------------------------------------------------------------------------------
const headerValue = (v) => (/^[\x20-\x7e]*$/.test(v) && !/^=\?base64\?/.test(v) ? v : `=?base64?${Buffer.from(v, 'utf8').toString('base64')}?=`);

class HttpClient extends Client {
  open() {
    this.url = expand(this.spec.url);
    if (!/^https?:\/\//i.test(this.url)) throw new Error(`${this.name}: url must start with http:// or https://`);
    this.headers = Object.fromEntries(Object.entries(this.spec.headers || {}).map(([k, v]) => [k, expand(v)]));
    return this;
  }

  post(m) { this.send(m, this.timeoutMs).catch(() => {}); }

  async send(m, timeoutMs, probing = false) {
    const modern = this.era === 'modern' || (probing && m.method === 'server/discover');
    const h = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...this.headers };
    if (modern) {
      h['MCP-Protocol-Version'] = MODERN; h['Mcp-Method'] = m.method;
      if (m.method === 'tools/call') h['Mcp-Name'] = headerValue(m.params.name);
    } else {
      if (this.session) h['mcp-session-id'] = this.session;
      if (this.protocolVersion) h['mcp-protocol-version'] = this.protocolVersion;
    }
    let res;
    try {
      res = await fetch(this.url, { method: 'POST', headers: h, body: JSON.stringify(m), signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) { throw new Error(`${this.name}: ${e.name === 'TimeoutError' ? `no answer to ${m.method} within ${Math.round(timeoutMs / 1000)} s` : `cannot reach ${this.url}: ${e.cause?.code || e.message}`}`); }
    const sid = res.headers.get('mcp-session-id');
    if (sid && m.method === 'initialize') this.session = sid;
    if (m.id === undefined) { try { await res.body?.cancel(); } catch { /* nothing to read */ } return null; }
    const type = res.headers.get('content-type') || '';
    if (/text\/event-stream/.test(type)) return this.readStream(res, m);
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    const reply = Array.isArray(body) ? body.find((x) => x.id === m.id) : body;
    if (reply?.error) throw new McpError(`${this.name}: ${reply.error.message || 'error'}`, reply.error.code, reply.error.data);
    if (!res.ok) throw new Error(`${this.name}: HTTP ${res.status}${res.status === 401 || res.status === 403 ? ' (needs a token or a sign-in the gateway does not have)' : ''}`);
    return reply?.result;
  }

  // Events until the response to `m`; notifications on the way are handled.
  async readStream(res, m) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const ev = buf.slice(0, i); buf = buf.slice(i + 2);
          const data = ev.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
          if (!data) continue;
          let msg;
          try { msg = JSON.parse(data); } catch { continue; }
          if (msg.id === m.id && !msg.method) {
            if (msg.error) throw new McpError(`${this.name}: ${msg.error.message || 'error'}`, msg.error.code, msg.error.data);
            return msg.result;
          }
          this.receive(msg);
        }
      }
    } finally { try { await reader.cancel(); } catch { /* closed */ } }
    throw new Error(`${this.name}: the stream ended without an answer to ${m.method}`);
  }

  close() {
    this.closed = true;
    if (this.era === 'legacy' && this.session) {
      fetch(this.url, { method: 'DELETE', headers: { ...this.headers, 'mcp-session-id': this.session }, signal: AbortSignal.timeout(3000) }).catch(() => {});
    }
  }
}

// A started client: spec is { command, args?, env?, cwd? } or { type: 'http', url, headers? }.
export async function connect(name, spec, opts = {}) {
  const c = spec.url ? new HttpClient(name, spec, opts) : new StdioClient(name, spec, opts);
  c.open();
  try { return await c.start(); } catch (e) { c.close(); throw e; }
}
