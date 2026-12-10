import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { config } from './config.ts';

// getBuiltinModule tránh việc bundler của Next cố resolve `node:sqlite`.
const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id          INTEGER PRIMARY KEY,
  project_key TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  archived    INTEGER NOT NULL DEFAULT 0,
  synced_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS statuses (
  id            INTEGER NOT NULL,
  project_id    INTEGER NOT NULL,
  name          TEXT NOT NULL,
  color         TEXT,
  display_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, id)
);

CREATE TABLE IF NOT EXISTS issues (
  id            INTEGER PRIMARY KEY,
  issue_key     TEXT NOT NULL UNIQUE,
  project_id    INTEGER NOT NULL,
  summary       TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  status_id     INTEGER NOT NULL,
  status_name   TEXT NOT NULL,
  issue_type    TEXT,
  priority      TEXT,
  assignee_id   INTEGER,
  assignee_name TEXT,
  due_date      TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  is_closed     INTEGER NOT NULL DEFAULT 0,
  synced_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_issues_project ON issues (project_id, is_closed);
CREATE INDEX IF NOT EXISTS idx_issues_updated ON issues (updated_at);

CREATE TABLE IF NOT EXISTS sync_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Comment Backlog. changes là JSON [{field, from, to}]; riêng mô tả chỉ ghi field, không lưu toàn văn.
CREATE TABLE IF NOT EXISTS comments (
  id          INTEGER PRIMARY KEY,
  issue_id    INTEGER NOT NULL,
  author_name TEXT,
  content     TEXT NOT NULL DEFAULT '',
  changes     TEXT NOT NULL DEFAULT '[]',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_issue ON comments (issue_id, created_at);

CREATE TABLE IF NOT EXISTS status_changes (
  comment_id INTEGER PRIMARY KEY,
  issue_id   INTEGER NOT NULL,
  at         TEXT NOT NULL,
  from_name  TEXT,
  to_name    TEXT,
  by_name    TEXT
);
CREATE INDEX IF NOT EXISTS idx_status_changes_issue ON status_changes (issue_id, at);

-- updated_at của task tại lần lấy comment gần nhất; khác với hiện tại nghĩa là cần lấy lại.
CREATE TABLE IF NOT EXISTS comment_sync (
  issue_id         INTEGER PRIMARY KEY,
  issue_updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS gl_projects (
  id               INTEGER PRIMARY KEY,
  path             TEXT NOT NULL,
  name             TEXT NOT NULL,
  web_url          TEXT NOT NULL,
  default_branch   TEXT,
  last_activity_at TEXT,
  has_ci           INTEGER NOT NULL DEFAULT 0,
  ci_checked_at    TEXT,
  synced_at        TEXT NOT NULL
);

-- env_branches/stage_rank: nhánh môi trường đang chứa merge commit (develop=1, uat/master=2, production=3).
CREATE TABLE IF NOT EXISTS gl_merge_requests (
  id               INTEGER PRIMARY KEY,
  project_id       INTEGER NOT NULL,
  iid              INTEGER NOT NULL,
  title            TEXT NOT NULL,
  state            TEXT NOT NULL,
  draft            INTEGER NOT NULL DEFAULT 0,
  source_branch    TEXT NOT NULL,
  target_branch    TEXT NOT NULL,
  author_username  TEXT,
  author_name      TEXT,
  labels           TEXT NOT NULL DEFAULT '[]',
  web_url          TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  merged_at        TEXT,
  closed_at        TEXT,
  merge_sha        TEXT,
  env_branches     TEXT NOT NULL DEFAULT '[]',
  stage_rank       INTEGER NOT NULL DEFAULT 0,
  stage_checked_at TEXT,
  synced_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mr_project ON gl_merge_requests (project_id, state);

CREATE TABLE IF NOT EXISTS gl_pipelines (
  id         INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL,
  ref        TEXT NOT NULL,
  sha        TEXT,
  status     TEXT NOT NULL,
  web_url    TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pipelines_ref ON gl_pipelines (project_id, ref, id);

-- Liên kết task–MR, tính lại toàn bộ sau mỗi vòng sync. source: branch | title | backlog (link MR trong Backlog).
CREATE TABLE IF NOT EXISTS issue_mr_links (
  issue_id INTEGER NOT NULL,
  mr_id    INTEGER NOT NULL,
  source   TEXT NOT NULL,
  PRIMARY KEY (issue_id, mr_id)
);
CREATE INDEX IF NOT EXISTS idx_links_mr ON issue_mr_links (mr_id);

-- Kết quả bot ai-review của MR. items là JSON [{n, severity, title, file, state}].
CREATE TABLE IF NOT EXISTS gl_mr_reviews (
  mr_id         INTEGER PRIMARY KEY,
  mr_updated_at TEXT NOT NULL,
  items         TEXT NOT NULL DEFAULT '[]',
  fetched_at    TEXT NOT NULL
);

-- Bản dịch theo hash đoạn văn gốc: đoạn không đổi thì không dịch lại.
CREATE TABLE IF NOT EXISTS translations (
  hash       TEXT PRIMARY KEY,
  vi         TEXT NOT NULL,
  model      TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Bản diễn giải AI của task; input_hash khác hash hiện tại nghĩa là task đã đổi, cần làm lại.
CREATE TABLE IF NOT EXISTS ai_explain (
  issue_id   INTEGER PRIMARY KEY,
  input_hash TEXT NOT NULL,
  result     TEXT NOT NULL,
  model      TEXT NOT NULL,
  latency_ms INTEGER,
  created_at TEXT NOT NULL
);

-- Hàng đợi ưu tiên: task Nin vừa mở trên giao diện.
CREATE TABLE IF NOT EXISTS ai_requests (
  issue_id     INTEGER PRIMARY KEY,
  requested_at TEXT NOT NULL
);

-- Báo cáo AI. facts do code tính lúc tạo yêu cầu; worker viết phần nhận định (ai) rồi ghép markdown.
-- status: queued | running | done | error
CREATE TABLE IF NOT EXISTS reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  scope_type  TEXT NOT NULL,
  scope_value TEXT,
  label       TEXT NOT NULL,
  date_from   TEXT NOT NULL,
  date_to     TEXT NOT NULL,
  status      TEXT NOT NULL,
  facts       TEXT NOT NULL,
  ai          TEXT,
  markdown    TEXT,
  model       TEXT,
  error       TEXT,
  created_at  TEXT NOT NULL,
  started_at  TEXT,
  finished_at TEXT
);

-- Nhật ký worker cho trang AI và toast: sync có gì thay đổi, AI xong task nào, báo cáo, lỗi.
-- kind: sync | ai | report | error
CREATE TABLE IF NOT EXISTS activity_log (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     TEXT NOT NULL,
  kind   TEXT NOT NULL,
  title  TEXT NOT NULL,
  detail TEXT
);

-- Tệp đính kèm của task (danh sách lấy từ Backlog khi cần xem ảnh).
CREATE TABLE IF NOT EXISTS attachments (
  issue_id   INTEGER NOT NULL,
  id         INTEGER NOT NULL,
  name       TEXT NOT NULL,
  size       INTEGER,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (issue_id, id)
);

-- Lỗi AI theo task, để lùi lại thay vì gọi lại liên tục.
CREATE TABLE IF NOT EXISTS ai_failures (
  issue_id    INTEGER PRIMARY KEY,
  error       TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 1,
  retry_after TEXT NOT NULL
);
`;

const globalForDb = globalThis as typeof globalThis & { __backlogLocalDb?: DatabaseSync };

export function getDb(): DatabaseSync {
  if (globalForDb.__backlogLocalDb) return globalForDb.__backlogLocalDb;
  mkdirSync(config.dataDir, { recursive: true });
  const db = new Database(path.join(config.dataDir, 'backlog-local.sqlite'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  migrate(db);
  globalForDb.__backlogLocalDb = db;
  return db;
}

// Cột thêm sau khi DB đã có dữ liệu (CREATE TABLE IF NOT EXISTS không tự thêm cột).
function migrate(db: DatabaseSync): void {
  const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name);
  if (!columns('issues').includes('created_by')) {
    db.exec('ALTER TABLE issues ADD COLUMN created_by TEXT');
    // Lấy lại toàn bộ task một lần để điền người tạo cho task cũ.
    db.exec("DELETE FROM sync_state WHERE key LIKE 'issues_synced_at:%'");
  }
}

/** Ghi một dòng nhật ký worker (trang AI và toast đọc bảng này). */
export function logActivity(kind: 'sync' | 'ai' | 'report' | 'error', title: string, detail?: unknown): void {
  const db = getDb();
  db.prepare('INSERT INTO activity_log (at, kind, title, detail) VALUES (?, ?, ?, ?)').run(
    new Date().toISOString(),
    kind,
    title,
    detail === undefined ? null : JSON.stringify(detail),
  );
  // Giữ 2000 dòng gần nhất.
  db.prepare('DELETE FROM activity_log WHERE id <= (SELECT MAX(id) FROM activity_log) - 2000').run();
}

export function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function getState(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM sync_state WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setState(key: string, value: string): void {
  getDb()
    .prepare('INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}
