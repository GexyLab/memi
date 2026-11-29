// One API for every adapter (CLI, MCP, REST, proxy): same verbs, same rules.
import fs from 'node:fs';
import path from 'node:path';
import { learn, feedback, record, edit, getNode, pendingDigest, markDigested, prune, deleteNode, dropEvents, rowToNode } from './store.js';
import { recall, render, pendingCount } from './recall.js';
import { projectKey, currentOs } from './context.js';
import { open, HOME } from './db.js';
import { config } from './config.js';
import { VERSION } from './version.js';
import { moduleRecall, listModules } from './modules.js';

export function ctxFrom(input, who) {
  return {
    event: input.event || 'query',
    agent: who.agent, family: who.family,
    project: input.project || projectKey(input.cwd) || null,
    os: input.os || currentOs(),
    session: input.session || null,
    prompt: input.prompt, query: input.query,
    tool: input.tool, command: input.command, paths: input.paths || [],
    budget: input.budget, maxItems: input.maxItems, dryRun: input.dryRun,
    cwd: input.cwd || null, transcript: input.transcript || null,
  };
}

export function apiRecall(input, who) {
  const ctx = ctxFrom(input, who);
  const items = recall(ctx);
  let text = render(items, ctx);
  if (ctx.event === 'session') {
    const p = pendingCount();
    if (p >= config().diary.digestNotice) text += `\n- (${p} raw events wait for consolidation: at a natural pause run \`amem digest\` and turn real lessons into rules)`;
  }
  const extra = moduleRecall(ctx);
  if (extra) text = text ? `${text}\n${extra}` : extra;
  return { text, project: ctx.project, items: items.map((i) => ({ id: i.n.id, kind: i.n.kind, score: +i.score.toFixed(3), foreign: i.foreign, line: i.line })) };
}

// The key a scope needs: project → repo key, env → OS, agent → model family, person → none.
function scopeKey(scope, input, who) {
  if (input.scope_key !== undefined) return input.scope_key;
  if (scope === 'project') {
    const key = input.project || projectKey(input.cwd || process.cwd());
    if (!key) throw new Error('scope project: no project found (pass project or run inside a git repo)');
    return key;
  }
  if (scope === 'env') return input.os || currentOs();
  if (scope === 'agent') return who.family;
  return null;
}

export function apiLearn(input, who) {
  const scope = input.scope || 'person';
  const scope_key = scopeKey(scope, input, who);
  const r = learn({ ...input, scope, scope_key, triggers: input.triggers || { kw: input.kw, cmd: input.cmd, path: input.path, tool: input.tool, always: input.always, exact: input.exact } }, who);
  return { id: r.id, merged: r.merged, line: `[${r.node.id}] ${r.node.text}`, trust: r.node.trust };
}

export function apiFeedback({ id, verdict, reason, byUser }, who) {
  const n = feedback(id, verdict, who, { reason, byUser });
  return { id, status: n.status, trust: +n.trust.toFixed(2) };
}

export function apiRecord(input, who) {
  return { id: record({ kind: input.kind || 'observation', text: input.text, ref: input.ref, dedupe: input.dedupe }, who, { session: input.session, project: input.project || projectKey(input.cwd) }) };
}

export function apiDigest({ all, limit } = {}) {
  prune();
  return pendingDigest({ all, limit }).map((e) => ({ id: e.id, ts: e.ts.slice(0, 16), agent: e.agent, project: e.project, kind: e.kind, flag: e.flag, text: e.text, before: e.ref }));
}

export const apiDigestDone = ({ ids }) => (markDigested(ids === 'all' ? 'all' : [].concat(ids)), { ok: true });
export const apiDigestDrop = ({ ids }) => (dropEvents(ids), { ok: true });
export const apiDelete = ({ id }) => (deleteNode(id), { id, deleted: true });
export const apiShow = ({ id }) => getNode(id);
// A new scope gets its key the same way learn does (cwd/project, OS, family), so a node never ends up
// in a project scope without a project: such a node would match nowhere.
export function apiEdit({ id, cwd, project, os, ...patch }, who) {
  if (patch.scope) patch.scope_key = scopeKey(patch.scope, { scope_key: patch.scope_key, cwd, project, os }, who);
  return edit(id, patch);
}

// full: every column (why, triggers, dates…), for the Memi window.
export function apiList({ kind, scope, project, status = 'active', from, full } = {}) {
  const rows = full ? open().prepare('SELECT * FROM nodes ORDER BY kind, scope, created').all().map(rowToNode)
    : open().prepare('SELECT id, kind, scope, scope_key, source_family, basis, trust, fired, confirmed, contradicted, status, text FROM nodes ORDER BY kind, scope, created').all();
  return rows.filter((r) => (!kind || r.kind === kind) && (!scope || r.scope === scope) && (!project || r.scope_key === project)
    && (status === 'all' || r.status === status) && (!from || r.source_family === from));
}

// What is installed and where: the Memi window's About tab, `amem info`.
export function apiInfo() {
  const c = config();
  const db = path.join(HOME, 'memory.db');
  const size = ['', '-wal'].reduce((n, x) => { try { return n + fs.statSync(db + x).size; } catch { return n; } }, 0);
  const q = (sql) => open().prepare(sql).get().n;
  return {
    version: VERSION, node: process.versions.node, dataDir: HOME, db, dbBytes: size,
    configFile: c.file, userFile: c.userFile,
    counts: {
      active: q("SELECT COUNT(*) n FROM nodes WHERE status = 'active'"),
      inactive: q("SELECT COUNT(*) n FROM nodes WHERE status != 'active'"),
      pending: pendingCount(),
      agents: q('SELECT COUNT(*) n FROM agents WHERE revoked = 0'),
      modules: listModules().filter((m) => m.status === 'ok').length,
    },
  };
}
