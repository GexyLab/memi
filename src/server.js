// HTTP service (loopback unless the config allows remote): REST (/v1/*), MCP streamable HTTP (/mcp) and the
// memory proxy for OpenAI-/Anthropic-compatible APIs (/p/<token>/...).
import http from 'node:http';
import { agentByToken } from './store.js';
import { apiRecall, apiLearn, apiFeedback, apiRecord, apiDigest, apiDigestDone, apiList, apiShow } from './api.js';
import { handleRpc, modernVersion, headerMismatch, httpStatus, endSubscriptions, ERR } from './mcp.js';
import { recall, render } from './recall.js';
import { record } from './store.js';
import { currentOs } from './context.js';
import { config } from './config.js';
import { VERSION } from './version.js';
import { moduleRecall } from './modules.js';

export const DEFAULT_PORT = config().server.port;
const MAX_BODY = config().server.maxBodyMB * 1024 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

// DNS rebinding / browser protection: only known Host names, never a browser Origin.
function hostAllowed(names, port) {
  const esc = (s) => s.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^(${names.map(esc).join('|')})(:${port})?$`);
  return (req) => re.test(String(req.headers.host || '').toLowerCase()) && !req.headers.origin;
}

const bearer = (req) => (/^Bearer\s+(\S+)/i.exec(req.headers.authorization || '') || [])[1];

const REST = {
  'POST /v1/recall': (b, who) => apiRecall({ event: 'query', ...b }, who),
  'POST /v1/learn': (b, who) => apiLearn(b, who),
  'POST /v1/feedback': (b, who) => apiFeedback(b, who),
  'POST /v1/record': (b, who) => apiRecord(b, who),
  'GET /v1/digest': (b) => apiDigest(b),
  'POST /v1/digest/done': (b) => apiDigestDone(b),
  'GET /v1/nodes': (b) => apiList(b),
  'GET /v1/node': (b) => apiShow(b),
};
const READ_ONLY = new Set(['POST /v1/recall', 'GET /v1/nodes', 'GET /v1/node']);

// ---- proxy -------------------------------------------------------------------------
const textOf = (content) => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((p) => p && (p.type === 'text' || p.type === 'input_text')).map((p) => p.text).join('\n') : '';

function injectOpenAi(body, mem) {
  const msgs = body.messages;
  const first = msgs[0];
  if (first && (first.role === 'system' || first.role === 'developer')) {
    if (typeof first.content === 'string') first.content += '\n\n' + mem;
    else if (Array.isArray(first.content)) first.content.push({ type: 'text', text: mem });
  } else msgs.unshift({ role: 'system', content: mem });
}

function injectAnthropic(body, mem) {
  if (!body.system) body.system = mem;
  else if (typeof body.system === 'string') body.system += '\n\n' + mem;
  else if (Array.isArray(body.system)) body.system.push({ type: 'text', text: mem });
}

async function proxy(req, res, who, rest, search) {
  if (!config().proxy.enabled) return send(res, 403, { error: 'proxy disabled in config (proxy.enabled)' });
  if (!who.upstream) return send(res, 400, { error: 'this agent has no upstream; add one with amem agent add … --upstream <url>' });
  let raw = await readBody(req);
  const isChat = req.method === 'POST' && /\/(chat\/completions|messages|api\/chat)$/.test(rest);
  if (isChat && raw.length) {
    try {
      const body = JSON.parse(raw.toString('utf8'));
      if (Array.isArray(body.messages) && body.messages.length) {
        const users = body.messages.filter((m) => m.role === 'user');
        const lastUser = textOf(users.at(-1)?.content);
        const idx = body.messages.lastIndexOf(users.at(-1));
        const prevAsst = body.messages.slice(0, idx).filter((m) => m.role === 'assistant').at(-1);
        const ctx = { event: 'proxy', agent: who.agent, family: who.family, os: currentOs(), prompt: lastUser, project: req.headers['x-amem-project'] || null, paths: [] };
        const extra = moduleRecall(ctx);
        const mem = [render(recall(ctx), ctx), extra].filter(Boolean).join('\n');
        if (mem) {
          const note = `${mem}\n(Your client has no memory tools: if the user corrects you or states a lasting rule, it is captured from this conversation automatically.)`;
          const anthropic = who.style === 'anthropic' || /\/v1\/messages$/.test(rest);
          (anthropic ? injectAnthropic : injectOpenAi)(body, note);
          raw = Buffer.from(JSON.stringify(body));
        }
        if (lastUser) record({ kind: 'prompt', text: lastUser, ref: textOf(prevAsst?.content).slice(-700) || null, dedupe: true }, who, { project: ctx.project });
      }
    } catch { /* not JSON: forward untouched */ }
  }
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (['host', 'content-length', 'connection', 'accept-encoding', 'x-amem-project', 'transfer-encoding'].includes(k)) continue;
    headers[k] = v;
  }
  const upstreamUrl = who.upstream.replace(/\/$/, '') + rest + (search || '');
  let r;
  try {
    r = await fetch(upstreamUrl, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : raw, duplex: 'half' });
  } catch (e) { return send(res, 502, { error: `upstream unreachable: ${e.message}` }); }
  const out = {};
  r.headers.forEach((v, k) => { if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)) out[k] = v; });
  res.writeHead(r.status, out);
  if (!r.body) return res.end();
  for await (const chunk of r.body) res.write(chunk);
  res.end();
}

let lastUpdateAsk = 0;

// ---- MCP, 2026-07-28 ------------------------------------------------------------------------------
// One request per POST; the headers must repeat the body; subscriptions/listen answers with an SSE stream that
// stays open (its first event is the acknowledgment) until the client closes it.
async function mcpModern(req, res, msg, who) {
  const bad = headerMismatch(msg, req.headers);
  if (bad) {
    if (msg.id === undefined) { res.writeHead(400); return res.end(); }
    return send(res, 400, { jsonrpc: '2.0', id: msg.id, error: { code: ERR.headerMismatch, message: `Header mismatch: ${bad}` } });
  }
  if (msg.method === 'subscriptions/listen' && msg.id !== undefined && /text\/event-stream/.test(req.headers.accept || '')) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
    const conn = { send: (m) => res.write(`data: ${JSON.stringify(m)}\n\n`), subs: new Map() };
    const r = await handleRpc(msg, who, conn);
    if (r) { conn.send(r); return res.end(); } // refused (e.g. unsupported version): the reply ends the stream
    const beat = setInterval(() => res.write(':\r\n'), 25e3); beat.unref();
    res.on('close', () => { clearInterval(beat); endSubscriptions(conn); });
    return;
  }
  const r = await handleRpc(msg, who, {});
  if (!r) { res.writeHead(202); return res.end(); }
  return send(res, httpStatus(r), r);
}

export function startServer(port = DEFAULT_PORT, host = config().server.host) {
  const s = config().server;
  const names = ['127.0.0.1', 'localhost', '[::1]', ...s.allowedHosts];
  if (!names.includes(host)) names.push(host.includes(':') && !host.startsWith('[') ? `[${host}]` : host);
  const allowed = hostAllowed(names, port);
  const server = http.createServer(async (req, res) => {
    try {
      if (!allowed(req)) return send(res, 403, { error: 'host not allowed (server.allowedHosts) or browser origin' });
      const u = new URL(req.url, `http://127.0.0.1:${port}`);
      if (u.pathname === '/health') return send(res, 200, { ok: true, service: 'memi', version: VERSION });
      // The Memi window asks for an update check when it opens (auto mode) or on "Update now" ({ apply: true }).
      // No token: it only makes the supervisor read the signed manifest; at most once every 30 s.
      if (u.pathname === '/update/check' && req.method === 'POST') {
        if (!process.send) return send(res, 409, { error: 'not running under the Memi service supervisor' });
        if (Date.now() - lastUpdateAsk < 30e3) return send(res, 429, { error: 'asked less than 30 s ago' });
        lastUpdateAsk = Date.now();
        let apply = false;
        try { apply = JSON.parse((await readBody(req)).toString('utf8') || '{}').apply === true; } catch { /* no body */ }
        process.send({ type: 'update-check', apply });
        return send(res, 202, { ok: true, apply });
      }

      const pm = /^\/p\/([^/]+)(\/.*)?$/.exec(u.pathname);
      if (pm) {
        const who = agentByToken(pm[1]);
        if (!who) return send(res, 401, { error: 'unknown token' });
        return await proxy(req, res, who, pm[2] || '/', u.search);
      }

      const who = agentByToken(bearer(req));
      if (!who) return send(res, 401, { error: 'missing or unknown bearer token (amem agent add <id> --family <f>)' });

      if (u.pathname === '/mcp') {
        if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }); return res.end(); }
        const msg = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (modernVersion(msg) !== null) return await mcpModern(req, res, msg, who);
        // Older era (2025-11-25 and before): JSON replies, batches allowed, no sessions.
        const batch = Array.isArray(msg) ? msg : [msg];
        const replies = [];
        for (const m of batch) { const r = await handleRpc(m, who); if (r) replies.push(r); }
        if (!replies.length) { res.writeHead(202); return res.end(); }
        return send(res, 200, Array.isArray(msg) ? replies : replies[0]);
      }

      const key = `${req.method} ${u.pathname}`;
      const fn = REST[key];
      if (!fn) return send(res, 404, { error: 'not found' });
      if (who.perms === 'r' && !READ_ONLY.has(key)) return send(res, 403, { error: 'read-only agent' });
      const body = req.method === 'GET' ? Object.fromEntries(u.searchParams) : JSON.parse((await readBody(req)).toString('utf8') || '{}');
      return send(res, 200, await fn(body, who));
    } catch (e) {
      if (!res.headersSent) send(res, 400, { error: String(e.message || e) }); else res.end();
    }
  });
  server.listen(port, host);
  return server;
}
