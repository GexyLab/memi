// Graph writes: nodes, edges, feedback, events, agents.
import crypto from 'node:crypto';
import { open, now } from './db.js';
import { config } from './config.js';
import { tokens, stem, hasSecret, redact, classifyPrompt } from './text.js';

export const BASIS_TRUST = {
  'user-correction': 0.9, 'user-stated': 0.9, imported: 0.85, 'own-error': 0.7, observation: 0.5,
};
const KINDS = new Set(['core', 'rule', 'fact', 'pointer', 'open']);
const SCOPES = new Set(['person', 'env', 'project', 'agent']);

const newId = () => crypto.randomBytes(3).toString('hex').slice(0, 5);

export function rowToNode(r) {
  if (!r) return null;
  return { ...r, triggers: JSON.parse(r.triggers || '{}'), confirmed_by: JSON.parse(r.confirmed_by || '[]') };
}

export function getNode(id) {
  return rowToNode(open().prepare('SELECT * FROM nodes WHERE id = ?').get(id));
}

function similarity(a, b) {
  const A = new Set(tokens(a).map(stem)), B = new Set(tokens(b).map(stem));
  if (!A.size || !B.size) return 0;
  let n = 0; for (const t of A) if (B.has(t)) n++;
  return n / Math.min(A.size, B.size);
}

export function findSimilar(text, { scope, scope_key } = {}) {
  const rows = open().prepare("SELECT * FROM nodes WHERE status = 'active'").all();
  let best = null;
  for (const r of rows) {
    if (scope && r.scope !== scope) continue;
    if (scope_key !== undefined && (r.scope_key || null) !== (scope_key || null)) continue;
    const s = similarity(text, r.text);
    if (!best || s > best.score) best = { node: rowToNode(r), score: s };
  }
  return best && best.score >= config().learn.mergeSimilarity ? best : null;
}

// Learn a node. When a near-identical active node exists, the new evidence becomes a
// confirmation of it instead of a duplicate (this is where experiences of agents converge).
export function learn(input, who) {
  const db = open();
  const kind = input.kind || 'rule';
  const scope = input.scope || 'person';
  const basis = input.basis || 'observation';
  if (!KINDS.has(kind)) throw new Error(`kind must be one of ${[...KINDS]}`);
  if (!SCOPES.has(scope)) throw new Error(`scope must be one of ${[...SCOPES]}`);
  if (!BASIS_TRUST[basis]) throw new Error(`basis must be one of ${Object.keys(BASIS_TRUST)}`);
  const text = String(input.text || '').trim();
  if (!text) throw new Error('text is required');
  const max = kind === 'core' ? 900 : 600;
  if (text.length > max) throw new Error(`text too long (max ${max} chars): one rule per node, terse`);
  if (hasSecret(text) || hasSecret(input.why)) throw new Error('refused: text looks like it contains a secret');
  const scope_key = input.scope_key ?? null;

  if (!input.force && !input.supersedes) {
    const dup = findSimilar(text, { scope, scope_key });
    if (dup) {
      const r = feedback(dup.node.id, 'confirm', who, { reason: 'same lesson learned again' });
      return { id: dup.node.id, merged: true, node: r };
    }
  }
  const t = now();
  const triggers = cleanTriggers(input.triggers || {});
  let id = newId();
  while (getNode(id)) id = newId();
  const fam = who.family;
  db.prepare(`INSERT INTO nodes(id, kind, text, why, scope, scope_key, triggers, source_agent, source_family,
      basis, trust, confirmed_by, created, updated, last_confirmed, expires)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, kind, text, input.why ? String(input.why).trim() : null, scope, scope_key, JSON.stringify(triggers),
    who.agent, fam, basis, BASIS_TRUST[basis],
    JSON.stringify(basis.startsWith('user') || basis === 'imported' ? [`user:${fam}`] : []),
    t, t, t, input.expires || null);
  if (input.supersedes) {
    for (const old of [].concat(input.supersedes)) {
      db.prepare("UPDATE nodes SET status = 'superseded', updated = ? WHERE id = ?").run(t, old);
      link(id, old, 'supersedes');
    }
  }
  for (const [type, ids] of Object.entries(input.links || {})) for (const d of [].concat(ids)) link(id, d, type);
  return { id, merged: false, node: getNode(id) };
}

export function cleanTriggers(t) {
  const out = {};
  if (t.always) out.always = true;
  if (t.exact === true || t.exact === 'true') out.exact = true; // fire on these triggers only, no word overlap
  for (const k of ['kw', 'cmd', 'path', 'tool']) {
    const v = [].concat(t[k] || []).flatMap((x) => String(x).split(k === 'kw' || k === 'tool' ? ',' : '\n'))
      .map((x) => x.trim()).filter(Boolean);
    if (k === 'cmd') for (const r of v) new RegExp(r, 'i'); // throws on an invalid regex
    if (v.length) out[k] = v;
  }
  return out;
}

export function link(src, dst, type) {
  open().prepare('INSERT OR IGNORE INTO edges(src, dst, type, created) VALUES(?,?,?,?)').run(src, dst, type, now());
}

export function edit(id, patch) {
  const n = getNode(id);
  if (!n) throw new Error(`no node ${id}`);
  const f = {};
  if (patch.text !== undefined) {
    if (hasSecret(patch.text)) throw new Error('refused: text looks like it contains a secret');
    f.text = patch.text;
  }
  if (patch.why !== undefined) f.why = patch.why;
  if (patch.kind) f.kind = patch.kind;
  if (patch.scope) f.scope = patch.scope;
  if (patch.scope_key !== undefined) f.scope_key = patch.scope_key;
  if (patch.triggers) f.triggers = JSON.stringify(cleanTriggers({ ...n.triggers, ...patch.triggers }));
  if (patch.status) f.status = patch.status;
  if (patch.expires !== undefined) f.expires = patch.expires;
  const keys = Object.keys(f);
  if (!keys.length) return n;
  open().prepare(`UPDATE nodes SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated = ? WHERE id = ?`)
    .run(...keys.map((k) => f[k]), now(), id);
  return getNode(id);
}

// confirm: the rule held. contradict: it was wrong or stale. by user > other family > same family.
export function feedback(id, verdict, who, { reason, byUser } = {}) {
  const n = getNode(id);
  if (!n) throw new Error(`no node ${id}`);
  const t = now();
  const by = byUser ? `user:${who.family}` : who.family;
  if (verdict === 'confirm') {
    const step = byUser ? 0.15 : who.family !== n.source_family ? 0.1 : 0.04;
    const cb = [...new Set([...n.confirmed_by, by])];
    open().prepare(`UPDATE nodes SET confirmed = confirmed + 1, trust = MIN(0.98, trust + ?), confirmed_by = ?,
        last_confirmed = ?, updated = ? WHERE id = ?`).run(step, JSON.stringify(cb), t, t, id);
  } else if (verdict === 'contradict') {
    const step = byUser ? 0.5 : 0.2;
    open().prepare(`UPDATE nodes SET contradicted = contradicted + 1, trust = MAX(0, trust - ?), updated = ? WHERE id = ?`)
      .run(step, t, id);
    const after = getNode(id);
    if (after.trust < 0.15) edit(id, { status: 'retired' });
  } else throw new Error('verdict must be confirm or contradict');
  record({ kind: verdict, text: reason || '', ref: id }, who);
  return getNode(id);
}

// Raw diary. Never injected as such; digest turns it into nodes.
export function record(ev, who, ctx = {}) {
  const text = redact(String(ev.text || '')).slice(0, 2000);
  const hash = crypto.createHash('sha1').update(`${who.agent}|${ev.kind}|${text}`).digest('hex').slice(0, 16);
  const db = open();
  if (ev.dedupe && db.prepare('SELECT 1 FROM events WHERE hash = ? AND ts > ?').get(hash, new Date(Date.now() - 864e5).toISOString())) return null;
  const flag = ev.flag !== undefined ? ev.flag : ev.kind === 'prompt' ? classifyPrompt(text) : ['correction', 'approval', 'observation', 'summary'].includes(ev.kind) ? ev.kind : null;
  const r = db.prepare(`INSERT INTO events(ts, agent, family, session, project, kind, text, ref, flag, hash)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(now(), who.agent, who.family, ctx.session || null, ctx.project || null,
    ev.kind, text, ev.ref ? redact(String(ev.ref)).slice(0, 800) : null, flag, hash);
  return Number(r.lastInsertRowid);
}

export function pendingDigest({ all = false, limit = 80 } = {}) {
  const rows = open().prepare(`SELECT * FROM events WHERE digested = 0 ${all ? '' : 'AND flag IS NOT NULL'}
      AND kind NOT IN ('confirm','contradict') ORDER BY id LIMIT ?`).all(limit);
  return rows;
}

// Removes raw events for good (the window's "Discard").
export function dropEvents(ids) {
  const del = open().prepare('DELETE FROM events WHERE id = ?');
  for (const id of [].concat(ids)) del.run(Number(id));
}

// Removes a node for good: only one that is no longer active (retire it first), with its links.
export function deleteNode(id) {
  const n = getNode(id);
  if (!n) throw new Error(`no node ${id}`);
  if (n.status === 'active') throw new Error(`node ${id} is active: retire it before deleting it`);
  const db = open();
  db.prepare('DELETE FROM edges WHERE src = ? OR dst = ?').run(id, id);
  db.prepare('DELETE FROM injected WHERE node = ?').run(id);
  db.prepare('DELETE FROM nodes WHERE id = ?').run(id);
}

export function markDigested(ids) {
  const db = open();
  if (ids === 'all') db.prepare('UPDATE events SET digested = 1 WHERE digested = 0').run();
  else for (const id of ids) db.prepare('UPDATE events SET digested = 1 WHERE id = ?').run(Number(id));
}

export function prune() {
  const db = open();
  const old = new Date(Date.now() - config().diary.retentionDays * 864e5).toISOString();
  db.prepare("DELETE FROM events WHERE ts < ? AND (digested = 1 OR flag IS NULL)").run(old);
  db.prepare('DELETE FROM injected WHERE ts < ?').run(Date.now() - 2 * 864e5);
  db.prepare("UPDATE nodes SET status = 'retired' WHERE status = 'active' AND expires IS NOT NULL AND expires < ?").run(now());
}

// Agents: every client has an identity and a family; tokens only for network adapters.
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

export function addAgent({ id, name, family, perms = 'rw', upstream, style }) {
  if (!id || !family) throw new Error('id and family are required');
  const token = 'amem_' + crypto.randomBytes(18).toString('base64url');
  open().prepare(`INSERT INTO agents(id, name, family, token_hash, perms, upstream, style, created)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, family=excluded.family,
      token_hash=excluded.token_hash, perms=excluded.perms, upstream=excluded.upstream, style=excluded.style, revoked=0`)
    .run(id, name || id, family, hashToken(token), perms, upstream || null, style || null, now());
  return token;
}

export function agentByToken(token) {
  if (!token) return null;
  const a = open().prepare('SELECT * FROM agents WHERE token_hash = ? AND revoked = 0').get(hashToken(token));
  return a ? { agent: a.id, name: a.name, family: a.family, perms: a.perms, upstream: a.upstream, style: a.style } : null;
}

export const listAgents = () => open().prepare('SELECT id, name, family, perms, upstream, style, created, revoked FROM agents').all();

export function revokeAgent(id, { purge = false } = {}) {
  const db = open();
  db.prepare('UPDATE agents SET revoked = 1 WHERE id = ?').run(id);
  if (purge) db.prepare("UPDATE nodes SET status = 'retired', updated = ? WHERE source_agent = ?").run(now(), id);
}
