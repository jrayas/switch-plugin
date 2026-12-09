import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { dbPath } from './paths.ts';

export type OwnedKind = 'plugin' | 'skill' | 'mcp';

/** The entries the tool itself wrote into one project's settings, with the value it wrote. */
export interface Owned {
  plugin: Record<string, boolean>;
  skill: Record<string, string>;
  mcp: string[];
}

export interface ApplyLogRow {
  id: number;
  ts: number;
  project: string;
  trigger: string;
  changed: string;
  before_content: string | null;
  after_content: string;
  owned_before: string;
  undone: number;
}

let db: Database | undefined;
let openedAt: string | undefined;

export function openDb(): Database {
  const file = dbPath();
  if (db && openedAt === file) return db;
  db?.close();
  mkdirSync(dirname(file), { recursive: true });
  db = new Database(file, { create: true });
  openedAt = file;
  db.run('PRAGMA journal_mode = WAL');
  db.run('PRAGMA busy_timeout = 2000');
  db.run(`CREATE TABLE IF NOT EXISTS owned_keys (
    project TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('plugin','skill','mcp')),
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (project, kind, key)
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS apply_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    project TEXT NOT NULL,
    trigger TEXT NOT NULL CHECK (trigger IN ('cli','session-start','undo')),
    changed TEXT NOT NULL,
    before_content TEXT,
    after_content TEXT NOT NULL,
    owned_before TEXT NOT NULL,
    undone INTEGER NOT NULL DEFAULT 0
  )`);
  db.run('CREATE INDEX IF NOT EXISTS apply_log_project ON apply_log (project, id)');
  db.run(`CREATE TABLE IF NOT EXISTS tool_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    project TEXT NOT NULL,
    session_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    source_kind TEXT NOT NULL CHECK (source_kind IN ('plugin','skill','mcp','builtin')),
    source TEXT NOT NULL
  )`);
  db.run('CREATE INDEX IF NOT EXISTS tool_events_project ON tool_events (project, source, ts)');
  return db;
}

export function closeDb(): void {
  db?.close();
  db = undefined;
  openedAt = undefined;
}

export function emptyOwned(): Owned {
  return { plugin: {}, skill: {}, mcp: [] };
}

export function getOwned(project: string): Owned {
  const rows = openDb()
    .query('SELECT kind, key, value FROM owned_keys WHERE project = ?')
    .all(project) as { kind: OwnedKind; key: string; value: string }[];
  const owned = emptyOwned();
  for (const r of rows) {
    if (r.kind === 'plugin') owned.plugin[r.key] = JSON.parse(r.value);
    else if (r.kind === 'skill') owned.skill[r.key] = JSON.parse(r.value);
    else owned.mcp.push(r.key);
  }
  owned.mcp.sort();
  return owned;
}

function writeOwned(project: string, owned: Owned): void {
  const d = openDb();
  d.query('DELETE FROM owned_keys WHERE project = ?').run(project);
  const ins = d.query('INSERT INTO owned_keys (project, kind, key, value) VALUES (?, ?, ?, ?)');
  for (const [k, v] of Object.entries(owned.plugin)) ins.run(project, 'plugin', k, JSON.stringify(v));
  for (const [k, v] of Object.entries(owned.skill)) ins.run(project, 'skill', k, JSON.stringify(v));
  for (const k of owned.mcp) ins.run(project, 'mcp', k, 'true');
}

/** Records one write and the new ownership in a single transaction. */
export function recordApply(entry: {
  project: string;
  trigger: 'cli' | 'session-start' | 'undo';
  changed: unknown;
  beforeContent: string | null;
  afterContent: string;
  ownedBefore: Owned;
  ownedAfter: Owned;
}): number {
  const d = openDb();
  let id = 0;
  d.transaction(() => {
    const res = d
      .query(
        `INSERT INTO apply_log (ts, project, trigger, changed, before_content, after_content, owned_before)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        Date.now(),
        entry.project,
        entry.trigger,
        JSON.stringify(entry.changed),
        entry.beforeContent,
        entry.afterContent,
        JSON.stringify(entry.ownedBefore),
      );
    id = Number(res.lastInsertRowid);
    writeOwned(entry.project, entry.ownedAfter);
  })();
  return id;
}

export function lastUndoable(project: string): ApplyLogRow | undefined {
  return openDb()
    .query(
      `SELECT * FROM apply_log WHERE project = ? AND undone = 0 AND trigger != 'undo' ORDER BY id DESC LIMIT 1`,
    )
    .get(project) as ApplyLogRow | undefined;
}

export function markUndone(id: number, project: string, ownedRestored: Owned): void {
  const d = openDb();
  d.transaction(() => {
    d.query('UPDATE apply_log SET undone = 1 WHERE id = ?').run(id);
    writeOwned(project, ownedRestored);
  })();
}

export interface ToolEvent {
  project: string;
  session_id: string;
  tool: string;
  source_kind: 'plugin' | 'skill' | 'mcp' | 'builtin';
  source: string;
}

export function recordToolEvent(e: ToolEvent, ts = Date.now()): void {
  openDb()
    .query('INSERT INTO tool_events (ts, project, session_id, tool, source_kind, source) VALUES (?, ?, ?, ?, ?, ?)')
    .run(ts, e.project, e.session_id, e.tool, e.source_kind, e.source);
}

export interface UsageRow {
  source_kind: string;
  source: string;
  calls: number;
  last_ts: number;
}

/** Calls per source since `sinceTs`, for one project or (project undefined) all of them. */
export function usageSince(sinceTs: number, project?: string): UsageRow[] {
  const where = project ? 'AND project = ?' : '';
  const args = project ? [sinceTs, project] : [sinceTs];
  return openDb()
    .query(
      `SELECT source_kind, source, COUNT(*) AS calls, MAX(ts) AS last_ts FROM tool_events
       WHERE ts >= ? ${where} GROUP BY source_kind, source ORDER BY calls DESC, source`,
    )
    .all(...args) as UsageRow[];
}

/** When tracking first saw this project (null when there is no data). */
export function firstEventTs(project?: string): number | null {
  const row = (project
    ? openDb().query('SELECT MIN(ts) AS t FROM tool_events WHERE project = ?').get(project)
    : openDb().query('SELECT MIN(ts) AS t FROM tool_events').get()) as { t: number | null } | null;
  return row?.t ?? null;
}

export function deleteEventsBefore(ts: number): number {
  return Number(openDb().query('DELETE FROM tool_events WHERE ts < ?').run(ts).changes);
}

/** Plugin calls per source per UTC day since `sinceTs`, for one project. */
export function dailyPluginUsage(project: string, sinceTs: number): { source: string; day: number; calls: number }[] {
  return openDb()
    .query(
      `SELECT source, CAST(ts / 86400000 AS INTEGER) AS day, COUNT(*) AS calls FROM tool_events
       WHERE project = ? AND ts >= ? AND source_kind = 'plugin' GROUP BY source, day`,
    )
    .all(project, sinceTs) as { source: string; day: number; calls: number }[];
}

export function trackedProjects(): string[] {
  return (openDb().query('SELECT DISTINCT project FROM tool_events').all() as { project: string }[]).map((r) => r.project);
}
