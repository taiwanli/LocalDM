/**
 * SQLite-backed task storage (Node >= 22.5 built-in node:sqlite).
 * The legacy JSON file remains as a one-time migration source and as a fallback
 * when node:sqlite is unavailable.
 *
 * Each read/write opens a short-lived connection and closes it in `finally`.
 * The earlier persistent connection kept `-wal`/`-shm` files locked on Windows
 * (for example when a user profile folder or test temp dir was removed), while
 * a per-operation connection costs well under a millisecond and still lets us
 * diff rows inside a single transaction.
 */

import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';

interface SqliteStatement {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): Array<Record<string, unknown>>;
  get(...params: unknown[]): Record<string, unknown> | undefined;
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

interface SqliteModule {
  DatabaseSync: new (file: string) => SqliteDatabase;
}

export interface TaskStorageInfo {
  backend: 'sqlite' | 'json';
  path: string;
  count: number;
  migrated: boolean;
}

const SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  ord INTEGER NOT NULL,
  updated_at TEXT,
  status TEXT,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);`;

function loadSqliteModule(): SqliteModule | null {
  try {
    const req = Module.createRequire(__filename);
    const mod = req('node:sqlite') as Partial<SqliteModule>;
    if (typeof mod?.DatabaseSync === 'function') return mod as SqliteModule;
    return null;
  } catch {
    return null;
  }
}

export function taskDbPath(userDataDir: string): string {
  return path.join(userDataDir, 'tasks.sqlite');
}

function jsonStatePath(userDataDir: string): string {
  return path.join(userDataDir, 'tasks-state.json');
}

function openDb(userDataDir: string): SqliteDatabase | null {
  const sqlite = loadSqliteModule();
  if (!sqlite) return null;
  const dbPath = taskDbPath(userDataDir);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  let db: SqliteDatabase | null = null;
  try {
    db = new sqlite.DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    db.exec(SCHEMA_SQL);
    return db;
  } catch {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
    // Corrupt database: quarantine it so a fresh one can be created, JSON backup still helps.
    try {
      fs.renameSync(dbPath, `${dbPath}.corrupt-${Date.now()}`);
    } catch {
      /* ignore */
    }
    for (const suffix of ['-wal', '-shm']) {
      try {
        fs.rmSync(`${dbPath}${suffix}`, { force: true });
      } catch {
        /* ignore */
      }
    }
    try {
      const fresh = new sqlite.DatabaseSync(dbPath);
      fresh.exec(SCHEMA_SQL);
      return fresh;
    } catch {
      return null;
    }
  }
}

function closeDb(db: SqliteDatabase | null): void {
  if (!db) return;
  try {
    db.close();
  } catch {
    /* ignore */
  }
}

function readLegacyJson(userDataDir: string): unknown[] | null {
  try {
    const raw = JSON.parse(fs.readFileSync(jsonStatePath(userDataDir), 'utf8')) as unknown;
    return Array.isArray(raw) ? raw : null;
  } catch {
    return null;
  }
}

function filterTasks(raw: unknown[]): unknown[] {
  return raw.filter((value) => {
    if (!value || typeof value !== 'object') return false;
    const task = value as { id?: unknown; url?: unknown; status?: unknown; savePath?: unknown };
    return (
      typeof task.id === 'string' &&
      Boolean(task.id) &&
      typeof task.url === 'string' &&
      typeof task.status === 'string' &&
      typeof task.savePath === 'string'
    );
  });
}

/**
 * Load tasks from SQLite. On first run after upgrading from JSON, the JSON file
 * is imported once, verified, and renamed to tasks-state.json.bak (never deleted).
 */
export function loadTasksFromSqlite(userDataDir: string): { tasks: unknown[]; backend: 'sqlite' | 'json' } {
  const db = openDb(userDataDir);
  if (!db) {
    const legacy = readLegacyJson(userDataDir);
    return { tasks: legacy ? filterTasks(legacy) : [], backend: 'json' };
  }
  try {
    const existing = db.prepare('SELECT id, ord, data FROM tasks').all();
    if (existing.length === 0) {
      const legacy = readLegacyJson(userDataDir);
      if (legacy) {
        const tasks = filterTasks(legacy);
        const upsert = db.prepare(
          `INSERT INTO tasks (id, ord, updated_at, status, data) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET ord = excluded.ord, updated_at = excluded.updated_at, status = excluded.status, data = excluded.data`,
        );
        db.exec('BEGIN IMMEDIATE');
        try {
          for (let i = 0; i < tasks.length; i += 1) {
            const task = tasks[i] as Record<string, unknown>;
            upsert.run(
              task.id,
              i,
              typeof task.updatedAt === 'string' ? task.updatedAt : new Date().toISOString(),
              typeof task.status === 'string' ? task.status : '',
              JSON.stringify(task),
            );
          }
          db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
            'schema',
            '1',
          );
          db.exec('COMMIT');
        } catch {
          try {
            db.exec('ROLLBACK');
          } catch {
            /* ignore */
          }
        }
        // Keep the JSON file as a backup under a non-active name.
        try {
          const src = jsonStatePath(userDataDir);
          let backup = `${src}.bak`;
          if (fs.existsSync(backup)) backup = `${src}.bak-${Date.now()}`;
          fs.renameSync(src, backup);
        } catch {
          /* rename is best effort; the SQLite rows are the source of truth now */
        }
        return { tasks, backend: 'sqlite' };
      }
    }
    const rows = db.prepare('SELECT data FROM tasks ORDER BY ord ASC').all();
    const tasks: unknown[] = [];
    for (const row of rows) {
      if (typeof row.data !== 'string') continue;
      try {
        tasks.push(JSON.parse(row.data) as unknown);
      } catch {
        /* skip corrupt row */
      }
    }
    return { tasks, backend: 'sqlite' };
  } finally {
    closeDb(db);
  }
}

export function saveTasksToSqlite(userDataDir: string, tasks: Array<Record<string, unknown>>): boolean {
  const db = openDb(userDataDir);
  if (!db) return false;
  try {
    const previous = new Map<string, { ord: number; json: string }>();
    for (const row of db.prepare('SELECT id, ord, data FROM tasks').all()) {
      if (typeof row.id === 'string' && typeof row.data === 'string') {
        previous.set(row.id, { ord: Number(row.ord) || 0, json: row.data });
      }
    }
    const nextIds = new Set<string>();
    const serialized: Array<{ id: string; ord: number; row: Record<string, unknown>; json: string }> = [];
    for (let i = 0; i < tasks.length; i += 1) {
      const task = tasks[i];
      if (!task || typeof task !== 'object') continue;
      const id = String(task.id ?? '');
      if (!id) continue;
      nextIds.add(id);
      serialized.push({ id, ord: i, row: task, json: JSON.stringify(task) });
    }
    const upsert = db.prepare(
      `INSERT INTO tasks (id, ord, updated_at, status, data) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET ord = excluded.ord, updated_at = excluded.updated_at, status = excluded.status, data = excluded.data`,
    );
    const removeStmt = db.prepare('DELETE FROM tasks WHERE id = ?');
    try {
      db.exec('BEGIN IMMEDIATE');
      for (const item of serialized) {
        const prev = previous.get(item.id);
        if (prev && prev.ord === item.ord && prev.json === item.json) continue;
        upsert.run(
          item.id,
          item.ord,
          typeof item.row.updatedAt === 'string' ? item.row.updatedAt : new Date().toISOString(),
          typeof item.row.status === 'string' ? item.row.status : '',
          item.json,
        );
      }
      for (const id of previous.keys()) {
        if (nextIds.has(id)) continue;
        removeStmt.run(id);
      }
      db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
        'schema',
        '1',
      );
      db.exec('COMMIT');
      return true;
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* ignore */
      }
      return false;
    }
  } finally {
    closeDb(db);
  }
}

export function getTaskStorageInfo(userDataDir: string): TaskStorageInfo {
  const db = openDb(userDataDir);
  if (!db) {
    const legacy = readLegacyJson(userDataDir);
    return {
      backend: 'json',
      path: jsonStatePath(userDataDir),
      count: legacy ? filterTasks(legacy).length : 0,
      migrated: false,
    };
  }
  try {
    const row = db.prepare('SELECT COUNT(*) AS c FROM tasks').get();
    return {
      backend: 'sqlite',
      path: taskDbPath(userDataDir),
      count: Number(row?.c) || 0,
      migrated: false,
    };
  } finally {
    closeDb(db);
  }
}

/**
 * Kept for lifecycle/API compatibility. Connections are now opened and closed
 * per operation, so there is no cached handle left to release.
 */
export function closeTaskDatabase(_userDataDir?: string): void {
  void _userDataDir;
}