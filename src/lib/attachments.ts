import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { downloadAttachment, listAttachments } from './backlog.ts';
import { config } from './config.ts';
import { getDb } from './db.ts';

// Tệp đính kèm Backlog cho trang task: tìm theo tên, tải một lần bằng API key phía server rồi cache trên đĩa.

const MAX_BYTES = 25 * 1024 * 1024;
const LIST_TTL_MS = 60 * 60_000;

const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.pdf': 'application/pdf',
};

export interface AttachmentFile {
  body: Buffer;
  name: string;
  contentType: string;
  inline: boolean;
}

/** Trả nội dung tệp theo tên (tên trong ![image][tên]). null nếu task không có tệp đó. */
export async function getAttachmentFile(issueKey: string, name: string): Promise<AttachmentFile | null> {
  const db = getDb();
  const issue = db.prepare('SELECT id FROM issues WHERE issue_key = ?').get(issueKey) as { id: number } | undefined;
  if (!issue) return null;

  const find = () =>
    db.prepare('SELECT id, name, size, fetched_at AS fetchedAt FROM attachments WHERE issue_id = ? AND name = ? ORDER BY id DESC LIMIT 1').get(issue.id, name) as
      | { id: number; name: string; size: number | null; fetchedAt: string }
      | undefined;
  let row = find();
  const listedAt = (db.prepare('SELECT MAX(fetched_at) AS at FROM attachments WHERE issue_id = ?').get(issue.id) as { at: string | null }).at;
  // Chưa có hoặc danh sách cũ: hỏi lại Backlog (chỉ GET).
  if (!row && (!listedAt || Date.now() - Date.parse(listedAt) > LIST_TTL_MS)) {
    const list = await listAttachments(issueKey);
    const now = new Date().toISOString();
    const upsert = db.prepare(
      `INSERT INTO attachments (issue_id, id, name, size, fetched_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(issue_id, id) DO UPDATE SET name = excluded.name, size = excluded.size, fetched_at = excluded.fetched_at`,
    );
    for (const item of list) upsert.run(issue.id, item.id, item.name, item.size, now);
    row = find();
  }
  if (!row || (row.size ?? 0) > MAX_BYTES) return null;

  const ext = path.extname(row.name).toLowerCase();
  const dir = path.join(config.dataDir, 'attachments', String(issue.id));
  const file = path.join(dir, `${row.id}${ext.replace(/[^.a-z0-9]/g, '')}`);
  let body: Buffer;
  if (existsSync(file)) body = readFileSync(file);
  else {
    body = await downloadAttachment(issueKey, row.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, body);
  }
  const contentType = TYPES[ext] ?? 'application/octet-stream';
  return { body, name: row.name, contentType, inline: contentType.startsWith('image/') || contentType === 'application/pdf' };
}
