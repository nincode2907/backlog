import { config } from './config.ts';
import { getDb, inTransaction } from './db.ts';
import { listComments, type BacklogComment } from './backlog.ts';
import type { ChangeItem } from './changes.ts';

const DAY_MS = 86_400_000;
// Các field dài mà changeLog chứa toàn văn cũ và mới: chỉ ghi lại là đã sửa.
const LONG_FIELDS = new Set(['description']);

export interface CommentSummary {
  issues: number;
  comments: number;
  remaining: number;
  failed: number;
  /** Bình luận mới so với lần lấy trước (không tính lần lấy đầu tiên của task). */
  changes: ChangeItem[];
}

type Log = (message: string) => void;

const changesOf = (comment: BacklogComment) =>
  (comment.changeLog ?? []).map((change) =>
    LONG_FIELDS.has(change.field)
      ? { field: change.field, from: null, to: null }
      : { field: change.field, from: change.originalValue ?? null, to: change.newValue ?? null },
  );

/** Lấy comment cho các task cập nhật gần đây mà chưa có comment mới nhất. Mỗi vòng xử lý tối đa commentBatch task. */
export async function syncComments(log: Log = console.log): Promise<CommentSummary> {
  const db = getDb();
  const since = new Date(Date.now() - config.backlog.commentDays * DAY_MS).toISOString();
  const pending = db
    .prepare(
      `SELECT i.id, i.issue_key AS issueKey, i.updated_at AS updatedAt
       FROM issues i LEFT JOIN comment_sync cs ON cs.issue_id = i.id
       WHERE i.updated_at >= ? AND (cs.issue_id IS NULL OR cs.issue_updated_at <> i.updated_at)
       ORDER BY i.updated_at DESC`,
    )
    .all(since) as Array<{ id: number; issueKey: string; updatedAt: string }>;

  const summary: CommentSummary = { issues: 0, comments: 0, remaining: 0, failed: 0, changes: [] };
  const batch = pending.slice(0, config.backlog.commentBatch);
  summary.remaining = pending.length - batch.length;
  for (const issue of batch) {
    try {
      const result = await syncIssueComments(issue);
      summary.comments += result.count;
      summary.changes.push(...result.newComments);
      summary.issues++;
    } catch (error) {
      summary.failed++;
      log(`Comment ${issue.issueKey}: lỗi ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return summary;
}

const snippet = (text: string) => {
  const flat = text.replace(/!\[[^\]]*\]\[[^\]]*\]/g, '[ảnh]').replace(/\*\*|`|^#+\s*/gm, '').replace(/\s+/g, ' ').trim();
  return flat.length > 140 ? `${flat.slice(0, 140)}…` : flat;
};

/** Lấy lại toàn bộ comment của một task và ghi lịch sử trạng thái. Trả số comment và các bình luận mới. */
export async function syncIssueComments(issue: { id: number; issueKey: string; updatedAt: string }): Promise<{ count: number; newComments: ChangeItem[] }> {
  const db = getDb();
  const comments = await listComments(issue.issueKey);
  const syncedBefore = !!db.prepare('SELECT 1 FROM comment_sync WHERE issue_id = ?').get(issue.id);
  const known = new Set((db.prepare('SELECT id FROM comments WHERE issue_id = ?').all(issue.id) as Array<{ id: number }>).map((row) => row.id));
  const title = (db.prepare('SELECT summary FROM issues WHERE id = ?').get(issue.id) as { summary: string } | undefined)?.summary ?? '';
  const newComments: ChangeItem[] = syncedBefore
    ? comments
        .filter((comment) => !known.has(comment.id) && (comment.content ?? '').trim())
        .map((comment) => ({ kind: 'comment' as const, key: issue.issueKey, title, who: comment.createdUser?.name ?? null, text: snippet(comment.content ?? '') }))
    : [];
  const deleteComments = db.prepare('DELETE FROM comments WHERE issue_id = ?');
  const deleteChanges = db.prepare('DELETE FROM status_changes WHERE issue_id = ?');
  const insertComment = db.prepare(
    'INSERT OR REPLACE INTO comments (id, issue_id, author_name, content, changes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const insertChange = db.prepare(
    'INSERT OR REPLACE INTO status_changes (comment_id, issue_id, at, from_name, to_name, by_name) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const markSynced = db.prepare(
    `INSERT INTO comment_sync (issue_id, issue_updated_at) VALUES (?, ?)
     ON CONFLICT(issue_id) DO UPDATE SET issue_updated_at = excluded.issue_updated_at`,
  );

  inTransaction(db, () => {
    deleteComments.run(issue.id);
    deleteChanges.run(issue.id);
    for (const comment of comments) {
      const changes = changesOf(comment);
      insertComment.run(comment.id, issue.id, comment.createdUser?.name ?? null, comment.content ?? '', JSON.stringify(changes), comment.created, comment.updated);
      const status = changes.find((change) => change.field === 'status');
      if (status) insertChange.run(comment.id, issue.id, comment.created, status.from, status.to, comment.createdUser?.name ?? null);
    }
    markSynced.run(issue.id, issue.updatedAt);
  });
  return { count: comments.length, newComments };
}
