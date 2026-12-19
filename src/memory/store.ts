/**
 * The memory store: every finished exchange, with the moment it happened.
 *
 * SQLite because the two lookups memory needs are exactly what it is good at:
 *   - "what did I ask on 3 November?"  -> an indexed equality/range on a date
 *   - "that Postgres hosting question" -> full-text search (FTS5, built in)
 *
 * It is Node's built-in SQLite (node:sqlite), so `npm install` compiles nothing.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { NewTurn, SearchRecord, Source, Turn } from '../types.ts';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS turns (
    id         INTEGER PRIMARY KEY,
    session_id TEXT    NOT NULL,
    asked_at   INTEGER NOT NULL,  -- epoch ms, UTC: the exact instant
    tz         TEXT    NOT NULL,  -- the user's timezone at that instant
    local_date TEXT    NOT NULL,  -- YYYY-MM-DD on the user's calendar
    question   TEXT    NOT NULL,
    answer     TEXT    NOT NULL,
    searches   TEXT    NOT NULL,  -- JSON: what was searched, so it can be re-run
    sources    TEXT    NOT NULL,  -- JSON: what the answer was based on
    metrics    TEXT               -- JSON: timings
  );
  -- "On 3 November" is a question about the user's calendar day, so the local
  -- date is stored at write time and looked up directly at read time.
  CREATE INDEX IF NOT EXISTS turns_by_day     ON turns (local_date, asked_at);
  CREATE INDEX IF NOT EXISTS turns_by_session ON turns (session_id, asked_at);
  -- Porter stemming lets "hosting" find "hosted".
  CREATE VIRTUAL TABLE IF NOT EXISTS turns_fts
    USING fts5 (question, answer, tokenize = 'porter unicode61');
`;

type Row = {
  id: number;
  session_id: string;
  asked_at: number;
  tz: string;
  local_date: string;
  question: string;
  answer: string;
  searches: string;
  sources: string;
};

function toTurn(r: Row): Turn {
  return {
    id: r.id,
    sessionId: r.session_id,
    askedAt: r.asked_at,
    tz: r.tz,
    localDate: r.local_date,
    question: r.question,
    answer: r.answer,
    searches: JSON.parse(r.searches) as SearchRecord[],
    sources: JSON.parse(r.sources) as Source[],
  };
}

const COLUMNS = 'id, session_id, asked_at, tz, local_date, question, answer, searches, sources';

export class MemoryStore {
  private db: DatabaseSync;

  /** Pass ':memory:' for a throwaway store (tests). */
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(SCHEMA);
  }

  /** Save a finished exchange. The row and its search index are written together. */
  saveTurn(t: NewTurn): number {
    this.db.exec('BEGIN');
    try {
      const { lastInsertRowid } = this.db
        .prepare(
          `INSERT INTO turns (session_id, asked_at, tz, local_date, question, answer, searches, sources, metrics)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          t.sessionId,
          t.askedAt,
          t.tz,
          t.localDate,
          t.question,
          t.answer,
          JSON.stringify(t.searches),
          JSON.stringify(t.sources),
          t.metrics ? JSON.stringify(t.metrics) : null,
        );
      const id = Number(lastInsertRowid);
      this.db.prepare('INSERT INTO turns_fts (rowid, question, answer) VALUES (?, ?, ?)').run(id, t.question, t.answer);
      this.db.exec('COMMIT');
      return id;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** Every exchange on the user's calendar days `from`..`to` (inclusive), oldest first. */
  turnsOnDays(from: string, to: string, limit = 40): Turn[] {
    const rows = this.db
      .prepare(`SELECT ${COLUMNS} FROM turns WHERE local_date BETWEEN ? AND ? ORDER BY asked_at LIMIT ?`)
      .all(from, to, limit) as Row[];
    return rows.map(toTurn);
  }

  /**
   * Exchanges that mention any of `terms`, best match first.
   * A match in the question counts three times a match in the answer.
   */
  searchTopic(terms: string[], limit = 10): Turn[] {
    if (terms.length === 0) return [];
    // Quote each term so user text can never be read as FTS query syntax.
    const query = terms.map((t) => `"${t.replaceAll('"', '')}"`).join(' OR ');
    const rows = this.db
      .prepare(
        `SELECT t.* FROM turns_fts JOIN turns t ON t.id = turns_fts.rowid
         WHERE turns_fts MATCH ? ORDER BY bm25(turns_fts, 3.0, 1.0) LIMIT ?`,
      )
      .all(query, limit) as Row[];
    return rows.map(toTurn);
  }

  /** The last `limit` exchanges of one chat session, oldest first. */
  sessionTurns(sessionId: string, limit = 50): Turn[] {
    const rows = this.db
      .prepare(`SELECT ${COLUMNS} FROM turns WHERE session_id = ? ORDER BY asked_at DESC LIMIT ?`)
      .all(sessionId, limit) as Row[];
    return rows.map(toTurn).reverse();
  }

  /** The most recent exchanges outside one session, newest first. */
  recentTurns(excludeSessionId: string, limit = 10): Turn[] {
    const rows = this.db
      .prepare(`SELECT ${COLUMNS} FROM turns WHERE session_id != ? ORDER BY asked_at DESC LIMIT ?`)
      .all(excludeSessionId, limit) as Row[];
    return rows.map(toTurn);
  }

  /** The closest days that do have conversations, either side of an empty range. */
  nearestDays(from: string, to: string): { before: string | null; after: string | null } {
    const before = this.db.prepare('SELECT MAX(local_date) AS d FROM turns WHERE local_date < ?').get(from) as { d: string | null };
    const after = this.db.prepare('SELECT MIN(local_date) AS d FROM turns WHERE local_date > ?').get(to) as { d: string | null };
    return { before: before.d, after: after.d };
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM turns').get() as { n: number }).n;
  }

  close(): void {
    this.db.close();
  }
}
