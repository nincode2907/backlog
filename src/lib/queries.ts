import { cached } from './cache.ts';
import { config } from './config.ts';
import { getDb, getState } from './db.ts';
import { todayVN } from './format.ts';
import { GROUP_LABEL, type StatusGroup } from './task-doc.ts';

export { GROUP_LABEL, type StatusGroup };

export interface StatusCount {
  name: string;
  color: string;
  count: number;
  group: StatusGroup;
}

export interface ProjectStats {
  id: number;
  projectKey: string;
  name: string;
  open: number;
  closed: number;
  doing: number;
  review: number;
  overdue: number;
  unassigned: number;
  updated7d: number;
  stale: number;
  statuses: StatusCount[];
}

export interface MrBrief {
  ref: string;
  url: string;
  state: string;
  draft: boolean;
  stage: string | null;
}

export interface IssueRow {
  id: number;
  issueKey: string;
  summary: string;
  statusName: string;
  statusColor: string;
  group: StatusGroup;
  issueType: string | null;
  priority: string | null;
  assigneeName: string | null;
  dueDate: string | null;
  updatedAt: string;
  isClosed: boolean;
  mrs: MrBrief[];
}

export const FALLBACK_COLOR = '#8a94a6';
export const CLOSED_FILTER = '__closed';
const DAY_MS = 86_400_000;

const ids = (list: number[]) => list.join(',');
/** Biểu thức SQL trả nhóm trạng thái. ID đã được ép về số nguyên trong config nên nối chuỗi an toàn. */
const groupSql = (column = 'i.status_id') => {
  const b = config.backlog;
  return `CASE WHEN ${column} IN (${ids(b.closedStatusIds)}) THEN 'closed'
               WHEN ${column} IN (${ids(b.reviewStatusIds)}) THEN 'review'
               WHEN ${column} IN (${ids(b.doingStatusIds)}) THEN 'doing'
               WHEN ${column} IN (${ids(b.todoStatusIds)}) THEN 'todo' ELSE 'other' END`;
};
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();
const staleBefore = () => daysAgo(config.rules.staleDays);

// Thời điểm task vào trạng thái hiện tại. Task đã có comment thì tính từ lịch sử, chưa có thì lấy updated_at.
const STATUS_SINCE_SQL = `CASE WHEN EXISTS (SELECT 1 FROM comment_sync cs WHERE cs.issue_id = i.id)
  THEN COALESCE((SELECT MAX(sc.at) FROM status_changes sc WHERE sc.issue_id = i.id AND sc.to_name = i.status_name), i.created_at)
  ELSE i.updated_at END`;

const ENV_ORDER = ['production', 'prod', 'uat', 'staging', 'master', 'main', 'ci', 'develop', 'dev'];
/** Nhánh môi trường cao nhất mà MR đã vào (production > uat/master > develop). */
export function topStage(envBranches: string): string | null {
  let list: string[] = [];
  try {
    list = JSON.parse(envBranches) as string[];
  } catch {
    return null;
  }
  return ENV_ORDER.find((name) => list.includes(name)) ?? null;
}

/** Thống kê theo dự án (có cache theo lượt đồng bộ). */
export const listProjectStats = (): ProjectStats[] => cached('projectStats', 'sync', computeProjectStats);

function computeProjectStats(): ProjectStats[] {
  const db = getDb();
  const today = todayVN();
  const weekAgo = daysAgo(7);
  const stale = staleBefore();
  const group = groupSql();

  const projects = db
    .prepare(
      `SELECT p.id, p.project_key AS projectKey, p.name,
              COALESCE(SUM(CASE WHEN i.is_closed = 0 THEN 1 END), 0) AS open,
              COALESCE(SUM(CASE WHEN i.is_closed = 1 THEN 1 END), 0) AS closed,
              COALESCE(SUM(CASE WHEN ${group} = 'doing' AND i.updated_at >= @stale THEN 1 END), 0) AS doing,
              COALESCE(SUM(CASE WHEN ${group} = 'review' AND i.updated_at >= @stale THEN 1 END), 0) AS review,
              COALESCE(SUM(CASE WHEN i.is_closed = 0 AND i.updated_at >= @stale AND i.due_date IS NOT NULL AND i.due_date < @today THEN 1 END), 0) AS overdue,
              COALESCE(SUM(CASE WHEN i.is_closed = 0 AND i.assignee_id IS NULL THEN 1 END), 0) AS unassigned,
              COALESCE(SUM(CASE WHEN i.updated_at >= @week THEN 1 END), 0) AS updated7d,
              COALESCE(SUM(CASE WHEN i.is_closed = 0 AND i.updated_at < @stale THEN 1 END), 0) AS stale
       FROM projects p LEFT JOIN issues i ON i.project_id = p.id
       WHERE p.archived = 0
       GROUP BY p.id
       ORDER BY open DESC, p.project_key`,
    )
    .all({ today, week: weekAgo, stale }) as unknown as Omit<ProjectStats, 'statuses'>[];

  const breakdown = db
    .prepare(
      `SELECT i.project_id AS projectId, i.status_name AS name, COALESCE(MAX(s.color), ?) AS color, COUNT(*) AS count,
              ${groupSql('MAX(i.status_id)')} AS "group"
       FROM issues i LEFT JOIN statuses s ON s.project_id = i.project_id AND s.id = i.status_id
       WHERE i.is_closed = 0
       GROUP BY i.project_id, i.status_id
       ORDER BY MIN(COALESCE(s.display_order, 0))`,
    )
    .all(FALLBACK_COLOR) as unknown as Array<StatusCount & { projectId: number }>;

  return projects.map((project) => ({
    ...project,
    statuses: breakdown.filter((row) => row.projectId === project.id).map(({ name, color, count, group }) => ({ name, color, count, group })),
  }));
}

export function getProjectStats(projectKey: string): ProjectStats | undefined {
  return listProjectStats().find((project) => project.projectKey === projectKey);
}

/** MR liên kết với các task, bỏ MR đã đóng không merge (thường là MR bị thay thế). */
function mrsForIssues(issueIds: number[]): Map<number, MrBrief[]> {
  const out = new Map<number, MrBrief[]>();
  if (issueIds.length === 0) return out;
  const rows = getDb()
    .prepare(
      `SELECT l.issue_id AS issueId, p.path, m.iid, m.web_url AS url, m.state, m.draft, m.env_branches AS env
       FROM issue_mr_links l
       JOIN gl_merge_requests m ON m.id = l.mr_id
       JOIN gl_projects p ON p.id = m.project_id
       WHERE m.state <> 'closed' AND l.issue_id IN (${issueIds.map(Number).join(',')})
       ORDER BY m.created_at`,
    )
    .all() as Array<{ issueId: number; path: string; iid: number; url: string; state: string; draft: number; env: string }>;
  for (const row of rows) {
    const list = out.get(row.issueId) ?? [];
    list.push({
      ref: `${row.path.split('/').pop()}!${row.iid}`,
      url: row.url,
      state: row.state,
      draft: row.draft === 1,
      stage: row.state === 'merged' ? topStage(row.env) : null,
    });
    out.set(row.issueId, list);
  }
  return out;
}

export interface IssueQuery {
  status?: string;
  q?: string;
  page?: number;
  includeStale?: boolean;
}

export const PAGE_SIZE = 100;

export function listIssues(projectId: number, query: IssueQuery = {}): { rows: IssueRow[]; total: number } {
  const { status, q, includeStale } = query;
  const page = Math.max(1, query.page ?? 1);
  const closedOnly = status === CLOSED_FILTER;
  const where = ['i.project_id = @project', 'i.is_closed = @closed'];
  const params: Record<string, string | number> = { project: projectId, closed: closedOnly ? 1 : 0 };
  if (status && !closedOnly) {
    where.push('i.status_name = @status');
    params.status = status;
  }
  if (!closedOnly && !includeStale) {
    where.push('i.updated_at >= @stale');
    params.stale = staleBefore();
  }
  if (q?.trim()) {
    where.push("(i.issue_key LIKE @q ESCAPE '\\' OR i.summary LIKE @q ESCAPE '\\')");
    params.q = `%${q.trim().replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
  }
  const db = getDb();
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM issues i WHERE ${where.join(' AND ')}`).get(params) as { n: number }).n;
  const rows = db
    .prepare(
      `SELECT i.id, i.issue_key AS issueKey, i.summary, i.status_name AS statusName, ${groupSql()} AS "group",
              COALESCE(s.color, @color) AS statusColor, i.issue_type AS issueType, i.priority,
              i.assignee_name AS assigneeName, i.due_date AS dueDate, i.updated_at AS updatedAt, i.is_closed AS isClosed
       FROM issues i LEFT JOIN statuses s ON s.project_id = i.project_id AND s.id = i.status_id
       WHERE ${where.join(' AND ')}
       ORDER BY i.updated_at DESC
       LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
    )
    .all({ ...params, color: FALLBACK_COLOR }) as unknown as Array<Omit<IssueRow, 'isClosed' | 'mrs'> & { isClosed: number }>;
  const mrs = mrsForIssues(rows.map((row) => row.id));
  return { rows: rows.map((row) => ({ ...row, isClosed: row.isClosed === 1, mrs: mrs.get(row.id) ?? [] })), total };
}

// ---------- Cần chú ý ----------

export type AttentionType =
  | 'merged_open'
  | 'done_open_mr'
  | 'doing_no_mr'
  | 'review_wait'
  | 'bounced'
  | 'mr_idle'
  | 'mr_unreviewed'
  | 'pipeline_red';

export const ATTENTION_META: Record<AttentionType, { label: string; hint: string; tone: 'danger' | 'warn' | 'info' }> = {
  merged_open: { label: 'Code đã merge, task chưa cập nhật', hint: 'Task còn 未対応/処理中 nhưng code đã merge', tone: 'danger' },
  done_open_mr: { label: 'Task 完了 còn MR mở', hint: 'Task đã đóng nhưng vẫn có MR đang mở', tone: 'warn' },
  doing_no_mr: { label: 'Đang làm chưa có MR', hint: `処理中 quá ${config.rules.doingNoMrDays} ngày, chưa có branch/MR`, tone: 'warn' },
  review_wait: { label: 'Chờ nghiệm thu lâu', hint: `処理済み quá ${config.rules.reviewWaitDays} ngày`, tone: 'info' },
  bounced: { label: 'Bị trả lại', hint: '処理済み → 処理中 trong 30 ngày', tone: 'warn' },
  mr_idle: { label: 'MR đứng yên', hint: `MR mở không cập nhật quá ${config.rules.mrIdleDays} ngày`, tone: 'warn' },
  mr_unreviewed: { label: 'MR chưa được bot review', hint: `MR sẵn sàng quá ${config.rules.botReviewHours} giờ chưa có kết quả ai-review`, tone: 'info' },
  pipeline_red: { label: 'Pipeline đỏ', hint: `Pipeline lỗi quá ${config.rules.pipelineRedHours} giờ chưa chạy lại`, tone: 'danger' },
};

export interface AttentionItem {
  type: AttentionType;
  issueKey: string | null;
  title: string;
  person: string | null;
  projectKey: string | null;
  since: string;
  detail: string;
  mrs: MrBrief[];
}

interface IssueBase {
  id: number;
  issueKey: string;
  summary: string;
  assignee: string | null;
  projectKey: string;
  statusName: string;
  group: StatusGroup;
  since: string;
  updatedAt: string;
}

// Loại bất thường gắn với task (người = người được giao trên Backlog); các loại còn lại gắn với MR.
export const TASK_ATTENTION: AttentionType[] = ['merged_open', 'done_open_mr', 'doing_no_mr', 'review_wait', 'bounced'];

const REVIEW_LABELS = ['ai-review::clean', 'ai-review::suggestions', 'ai-review::needs-changes', 'ai-review::blocker'];

/** Danh sách cần chú ý (có cache theo lượt đồng bộ). Kết quả dùng chung: không sửa trực tiếp mảng trả về. */
export const listAttention = (includeStale = false): AttentionItem[] =>
  cached(`attention:${includeStale}`, 'sync', () => computeAttention(includeStale));

function computeAttention(includeStale: boolean): AttentionItem[] {
  const db = getDb();
  const stale = staleBefore();
  const items: AttentionItem[] = [];

  // Task kèm thời điểm vào trạng thái hiện tại; task tồn đọng cũ bị lọc trừ khi bật includeStale.
  const issues = db
    .prepare(
      `SELECT i.id, i.issue_key AS issueKey, i.summary, i.assignee_name AS assignee, p.project_key AS projectKey,
              i.status_name AS statusName, ${groupSql()} AS "group", ${STATUS_SINCE_SQL} AS since, i.updated_at AS updatedAt
       FROM issues i JOIN projects p ON p.id = i.project_id
       WHERE p.archived = 0 AND (i.is_closed = 1 OR i.updated_at >= ? OR ?)`,
    )
    .all(stale, includeStale ? 1 : 0) as unknown as IssueBase[];
  const linked = db.prepare('SELECT DISTINCT issue_id AS id FROM issue_mr_links').all() as Array<{ id: number }>;
  const linkedIds = new Set(linked.map((row) => row.id));
  const mrs = mrsForIssues(issues.filter((issue) => linkedIds.has(issue.id)).map((issue) => issue.id));

  const push = (type: AttentionType, issue: IssueBase, since: string, detail: string) =>
    items.push({
      type,
      issueKey: issue.issueKey,
      title: issue.summary,
      person: issue.assignee,
      projectKey: issue.projectKey,
      since,
      detail,
      mrs: mrs.get(issue.id) ?? [],
    });

  const doingCut = daysAgo(config.rules.doingNoMrDays);
  const reviewCut = daysAgo(config.rules.reviewWaitDays);
  for (const issue of issues) {
    const list = mrs.get(issue.id) ?? [];
    const merged = list.filter((mr) => mr.state === 'merged');
    const opened = list.filter((mr) => mr.state === 'opened');
    if (!includeStale && issue.group !== 'closed' && issue.updatedAt < stale) continue;

    if (merged.length > 0 && (issue.group === 'todo' || (issue.group === 'doing' && opened.length === 0))) {
      const top = merged.find((mr) => mr.stage === 'production' || mr.stage === 'prod') ?? merged.find((mr) => mr.stage) ?? merged[0];
      push('merged_open', issue, issue.since, `${issue.statusName} · ${top.ref} ${top.stage ? `đã vào ${top.stage}` : 'đã merge'}`);
    }
    if (issue.group === 'closed' && opened.length > 0) {
      push('done_open_mr', issue, issue.since, `${opened.length} MR mở: ${opened.map((mr) => mr.ref).join(', ')}`);
    }
    if (issue.group === 'doing' && issue.since < doingCut && list.length === 0) {
      push('doing_no_mr', issue, issue.since, '処理中, chưa thấy branch/MR nào mang mã task');
    }
    if (issue.group === 'review' && issue.since < reviewCut) {
      push('review_wait', issue, issue.since, '処理済み, chờ xác nhận để 完了');
    }
  }

  // Bị trả lại: chuyển từ trạng thái chờ nghiệm thu về đang làm trong 30 ngày.
  const reviewNames = (
    db.prepare(`SELECT DISTINCT name FROM statuses WHERE id IN (${ids(config.backlog.reviewStatusIds)})`).all() as Array<{ name: string }>
  ).map((row) => row.name);
  const doingNames = (
    db.prepare(`SELECT DISTINCT name FROM statuses WHERE id IN (${ids(config.backlog.doingStatusIds)})`).all() as Array<{ name: string }>
  ).map((row) => row.name);
  if (reviewNames.length && doingNames.length) {
    const bounced = db
      .prepare(
        `SELECT sc.issue_id AS id, COUNT(*) AS times, MAX(sc.at) AS at
         FROM status_changes sc
         WHERE sc.at >= ? AND sc.from_name IN (${reviewNames.map(() => '?').join(',')}) AND sc.to_name IN (${doingNames.map(() => '?').join(',')})
         GROUP BY sc.issue_id`,
      )
      .all(daysAgo(30), ...reviewNames, ...doingNames) as Array<{ id: number; times: number; at: string }>;
    const byId = new Map(issues.map((issue) => [issue.id, issue]));
    for (const row of bounced) {
      const issue = byId.get(row.id);
      if (issue && issue.group !== 'closed') push('bounced', issue, row.at, `Bị chuyển lại 処理中 ${row.times} lần trong 30 ngày`);
    }
  }

  // MR mở: đứng yên, chưa được bot review, pipeline đỏ.
  const openMrs = db
    .prepare(
      `SELECT m.id, m.iid, m.title, m.draft, m.labels, m.web_url AS url, m.created_at AS createdAt, m.updated_at AS updatedAt,
              m.source_branch AS branch, m.author_name AS author, m.env_branches AS env, p.path, p.id AS projectId,
              (SELECT 1 FROM gl_merge_requests x WHERE x.project_id = m.project_id AND x.labels LIKE '%ai-review::%' LIMIT 1) AS usesBot
       FROM gl_merge_requests m JOIN gl_projects p ON p.id = m.project_id
       WHERE m.state = 'opened'`,
    )
    .all() as Array<{
    id: number;
    iid: number;
    title: string;
    draft: number;
    labels: string;
    url: string;
    createdAt: string;
    updatedAt: string;
    branch: string;
    author: string | null;
    env: string;
    path: string;
    projectId: number;
    usesBot: number | null;
  }>;
  const issueOfMr = new Map(
    (
      db
        .prepare(
          `SELECT l.mr_id AS mrId, i.issue_key AS issueKey, p.project_key AS projectKey FROM issue_mr_links l
           JOIN issues i ON i.id = l.issue_id JOIN projects p ON p.id = i.project_id`,
        )
        .all() as Array<{ mrId: number; issueKey: string; projectKey: string }>
    ).map((row) => [row.mrId, row]),
  );
  const latestPipeline = db.prepare(
    `SELECT status, updated_at AS updatedAt, web_url AS url FROM gl_pipelines
     WHERE project_id = ? AND (ref = ? OR ref = ?) ORDER BY id DESC LIMIT 1`,
  );
  const idleCut = daysAgo(config.rules.mrIdleDays);
  const botCut = new Date(Date.now() - config.rules.botReviewHours * 3_600_000).toISOString();
  const redCut = new Date(Date.now() - config.rules.pipelineRedHours * 3_600_000).toISOString();
  for (const mr of openMrs) {
    const issue = issueOfMr.get(mr.id);
    const brief: MrBrief = { ref: `${mr.path.split('/').pop()}!${mr.iid}`, url: mr.url, state: 'opened', draft: mr.draft === 1, stage: null };
    const base = { issueKey: issue?.issueKey ?? null, title: mr.title, person: mr.author, projectKey: issue?.projectKey ?? null, mrs: [brief] };
    const labels = JSON.parse(mr.labels) as string[];
    if (mr.updatedAt < idleCut) items.push({ ...base, type: 'mr_idle', since: mr.updatedAt, detail: `${mr.draft ? 'Draft · ' : ''}${labels.join(', ') || 'chưa có nhãn'}` });
    if (mr.usesBot && !mr.draft && mr.createdAt < botCut && !labels.some((label) => REVIEW_LABELS.includes(label))) {
      items.push({ ...base, type: 'mr_unreviewed', since: mr.createdAt, detail: labels.join(', ') || 'chưa có nhãn ai-review' });
    }
    const pipeline = latestPipeline.get(mr.projectId, `refs/merge-requests/${mr.iid}/head`, mr.branch) as
      | { status: string; updatedAt: string; url: string }
      | undefined;
    if (pipeline?.status === 'failed' && pipeline.updatedAt < redCut) {
      items.push({ ...base, type: 'pipeline_red', since: pipeline.updatedAt, detail: `Pipeline của ${brief.ref} lỗi` });
    }
  }

  // Pipeline đỏ trên nhánh môi trường.
  const envRed = db
    .prepare(
      `SELECT p.path, g.ref, g.status, g.updated_at AS updatedAt, g.web_url AS url FROM gl_pipelines g
       JOIN gl_projects p ON p.id = g.project_id
       WHERE g.ref IN ('develop', 'uat', 'staging', 'master', 'main', 'production', 'prod')
         AND g.id = (SELECT MAX(x.id) FROM gl_pipelines x WHERE x.project_id = g.project_id AND x.ref = g.ref)`,
    )
    .all() as Array<{ path: string; ref: string; status: string; updatedAt: string; url: string }>;
  for (const row of envRed) {
    if (row.status !== 'failed' || row.updatedAt >= redCut) continue;
    const name = row.path.split('/').pop() ?? row.path;
    items.push({
      type: 'pipeline_red',
      issueKey: null,
      title: `${name}: nhánh ${row.ref}`,
      person: null,
      projectKey: null,
      since: row.updatedAt,
      detail: 'Pipeline gần nhất của nhánh môi trường bị lỗi',
      mrs: [{ ref: `${name}@${row.ref}`, url: row.url, state: 'pipeline', draft: false, stage: null }],
    });
  }

  return items.sort((a, b) => a.since.localeCompare(b.since));
}

export interface PersonRow {
  name: string;
  doing: number;
  review: number;
  todo: number;
  openMrs: number;
  attention: number;
}

const peopleCache = new WeakMap<AttentionItem[], PersonRow[]>();

/** Khối lượng theo người được giao trên Backlog. MR tính qua task được giao (tên GitLab và Backlog khác nhau). */
export function listPeople(attention: AttentionItem[]): PersonRow[] {
  // Danh sách cần chú ý lấy từ cache nên cùng một mảng cho tới lượt đồng bộ sau: tính một lần cho mỗi mảng.
  const hit = peopleCache.get(attention);
  if (hit) return hit;
  const rows = computePeople(attention);
  peopleCache.set(attention, rows);
  return rows;
}

function computePeople(attention: AttentionItem[]): PersonRow[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT i.assignee_name AS name,
              SUM(${groupSql()} = 'doing') AS doing,
              SUM(${groupSql()} = 'review') AS review,
              SUM(${groupSql()} = 'todo') AS todo,
              (SELECT COUNT(DISTINCT m.id) FROM issue_mr_links l JOIN gl_merge_requests m ON m.id = l.mr_id
                 JOIN issues j ON j.id = l.issue_id
               WHERE m.state = 'opened' AND j.assignee_name = i.assignee_name) AS openMrs
       FROM issues i JOIN projects p ON p.id = i.project_id
       WHERE p.archived = 0 AND i.is_closed = 0 AND i.updated_at >= ? AND i.assignee_name IS NOT NULL
       GROUP BY i.assignee_name`,
    )
    .all(staleBefore()) as unknown as Array<Omit<PersonRow, 'attention'>>;
  const count = new Map<string, number>();
  for (const item of attention) if (TASK_ATTENTION.includes(item.type) && item.person) count.set(item.person, (count.get(item.person) ?? 0) + 1);
  return rows
    .map((row) => ({ ...row, attention: count.get(row.name) ?? 0 }))
    .sort((a, b) => b.doing + b.review - (a.doing + a.review) || b.attention - a.attention);
}

export function countOpenMrs(): number {
  return (getDb().prepare("SELECT COUNT(*) AS n FROM gl_merge_requests WHERE state = 'opened'").get() as { n: number }).n;
}

export function getSyncInfo() {
  const source = (name: string) => ({
    lastOkAt: getState(`${name}_last_ok_at`),
    lastError: getState(`${name}_last_error`) || null,
  });
  return { backlog: source('backlog'), comments: source('comments'), gitlab: source('gitlab'), gitlabVersion: getState('gitlab_version') };
}
