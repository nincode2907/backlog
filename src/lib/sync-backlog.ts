import type { DatabaseSync } from 'node:sqlite';
import { config } from './config.ts';
import { getDb, getState, inTransaction, setState } from './db.ts';
import { listIssuePages, listProjects, listStatuses, type BacklogProject } from './backlog.ts';
import type { ChangeItem } from './changes.ts';

const DAY_MS = 86_400_000;
const toDate = (date: Date) => date.toISOString().slice(0, 10);

export interface SyncSummary {
  projects: number;
  issues: number;
  /** Mã task mới hoặc có updated_at khác lần trước. */
  changedKeys: string[];
  /** Chi tiết thay đổi (task mới, đổi trạng thái, giao việc, sửa nội dung). */
  changes: ChangeItem[];
  failedProjects: string[];
}

type Log = (message: string) => void;

async function syncProject(db: DatabaseSync, project: BacklogProject, log: Log, changed: string[], changes: ChangeItem[]): Promise<number> {
  const stateKey = `issues_synced_at:${project.id}`;
  const previous = getState(stateKey);
  // Lùi 1 ngày vì updatedSince chỉ có độ chính xác theo ngày và múi giờ khác nhau.
  const since = previous ? toDate(new Date(new Date(previous).getTime() - DAY_MS)) : config.backlog.initialSince || undefined;
  const startedAt = new Date();

  const upsertStatus = db.prepare(
    `INSERT INTO statuses (id, project_id, name, color, display_order) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(project_id, id) DO UPDATE SET name = excluded.name, color = excluded.color, display_order = excluded.display_order`,
  );
  const statuses = await listStatuses(project.id);
  inTransaction(db, () => {
    for (const status of statuses) upsertStatus.run(status.id, project.id, status.name, status.color ?? null, status.displayOrder);
  });

  const upsertIssue = db.prepare(
    `INSERT INTO issues (id, issue_key, project_id, summary, description, status_id, status_name, issue_type, priority,
                         assignee_id, assignee_name, due_date, created_at, updated_at, synced_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET issue_key = excluded.issue_key, summary = excluded.summary, description = excluded.description,
       status_id = excluded.status_id, status_name = excluded.status_name, issue_type = excluded.issue_type,
       priority = excluded.priority, assignee_id = excluded.assignee_id, assignee_name = excluded.assignee_name,
       due_date = excluded.due_date, updated_at = excluded.updated_at, synced_at = excluded.synced_at,
       created_by = excluded.created_by`,
  );

  const previousRow = db.prepare('SELECT updated_at AS updatedAt, status_name AS status, assignee_name AS assignee FROM issues WHERE id = ?');
  let count = 0;
  const syncedAt = startedAt.toISOString();
  for await (const page of listIssuePages(project.id, since)) {
    inTransaction(db, () => {
      for (const issue of page) {
        const before = previousRow.get(issue.id) as { updatedAt: string; status: string; assignee: string | null } | undefined;
        if (before?.updatedAt !== issue.updated) {
          changed.push(issue.issueKey);
          // Lần sync đầu của project (chưa có mốc) không báo thay đổi.
          if (previous) {
            const base = { key: issue.issueKey, title: issue.summary, who: issue.updatedUser?.name ?? null };
            if (!before) changes.push({ ...base, kind: 'new_task', who: issue.createdUser?.name ?? null });
            else {
              if (before.status !== issue.status.name) changes.push({ ...base, kind: 'status', from: before.status, to: issue.status.name });
              if ((before.assignee ?? null) !== (issue.assignee?.name ?? null)) changes.push({ ...base, kind: 'assign', from: before.assignee, to: issue.assignee?.name ?? null });
              if (before.status === issue.status.name && (before.assignee ?? null) === (issue.assignee?.name ?? null)) changes.push({ ...base, kind: 'task_updated' });
            }
          }
        }
        upsertIssue.run(
          issue.id,
          issue.issueKey,
          project.id,
          issue.summary,
          issue.description ?? '',
          issue.status.id,
          issue.status.name,
          issue.issueType?.name ?? null,
          issue.priority?.name ?? null,
          issue.assignee?.id ?? null,
          issue.assignee?.name ?? null,
          issue.dueDate ? issue.dueDate.slice(0, 10) : null,
          issue.created,
          issue.updated,
          syncedAt,
          issue.createdUser?.name ?? null,
        );
      }
    });
    count += page.length;
  }

  // Chỉ ghi mốc sync khi cả project đã xong, để lần sau không bỏ sót task.
  setState(stateKey, syncedAt);
  log(`${project.projectKey}: ${count} task${since ? ` (từ ${since})` : ''}`);
  return count;
}

export async function syncBacklog(log: Log = console.log): Promise<SyncSummary> {
  const db = getDb();
  const projects = await listProjects();
  const syncedAt = new Date().toISOString();

  const upsertProject = db.prepare(
    `INSERT INTO projects (id, project_key, name, archived, synced_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET project_key = excluded.project_key, name = excluded.name,
       archived = excluded.archived, synced_at = excluded.synced_at`,
  );
  inTransaction(db, () => {
    for (const project of projects) upsertProject.run(project.id, project.projectKey, project.name, project.archived ? 1 : 0, syncedAt);
  });

  const summary: SyncSummary = { projects: 0, issues: 0, changedKeys: [], changes: [], failedProjects: [] };
  for (const project of projects.filter((item) => !item.archived)) {
    try {
      summary.issues += await syncProject(db, project, log, summary.changedKeys, summary.changes);
      summary.projects += 1;
    } catch (error) {
      summary.failedProjects.push(project.projectKey);
      log(`${project.projectKey}: lỗi ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // Tính lại is_closed theo cấu hình hiện tại (ID đã được ép về số nguyên trong config).
  db.exec(`UPDATE issues SET is_closed = CASE WHEN status_id IN (${config.backlog.closedStatusIds.join(',')}) THEN 1 ELSE 0 END`);
  return summary;
}
