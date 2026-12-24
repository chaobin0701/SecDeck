import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { RuntimeEvent } from '@sentinelforge/contracts';

export interface ControlRecord {
  id: string;
  sessionId: string;
  status: string;
  desired: string;
  step: number;
}
export class RuntimeStore {
  readonly database: DatabaseSync;
  readonly instanceId: string;
  constructor(directory: string) {
    mkdirSync(directory, { recursive: true });
    this.database = new DatabaseSync(path.join(directory, 'control.sqlite'));
    this.database.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS controls (id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, status TEXT NOT NULL, desired TEXT NOT NULL, step INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, runId TEXT NOT NULL, sessionId TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, createdAt TEXT NOT NULL);`);
    this.database
      .prepare('INSERT OR IGNORE INTO metadata VALUES (?, ?)')
      .run('instanceId', crypto.randomUUID());
    this.instanceId = (
      this.database.prepare('SELECT value FROM metadata WHERE key = ?').get('instanceId') as {
        value: string;
      }
    ).value;
  }
  get(id: string) {
    return this.database.prepare('SELECT * FROM controls WHERE id = ?').get(id) as unknown as
      | ControlRecord
      | undefined;
  }
  admit(id: string, sessionId: string, desired = 'running') {
    this.database
      .prepare(
        `INSERT INTO controls (id, sessionId, status, desired) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET desired = excluded.desired`,
      )
      .run(id, sessionId, 'queued', desired);
  }
  desire(id: string, desired: string) {
    this.database.prepare('UPDATE controls SET desired = ? WHERE id = ?').run(desired, id);
  }
  step(id: string, step: number) {
    this.database.prepare('UPDATE controls SET step = ? WHERE id = ?').run(step, id);
  }
  metadata(key: string): unknown {
    const row = this.database.prepare('SELECT value FROM metadata WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? JSON.parse(row.value) : undefined;
  }
  saveMetadata(key: string, value: unknown) {
    this.database
      .prepare(
        'INSERT INTO metadata (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      )
      .run(key, JSON.stringify(value));
  }
  event(
    runId: string,
    sessionId: string,
    type: string,
    data: Record<string, unknown>,
    id: string = crypto.randomUUID(),
  ) {
    this.database
      .prepare(
        'INSERT OR IGNORE INTO events (id,runId,sessionId,type,data,createdAt) VALUES (?,?,?,?,?,?)',
      )
      .run(id, runId, sessionId, type, JSON.stringify(data), new Date().toISOString());
  }
  status(id: string, status: string, extra: Record<string, unknown> = {}) {
    const current = this.get(id);
    if (!current || current.status === status) return;
    this.database.exec('BEGIN');
    try {
      this.database.prepare('UPDATE controls SET status = ? WHERE id = ?').run(status, id);
      this.event(id, current.sessionId, 'run.status', { status, ...extra });
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }
  events(after: number, limit = 200): RuntimeEvent[] {
    const rows = this.database
      .prepare('SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?')
      .all(after, limit);
    return rows.map(
      (row) => ({ ...row, data: JSON.parse(row.data as string) }) as unknown as RuntimeEvent,
    );
  }
  close() {
    this.database.close();
  }
}
