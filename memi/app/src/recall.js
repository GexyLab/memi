// Recall: pick the few nodes that matter for this moment, score them, format them for a model.
import { open } from './db.js';
import { config } from './config.js';
import { rowToNode } from './store.js';
import { norm, tokens, stem, globToRegex, normPath, commandParts } from './text.js';

const FAMILY_NAME = { claude: 'Claude', chatgpt: 'ChatGPT', openai: 'ChatGPT', deepseek: 'DeepSeek', gemini: 'Gemini', local: 'a local model', lilos: 'a lilOS agent' };
export const familyName = (f) => FAMILY_NAME[f] || f;

// Who wrote it in the Memi window: the person, so every AI reads it as its own.
export const USER_FAMILY = 'user';

function inScope(n, ctx) {
  switch (n.scope) {
    case 'person': return true;
    case 'env': return !n.scope_key || n.scope_key === ctx.os;
    case 'project': return !!ctx.project && n.scope_key === ctx.project;
    case 'agent': return n.scope_key === ctx.family; // a model's own quirks stay with that model
    default: return false;
  }
}

// Trust as seen by this reader: lessons of another AI stay low until the user or this family confirms them.
// A user confirmation counts only for the family that heard it ('user:<family>'), except one given in the
// Memi window ('user:user'), which counts for every family.
export function trustFor(n, family) {
  const foreign = n.source_family !== family && n.source_family !== USER_FAMILY;
  const low = foreign && !n.confirmed_by.some((x) => x === family || x === `user:${family}` || x === `user:${USER_FAMILY}`);
  return { foreign, low, trust: low ? Math.min(n.trust, 0.35) : n.trust };
}

function freshness(n) {
  const days = (Date.now() - Date.parse(n.last_confirmed || n.created)) / 864e5;
  return days > 365 ? 0.6 : days > 120 ? 0.85 : 1;
}

const usefulness = (n) => (1 + n.confirmed) / (1 + n.confirmed + 2 * n.contradicted);

function lexical(n, qStems) {
  if (!qStems.size) return 0;
  const own = new Set([...tokens(n.text), ...tokens(n.why), ...(n.triggers.kw || []).flatMap(tokens)].map(stem));
  let hits = 0; for (const t of qStems) if (own.has(t)) hits++;
  return Math.min(1, hits / 3);
}

function match(n, ctx) {
  const t = n.triggers;
  const ev = ctx.event;
  if (ev === 'session' || ev === 'subagent') {
    if (n.kind === 'core' && (ev === 'session' || n.scope === 'person' || n.scope === 'env')) return 1;
    if (ev === 'session' && t.always) return 1;
    if (ev === 'session' && n.kind === 'open' && n.scope === 'project') return 0.8;
    return 0;
  }
  if (n.kind === 'core') return 0; // already in context since session start (except the proxy, below)
  let m = 0;
  const text = norm(ctx.prompt || ctx.query || '');
  if (text && t.kw) for (const k of t.kw) if (text.includes(norm(k))) m = Math.max(m, 0.8);
  // Word overlap with the rule text, unless the rule asked to fire on its own triggers only.
  if (text && !t.exact) m = Math.max(m, 0.5 * lexical(n, ctx.qStems));
  if (ev === 'tool' || ctx.command || ctx.paths?.length) {
    // Regexes see each sub-command (so ^git works after "cd x &&"); keywords ignore quoted text
    // and heredoc bodies (a commit message must not trigger rules).
    const cp = ctx.command ? commandParts(ctx.command) : null;
    if (cp && t.cmd) for (const r of t.cmd) { try { const re = new RegExp(r, 'i'); if (cp.parts.some((p) => re.test(p))) m = Math.max(m, 1); } catch {} }
    if (cp && t.kw) { const c = norm(cp.bare.join(' ')); for (const k of t.kw) if (c.includes(norm(k))) m = Math.max(m, 0.55); }
    if (ctx.paths?.length && t.path) for (const g of t.path) { const re = globToRegex(g); if (ctx.paths.some((p) => re.test(normPath(p)))) m = Math.max(m, 0.9); }
    if (ctx.tool && t.tool?.some((x) => x.toLowerCase() === ctx.tool.toLowerCase())) m = Math.max(m, t.cmd || t.path ? m : 0.7);
  }
  return m;
}

export function recall(ctx) {
  const db = open();
  const { budget: BUDGET, maxItems: MAX_ITEMS, minScore: MIN_SCORE, repeatMinutes } = config().recall; // may change while running
  const REPEAT_MS = Object.fromEntries(Object.entries(repeatMinutes).map(([k, m]) => [k, m * 60e3]));
  const ev = ctx.event;
  const proxy = ev === 'proxy'; // stateless: everything relevant goes in every request
  const qStems = new Set(tokens(ctx.prompt || ctx.query || '').map(stem));
  const c = { ...ctx, qStems, event: proxy ? 'prompt' : ev };
  const rows = db.prepare("SELECT * FROM nodes WHERE status = 'active'").all().map(rowToNode).filter((n) => inScope(n, ctx));
  const seen = new Map();
  if (ctx.session && REPEAT_MS[ev]) {
    for (const r of db.prepare('SELECT node, ts FROM injected WHERE session = ?').all(ctx.session)) seen.set(r.node, r.ts);
  }
  const scored = [];
  for (const n of rows) {
    let m = match(n, c);
    if (proxy && (n.kind === 'core' || n.triggers.always)) m = 1;
    if (proxy && n.kind === 'open' && n.scope === 'project') m = Math.max(m, 0.6);
    if (!m) continue;
    const { foreign, low, trust } = trustFor(n, ctx.family);
    const score = (n.kind === 'core' && !low ? 1 : m * trust * usefulness(n) * freshness(n));
    if (MIN_SCORE[ev] && score < MIN_SCORE[ev] && !(n.kind === 'core' && ev === 'session')) continue;
    const last = seen.get(n.id);
    if (last && Date.now() - last < REPEAT_MS[ev]) continue;
    scored.push({ n, score, foreign, low, trust });
  }
  scored.sort((a, b) => (b.n.kind === 'core') - (a.n.kind === 'core') || b.score - a.score);
  const out = [];
  let used = 0;
  for (const s of scored) {
    if (out.length >= (ctx.maxItems || MAX_ITEMS[ev] || 10)) break;
    const line = formatLine(s);
    if (used + line.length > (ctx.budget || BUDGET[ev] || 2000)) continue;
    out.push({ ...s, line }); used += line.length + 1;
  }
  if (!ctx.dryRun && out.length) {
    const t = Date.now(), iso = new Date(t).toISOString();
    const up = db.prepare('UPDATE nodes SET fired = fired + 1, last_fired = ? WHERE id = ?');
    const inj = db.prepare('INSERT INTO injected(session, node, ts) VALUES(?,?,?) ON CONFLICT(session, node) DO UPDATE SET ts = excluded.ts');
    for (const o of out) { if (o.n.kind !== 'core') up.run(iso, o.n.id); if (ctx.session) inj.run(ctx.session, o.n.id, t); }
  }
  return out;
}

function formatLine({ n, foreign, low }) {
  const tags = [];
  if (foreign) tags.push(`from ${familyName(n.source_family)}, another AI · ${low ? 'trust low · unconfirmed here' : 'confirmed here'}`);
  else if (n.basis === 'observation' && n.confirmed === 0) tags.push('inferred, unconfirmed');
  if (n.contradicted > 0 && !foreign) tags.push(`contradicted ${n.contradicted}×`);
  const pre = n.kind === 'open' ? 'OPEN: ' : n.kind === 'pointer' ? 'SEE: ' : '';
  return `- [${n.id}]${tags.length ? ` (${tags.join('; ')})` : ''} ${pre}${n.text}${n.why ? ` — why: ${n.why}` : ''}`;
}

export function render(items, ctx = {}) {
  if (!items.length) return '';
  const head = ctx.event === 'session' || ctx.event === 'proxy'
    ? 'Memi — what you learned working with this user (ids for feedback):'
    : ctx.event === 'tool' ? 'Memi — rules for this action:' : 'Memi — relevant to this request:';
  return [head, ...items.map((i) => i.line)].join('\n');
}

export function pendingCount() {
  return open().prepare("SELECT COUNT(*) n FROM events WHERE digested = 0 AND flag IS NOT NULL AND kind NOT IN ('confirm','contradict')").get().n;
}
