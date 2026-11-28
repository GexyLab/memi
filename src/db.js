// Storage: one SQLite file (node:sqlite, WAL). Every adapter opens it directly,
// so hooks and CLI work even when the HTTP service is not running.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const HOME = process.env.AMEM_HOME || path.join(os.homedir(), '.agent-memory');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS nodes(
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                 -- core | rule | fact | pointer | open
  text TEXT NOT NULL,                 -- the line injected into a model's context
  why TEXT,
  scope TEXT NOT NULL DEFAULT 'person', -- person | env | project | agent
  scope_key TEXT,                     -- env: os (win32…) | project: key | agent: family
  triggers TEXT NOT NULL DEFAULT '{}',-- {always,kw[],cmd[],path[],tool[]}
  source_agent TEXT NOT NULL,
  source_family TEXT NOT NULL,
  basis TEXT NOT NULL,                -- user-correction | user-stated | own-error | observation | imported
  trust REAL NOT NULL,
  fired INTEGER NOT NULL DEFAULT 0,
  confirmed INTEGER NOT NULL DEFAULT 0,
  contradicted INTEGER NOT NULL DEFAULT 0,
  confirmed_by TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active', -- active | superseded | retired
  created TEXT, updated TEXT, last_fired TEXT, last_confirmed TEXT, expires TEXT
);
CREATE TABLE IF NOT EXISTS edges(
  src TEXT NOT NULL, dst TEXT NOT NULL, type TEXT NOT NULL, created TEXT,
  PRIMARY KEY(src, dst, type)
);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT, agent TEXT, family TEXT, session TEXT, project TEXT,
  kind TEXT, text TEXT, ref TEXT, flag TEXT, hash TEXT,
  digested INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS events_pending ON events(digested, flag);
CREATE INDEX IF NOT EXISTS events_hash ON events(hash);
CREATE TABLE IF NOT EXISTS agents(
  id TEXT PRIMARY KEY, name TEXT, family TEXT NOT NULL,
  token_hash TEXT, perms TEXT NOT NULL DEFAULT 'rw',
  upstream TEXT, style TEXT,
  created TEXT, revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS injected(
  session TEXT NOT NULL, node TEXT NOT NULL, ts INTEGER NOT NULL,
  PRIMARY KEY(session, node)
);
CREATE TABLE IF NOT EXISTS sessions(
  id TEXT PRIMARY KEY, agent TEXT, project TEXT, started TEXT, last_assistant TEXT
);
`;

let db;
export function open(file) {
  if (db) return db;
  fs.mkdirSync(HOME, { recursive: true });
  db = new DatabaseSync(file || path.join(HOME, 'memory.db'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000;');
  db.exec(SCHEMA);
  return db;
}

export function close() { if (db) { db.close(); db = null; } }

export const now = () => new Date().toISOString();
