import { Pool, PoolConfig } from 'pg';
import type { ChatTurnMessage } from '../engine/agent/agentLoop';
import type { ChatThread, ChatThreadBookContext } from '../engine/chatPersistence';
import type { SessionUser } from './authCore';

let pool: Pool | null = null;
let schemaReadyPromise: Promise<boolean> | null = null;

export function resolvePostgresPoolConfig(): PoolConfig | null {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const dbHost = process.env.DB_HOST?.trim();

  if (!databaseUrl && !dbHost) {
    return null;
  }

  const sslDisabled = process.env.DB_SSL === 'disable';

  if (databaseUrl) {
    let isLocal = false;
    try {
      const parsed = new URL(databaseUrl);
      isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    } catch {
      // Ignore parse error, pass connectionString through
    }
    return {
      connectionString: databaseUrl,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      ...(isLocal || sslDisabled ? {} : { ssl: { rejectUnauthorized: false } }),
    };
  }

  const port = Number.parseInt(process.env.DB_PORT || '5432', 10);
  const database = process.env.DB_NAME?.trim() || 'postgres';
  const user = (process.env.DB_USERNAME || process.env.DB_USER || 'postgres').trim();
  const password = process.env.DB_PASSWORD ?? '';
  const isLocal = dbHost === 'localhost' || dbHost === '127.0.0.1';

  return {
    host: dbHost,
    port: Number.isFinite(port) ? port : 5432,
    database,
    user,
    password,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ...(isLocal || sslDisabled ? {} : { ssl: { rejectUnauthorized: false } }),
  };
}

export function isPostgresConfigured(): boolean {
  return resolvePostgresPoolConfig() !== null;
}

function getPool(): Pool | null {
  if (pool) return pool;
  const config = resolvePostgresPoolConfig();
  if (!config) return null;
  pool = new Pool(config);
  pool.on('error', () => {
    // Prevent unhandled pool error crash on transient Postgres idle drops
  });
  return pool;
}

export async function ensurePostgresSchema(): Promise<boolean> {
  const db = getPool();
  if (!db) return false;
  if (schemaReadyPromise) return schemaReadyPromise;

  schemaReadyPromise = (async () => {
    try {
      await db.query(`
        CREATE TABLE IF NOT EXISTS dl_users (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL,
          name TEXT NOT NULL,
          avatar_url TEXT,
          created_at BIGINT NOT NULL,
          updated_at BIGINT NOT NULL
        );
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS dl_chat_threads (
          id TEXT NOT NULL,
          user_id TEXT NOT NULL REFERENCES dl_users(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          book_id TEXT,
          book_title TEXT,
          book_grade TEXT,
          book_path TEXT,
          messages_json JSONB NOT NULL,
          created_at BIGINT NOT NULL,
          updated_at BIGINT NOT NULL,
          deleted_at BIGINT,
          PRIMARY KEY (user_id, id)
        );
      `);
      await db.query(`
        CREATE INDEX IF NOT EXISTS idx_dl_chat_threads_user_updated
        ON dl_chat_threads (user_id, updated_at DESC);
      `);
      return true;
    } catch {
      schemaReadyPromise = null;
      return false;
    }
  })();

  return schemaReadyPromise;
}

interface DbThreadRow {
  id: string;
  title: string;
  book_id: string | null;
  book_title: string | null;
  book_grade: string | null;
  book_path: string | null;
  messages_json: ChatTurnMessage[] | string;
  created_at: string | number;
  updated_at: string | number;
  deleted_at: string | number | null;
}

function mapRowToThread(row: DbThreadRow): ChatThread {
  const bookContext: ChatThreadBookContext | null =
    row.book_id && row.book_title && row.book_grade && row.book_path
      ? {
          id: row.book_id,
          title: row.book_title,
          grade: row.book_grade,
          path: row.book_path,
        }
      : null;

  let messages: ChatTurnMessage[] = [];
  if (Array.isArray(row.messages_json)) {
    messages = row.messages_json;
  } else if (typeof row.messages_json === 'string') {
    try {
      const parsed = JSON.parse(row.messages_json);
      if (Array.isArray(parsed)) messages = parsed;
    } catch {
      messages = [];
    }
  }

  return {
    id: row.id,
    title: row.title,
    bookContext,
    messages,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    deletedAt: row.deleted_at !== null ? Number(row.deleted_at) : null,
    syncedAt: Date.now(),
    dirty: false,
  };
}

export async function upsertPostgresUser(user: SessionUser): Promise<boolean> {
  const ready = await ensurePostgresSchema();
  const db = getPool();
  if (!ready || !db) return false;

  const now = Date.now();
  await db.query(
    `
      INSERT INTO dl_users (id, email, name, avatar_url, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (id) DO UPDATE SET
        email = EXCLUDED.email,
        name = EXCLUDED.name,
        avatar_url = EXCLUDED.avatar_url,
        updated_at = EXCLUDED.updated_at
    `,
    [user.sub, user.email, user.name, user.picture ?? null, now, now]
  );
  return true;
}

export async function listPostgresUserThreads(
  userId: string
): Promise<{ cloudAvailable: boolean; threads: ChatThread[] }> {
  const ready = await ensurePostgresSchema();
  const db = getPool();
  if (!ready || !db) {
    return { cloudAvailable: false, threads: [] };
  }

  const res = await db.query<DbThreadRow>(
    `
      SELECT id, title, book_id, book_title, book_grade, book_path,
             messages_json, created_at, updated_at, deleted_at
      FROM dl_chat_threads
      WHERE user_id = $1
      ORDER BY updated_at DESC
      LIMIT 100
    `,
    [userId]
  );

  return {
    cloudAvailable: true,
    threads: res.rows.map(mapRowToThread),
  };
}

export async function syncPostgresUserThreads(
  user: SessionUser,
  incoming: ChatThread[]
): Promise<{ cloudAvailable: boolean; threads: ChatThread[] }> {
  const ready = await ensurePostgresSchema();
  const db = getPool();
  if (!ready || !db) {
    return { cloudAvailable: false, threads: [] };
  }

  await upsertPostgresUser(user);

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    for (const raw of incoming.slice(0, 80)) {
      if (!raw || typeof raw.id !== 'string' || !raw.id.trim()) continue;
      const threadId = raw.id.trim().slice(0, 128);
      const title =
        typeof raw.title === 'string' && raw.title.trim()
          ? raw.title.trim().slice(0, 120)
          : 'New chat';
      const createdAt =
        typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
          ? Math.floor(raw.createdAt)
          : Date.now();
      const updatedAt =
        typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
          ? Math.floor(raw.updatedAt)
          : Date.now();
      const deletedAt =
        typeof raw.deletedAt === 'number' && Number.isFinite(raw.deletedAt)
          ? Math.floor(raw.deletedAt)
          : null;
      const messages = Array.isArray(raw.messages) ? raw.messages.slice(-200) : [];
      const book = raw.bookContext ?? null;

      await client.query(
        `
          INSERT INTO dl_chat_threads (
            id, user_id, title, book_id, book_title, book_grade, book_path,
            messages_json, created_at, updated_at, deleted_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)
          ON CONFLICT (user_id, id) DO UPDATE SET
            title = EXCLUDED.title,
            book_id = EXCLUDED.book_id,
            book_title = EXCLUDED.book_title,
            book_grade = EXCLUDED.book_grade,
            book_path = EXCLUDED.book_path,
            messages_json = EXCLUDED.messages_json,
            updated_at = EXCLUDED.updated_at,
            deleted_at = EXCLUDED.deleted_at
          WHERE EXCLUDED.updated_at >= dl_chat_threads.updated_at
        `,
        [
          threadId,
          user.sub,
          title,
          book?.id ?? null,
          book?.title ?? null,
          book?.grade ?? null,
          book?.path ?? null,
          JSON.stringify(messages),
          createdAt,
          updatedAt,
          deletedAt,
        ]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  return listPostgresUserThreads(user.sub);
}

export async function deletePostgresUserThread(
  userId: string,
  threadId: string,
  deletedAt = Date.now()
): Promise<boolean> {
  const ready = await ensurePostgresSchema();
  const db = getPool();
  if (!ready || !db) return false;

  await db.query(
    `
      UPDATE dl_chat_threads
      SET deleted_at = $3, updated_at = $3
      WHERE user_id = $1 AND id = $2
    `,
    [userId, threadId, Math.floor(deletedAt)]
  );
  return true;
}
