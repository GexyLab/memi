// Modules at run time: load the usable ones once per process, then call the enabled ones (per-user setting
// modules.<id>.enabled, applied without a restart). A module never breaks Memi: every call is guarded and its
// errors go to <dataDir>/module-errors.log.
//
// A module's entry file exports by default an object with any of:
//   migrate(db)                     create its own tables (name them m_<id>_*), called once per process
//   recall(ctx, api)                text to add when Memi speaks to the assistant: a string, an array of lines, or nothing
//                                   ctx: { event, agent, family, project, os, session, prompt, query, tool, command,
//                                          paths, cwd, transcript, dryRun }
//   commands: { <name>: { help, run(args, api) } }       `amem <name> …`; args: { pos, flags, cwd, who }
//   mcpTools: [ { name, description, inputSchema, title?, annotations?, readOnly?, run(input, who, api, call) } ]
//                                   or mcpTools(api, who) returning that list for that caller (one that changes, e.g. a gateway's); call: { client,
//                                   capabilities, era: 'modern'|'legacy', inputResponses, requestState }.
//                                   run returns a value (shown as text), { raw: { content, structuredContent?,
//                                   isError? } } (an MCP result as is), or { inputRequired: { inputRequests,
//                                   requestState } } (ask the client first, 2026-07-28 multi-round-trip)
//   toolPermission(name, api)       for the Claude Code hook: 'allow' | 'ask' | 'deny' | null for one of its tools
// api: { id, version, settings, db, home, memiVersion, record(event, who, ctx), log(message) }
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { discoverModules } from './module-manifest.js';
import { config } from './config.js';
import { open, HOME } from './db.js';
import { record } from './store.js';
import { VERSION } from './version.js';

const MAX_TEXT = 2000; // characters a module may add at one moment
export const CORE_COMMANDS = new Set(['learn', 'ok', 'no', 'edit', 'retire', 'restore', 'delete', 'recall', 'record', 'digest',
  'list', 'show', 'agent', 'export', 'serve', 'project', 'config', 'info', 'rpc', 'version', '--version', 'modules', 'help', 'update']);

let loaded = null; // Map id → { info, impl, status, problem }
let loading = null;

export function logModuleError(id, where, e) {
  try {
    fs.mkdirSync(HOME, { recursive: true });
    fs.appendFileSync(path.join(HOME, 'module-errors.log'), `${new Date().toISOString()} [${id}] ${where}: ${e?.stack || e}\n`);
  } catch { /* logging must never fail the caller */ }
}

// Imports every usable module (enabled or not, so enabling one later needs no restart) and runs its migrate().
export function loadModules() {
  if (loading) return loading;
  loading = (async () => {
    const map = new Map();
    for (const info of discoverModules()) {
      const entry = { info, impl: null, status: info.status, problem: info.problem };
      if (info.status === 'ok') {
        try {
          const mod = await import(pathToFileURL(path.join(info.dir, info.manifest.entry || 'index.js')).href);
          const impl = mod.default;
          if (!impl || typeof impl !== 'object') throw new Error('the entry file must export an object by default');
          entry.impl = impl;
          if (typeof impl.migrate === 'function') impl.migrate(open());
        } catch (e) {
          entry.status = 'error';
          entry.problem = String(e?.message || e);
          entry.impl = null;
          logModuleError(info.id, 'load', e);
        }
      }
      map.set(info.id, entry);
    }
    loaded = map;
    return map;
  })();
  return loading;
}

const usable = () => (loaded ? [...loaded.values()].filter((m) => m.impl) : []);
const settingsOf = (id) => config().modules?.[id] || {};
export const isEnabled = (id) => settingsOf(id).enabled === true;

function apiFor(m) {
  const { enabled, ...settings } = settingsOf(m.info.id);
  return {
    id: m.info.id, version: m.info.manifest.version, settings: Object.freeze(settings), db: open(), home: HOME, memiVersion: VERSION,
    record: (ev, who, ctx) => record(ev, who, ctx),
    log: (msg) => logModuleError(m.info.id, 'log', msg),
  };
}

// Text the enabled modules add at this moment, already joined; '' when none.
export function moduleRecall(ctx) {
  const parts = [];
  const frozen = Object.freeze({ ...ctx });
  for (const m of usable()) {
    if (typeof m.impl.recall !== 'function' || !isEnabled(m.info.id)) continue;
    try {
      const out = m.impl.recall(frozen, apiFor(m));
      const text = (Array.isArray(out) ? out.filter((x) => typeof x === 'string').join('\n') : typeof out === 'string' ? out : '').trim();
      if (text) parts.push(text.length > MAX_TEXT ? text.slice(0, MAX_TEXT - 1) + '…' : text);
    } catch (e) { logModuleError(m.info.id, `recall ${ctx.event}`, e); }
  }
  return parts.join('\n');
}

// A module command by name: { module, run(args) } (run throws when the module is disabled), or null.
export function moduleCommand(name) {
  if (CORE_COMMANDS.has(name)) return null;
  for (const m of usable()) {
    const c = m.impl.commands?.[name];
    if (!c || typeof c.run !== 'function') continue;
    return {
      module: m.info.id, help: c.help || name,
      run: async (args) => {
        if (!isEnabled(m.info.id)) throw new Error(`module ${m.info.id} is turned off (amem modules enable ${m.info.id})`);
        return c.run(args, apiFor(m));
      },
    };
  }
  return null;
}

// Help lines of the enabled modules' commands.
export function moduleHelp() {
  const lines = [];
  for (const m of usable()) {
    if (!isEnabled(m.info.id)) continue;
    for (const [name, c] of Object.entries(m.impl.commands || {})) if (!CORE_COMMANDS.has(name)) lines.push(`  ${c.help || name}    (module ${m.info.id})`);
  }
  return lines;
}

// MCP tools of the enabled modules, in the shape of src/mcp.js (run(input, who)).
export function moduleTools(reserved = new Set(), who) {
  const tools = [];
  for (const m of usable()) {
    if (!isEnabled(m.info.id)) continue;
    let list;
    try { list = typeof m.impl.mcpTools === 'function' ? m.impl.mcpTools(apiFor(m), who) : m.impl.mcpTools; } catch (e) { logModuleError(m.info.id, 'mcpTools', e); continue; }
    for (const t of Array.isArray(list) ? list : []) {
      if (!t?.name || typeof t.run !== 'function' || reserved.has(t.name)) continue;
      reserved.add(t.name);
      tools.push({
        name: t.name, ...(t.title && { title: t.title }), description: t.description || '',
        inputSchema: t.inputSchema || { type: 'object', properties: {} }, ...(t.annotations && { annotations: t.annotations }),
        readOnly: !!t.readOnly, checksAccess: !!t.checksAccess, module: m.info.id,
        run: async (input, who, call = {}) => {
          try { return await t.run(input, who, apiFor(m), call); } catch (e) { logModuleError(m.info.id, `tool ${t.name}`, e); throw e; }
        },
      });
    }
  }
  return tools;
}

// What the enabled modules say about one of their tools for the Claude Code permission prompt (first answer wins).
export function moduleToolPermission(name) {
  for (const m of usable()) {
    if (typeof m.impl.toolPermission !== 'function' || !isEnabled(m.info.id)) continue;
    try {
      const d = m.impl.toolPermission(name, apiFor(m));
      if (d === 'allow' || d === 'ask' || d === 'deny') return { decision: d, module: m.info.id };
    } catch (e) { logModuleError(m.info.id, 'toolPermission', e); }
  }
  return null;
}

// Every module found, for `amem modules` and the Memi window.
export function listModules() {
  const all = loaded ? [...loaded.values()] : discoverModules().map((info) => ({ info, impl: null, status: info.status, problem: info.problem }));
  return all.map((m) => {
    const man = m.info.manifest || {};
    const s = settingsOf(m.info.id);
    return {
      id: m.info.id, version: man.version || null, dir: m.info.dir, status: m.status, problem: m.problem || null,
      name: man.name || { en: m.info.id }, description: man.description || null,
      enabled: m.status === 'ok' && s.enabled === true, enabledByDefault: man.enabledByDefault !== false,
      settings: man.settings || {}, values: Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'enabled')),
      commands: m.impl ? Object.keys(m.impl.commands || {}).filter((n) => !CORE_COMMANDS.has(n)) : [],
      tools: (() => { try { const l = typeof m.impl?.mcpTools === 'function' ? m.impl.mcpTools(apiFor(m)) : m.impl?.mcpTools; return Array.isArray(l) ? l.map((t) => t?.name).filter(Boolean) : []; } catch { return []; } })(),
    };
  });
}
