import { config } from './config.ts';
import { getDb, inTransaction } from './db.ts';

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Tìm mã task trong tên nhánh/tiêu đề. Chỉ nhận đúng các project key của Backlog, có ranh giới hai đầu,
 * không phân biệt hoa thường (team có nhánh `Dung/ul-4583-...`). Không đọc mô tả MR vì thường nhắc task liên quan.
 */
export function issueKeyPattern(projectKeys: string[]): RegExp | null {
  if (projectKeys.length === 0) return null;
  const keys = [...projectKeys].sort((a, b) => b.length - a.length).map(escapeRegex).join('|');
  return new RegExp(`(?<![A-Za-z0-9])(${keys})[-_](\\d+)(?![0-9])`, 'gi');
}

export function findIssueKeys(text: string, pattern: RegExp): string[] {
  const keys = new Set<string>();
  for (const match of text.matchAll(pattern)) keys.add(`${match[1].toUpperCase()}-${Number(match[2])}`);
  return [...keys];
}

/** Tính lại toàn bộ bảng issue_mr_links từ dữ liệu đã sync. Trả số liên kết. */
export function rebuildLinks(): number {
  const db = getDb();
  const projectKeys = (db.prepare('SELECT project_key AS key FROM projects').all() as Array<{ key: string }>).map((row) => row.key);
  const pattern = issueKeyPattern(projectKeys);
  if (!pattern) return 0;

  const issueIds = new Map(
    (db.prepare('SELECT id, issue_key AS key FROM issues').all() as Array<{ id: number; key: string }>).map((row) => [row.key, row.id]),
  );
  const links = new Map<string, { issueId: number; mrId: number; source: string }>();
  const add = (issueId: number | undefined, mrId: number, source: string) => {
    if (issueId === undefined) return;
    const key = `${issueId}:${mrId}`;
    if (!links.has(key)) links.set(key, { issueId, mrId, source });
  };

  // 1. Mã task trong tên nhánh (ưu tiên) và tiêu đề MR.
  const mrs = db.prepare('SELECT id, source_branch AS branch, title FROM gl_merge_requests').all() as Array<{
    id: number;
    branch: string;
    title: string;
  }>;
  for (const mr of mrs) {
    for (const key of findIssueKeys(mr.branch, pattern)) add(issueIds.get(key), mr.id, 'branch');
    for (const key of findIssueKeys(mr.title, pattern)) add(issueIds.get(key), mr.id, 'title');
  }

  // 2. Link MR dán trong mô tả hoặc comment Backlog.
  const host = escapeRegex(new URL(config.gitlab.baseUrl).host);
  const urlPattern = new RegExp(`https?://${host}/([\\w./-]+?)/-/merge_requests/(\\d+)`, 'g');
  const mrByRef = new Map(
    (
      db
        .prepare('SELECT m.id, p.path, m.iid FROM gl_merge_requests m JOIN gl_projects p ON p.id = m.project_id')
        .all() as Array<{ id: number; path: string; iid: number }>
    ).map((row) => [`${row.path.toLowerCase()}!${row.iid}`, row.id]),
  );
  const texts = db
    .prepare(
      `SELECT id AS issueId, description AS text FROM issues WHERE description LIKE '%merge_requests/%'
       UNION ALL
       SELECT issue_id AS issueId, content AS text FROM comments WHERE content LIKE '%merge_requests/%'`,
    )
    .all() as Array<{ issueId: number; text: string }>;
  for (const { issueId, text } of texts) {
    for (const match of text.matchAll(urlPattern)) {
      const mrId = mrByRef.get(`${match[1].toLowerCase()}!${match[2]}`);
      if (mrId !== undefined) add(issueId, mrId, 'backlog');
    }
  }

  const insert = db.prepare('INSERT INTO issue_mr_links (issue_id, mr_id, source) VALUES (?, ?, ?)');
  inTransaction(db, () => {
    db.exec('DELETE FROM issue_mr_links');
    for (const link of links.values()) insert.run(link.issueId, link.mrId, link.source);
  });
  return links.size;
}
