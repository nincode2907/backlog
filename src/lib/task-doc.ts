import { config } from './config.ts';
import { getDb } from './db.ts';
import { splitSegments, sha, type Segment } from './segments.ts';
import type { ReviewItem } from './review-parse.ts';

// Dữ liệu một task dùng chung cho trang chi tiết (web) và cho AI (worker).

export type StatusGroup = 'todo' | 'doing' | 'review' | 'closed' | 'other';

export const GROUP_LABEL: Record<StatusGroup, string> = {
  todo: 'Chưa làm',
  doing: 'Đang làm',
  review: 'Chờ nghiệm thu',
  closed: 'Hoàn tất',
  other: 'Khác',
};

export function statusGroup(statusId: number): StatusGroup {
  const b = config.backlog;
  if (b.closedStatusIds.includes(statusId)) return 'closed';
  if (b.reviewStatusIds.includes(statusId)) return 'review';
  if (b.doingStatusIds.includes(statusId)) return 'doing';
  if (b.todoStatusIds.includes(statusId)) return 'todo';
  return 'other';
}

export interface DocComment {
  id: number;
  author: string | null;
  content: string;
  changes: Array<{ field: string; from: string | null; to: string | null }>;
  createdAt: string;
}

export interface DocMr {
  id: number;
  ref: string;
  projectPath: string;
  iid: number;
  title: string;
  state: string;
  draft: boolean;
  labels: string[];
  envBranches: string[];
  sourceBranch: string;
  targetBranch: string;
  author: string | null;
  url: string;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  linkSource: string;
  pipeline: { status: string; url: string; updatedAt: string } | null;
  review: ReviewItem[] | null;
}

export interface TaskDoc {
  id: number;
  issueKey: string;
  projectKey: string;
  projectName: string;
  summary: string;
  description: string;
  statusId: number;
  statusName: string;
  statusColor: string;
  group: StatusGroup;
  /** Thời điểm vào trạng thái hiện tại (null nếu chưa có lịch sử comment). */
  statusSince: string | null;
  issueType: string | null;
  priority: string | null;
  assignee: string | null;
  dueDate: string | null;
  createdAt: string;
  updatedAt: string;
  commentsSynced: boolean;
  comments: DocComment[];
  mrs: DocMr[];
}

export function loadTaskDoc(issueKey: string): TaskDoc | null {
  const db = getDb();
  const issue = db
    .prepare(
      `SELECT i.id, i.issue_key AS issueKey, p.project_key AS projectKey, p.name AS projectName, i.summary, i.description,
              i.status_id AS statusId, i.status_name AS statusName, COALESCE(s.color, '#8a94a6') AS statusColor,
              i.issue_type AS issueType, i.priority, i.assignee_name AS assignee, i.due_date AS dueDate,
              i.created_at AS createdAt, i.updated_at AS updatedAt,
              EXISTS (SELECT 1 FROM comment_sync cs WHERE cs.issue_id = i.id) AS commentsSynced,
              (SELECT MAX(sc.at) FROM status_changes sc WHERE sc.issue_id = i.id AND sc.to_name = i.status_name) AS lastChange
       FROM issues i JOIN projects p ON p.id = i.project_id
       LEFT JOIN statuses s ON s.project_id = i.project_id AND s.id = i.status_id
       WHERE i.issue_key = ?`,
    )
    .get(issueKey) as
    | (Omit<TaskDoc, 'group' | 'statusSince' | 'commentsSynced' | 'comments' | 'mrs'> & { commentsSynced: number; lastChange: string | null })
    | undefined;
  if (!issue) return null;

  const comments = (
    db
      .prepare('SELECT id, author_name AS author, content, changes, created_at AS createdAt FROM comments WHERE issue_id = ? ORDER BY created_at, id')
      .all(issue.id) as Array<Omit<DocComment, 'changes'> & { changes: string }>
  ).map((row) => ({ ...row, changes: JSON.parse(row.changes) as DocComment['changes'] }));

  const mrRows = db
    .prepare(
      `SELECT m.id, p.path AS projectPath, m.project_id AS projectId, m.iid, m.title, m.state, m.draft, m.labels, m.env_branches AS env,
              m.source_branch AS sourceBranch, m.target_branch AS targetBranch, m.author_name AS author, m.web_url AS url,
              m.created_at AS createdAt, m.updated_at AS updatedAt, m.merged_at AS mergedAt, m.closed_at AS closedAt,
              l.source AS linkSource, r.items AS review
       FROM issue_mr_links l
       JOIN gl_merge_requests m ON m.id = l.mr_id
       JOIN gl_projects p ON p.id = m.project_id
       LEFT JOIN gl_mr_reviews r ON r.mr_id = m.id
       WHERE l.issue_id = ?
       ORDER BY m.created_at`,
    )
    .all(issue.id) as Array<{
    id: number;
    projectPath: string;
    projectId: number;
    iid: number;
    title: string;
    state: string;
    draft: number;
    labels: string;
    env: string;
    sourceBranch: string;
    targetBranch: string;
    author: string | null;
    url: string;
    createdAt: string;
    updatedAt: string;
    mergedAt: string | null;
    closedAt: string | null;
    linkSource: string;
    review: string | null;
  }>;
  const pipelineOf = db.prepare(
    `SELECT status, web_url AS url, updated_at AS updatedAt FROM gl_pipelines
     WHERE project_id = ? AND (ref = ? OR ref = ?) ORDER BY id DESC LIMIT 1`,
  );
  const mrs: DocMr[] = mrRows.map((row) => ({
    id: row.id,
    ref: `${row.projectPath.split('/').pop()}!${row.iid}`,
    projectPath: row.projectPath,
    iid: row.iid,
    title: row.title,
    state: row.state,
    draft: row.draft === 1,
    labels: JSON.parse(row.labels) as string[],
    envBranches: JSON.parse(row.env) as string[],
    sourceBranch: row.sourceBranch,
    targetBranch: row.targetBranch,
    author: row.author,
    url: row.url,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    mergedAt: row.mergedAt,
    closedAt: row.closedAt,
    linkSource: row.linkSource,
    pipeline:
      (pipelineOf.get(row.projectId, `refs/merge-requests/${row.iid}/head`, row.sourceBranch) as DocMr['pipeline'] | undefined) ?? null,
    review: row.review ? (JSON.parse(row.review) as ReviewItem[]) : null,
  }));

  const { lastChange, commentsSynced, ...rest } = issue;
  return {
    ...rest,
    description: issue.description ?? '',
    group: statusGroup(issue.statusId),
    statusSince: commentsSynced ? (lastChange ?? issue.createdAt) : null,
    commentsSynced: commentsSynced === 1,
    comments,
    mrs,
  };
}

// ---------- Phần cần dịch ----------

export interface TranslationUnit {
  key: string; // summary | description | comment:<id>
  segments: Segment[];
}

/** Comment có nội dung (bỏ comment chỉ đổi trạng thái). Giới hạn số comment để task cực dài không ngốn AI. */
export const textComments = (doc: TaskDoc) => doc.comments.filter((comment) => comment.content.trim()).slice(-40);

export function translationUnits(doc: TaskDoc): TranslationUnit[] {
  return [
    { key: 'summary', segments: splitSegments(doc.summary) },
    { key: 'description', segments: splitSegments(doc.description) },
    ...textComments(doc).map((comment) => ({ key: `comment:${comment.id}`, segments: splitSegments(comment.content) })),
  ];
}

export function lookupTranslations(hashes: string[]): Map<string, string> {
  const unique = [...new Set(hashes)];
  const out = new Map<string, string>();
  if (unique.length === 0) return out;
  const db = getDb();
  for (let i = 0; i < unique.length; i += 400) {
    const chunk = unique.slice(i, i + 400);
    const rows = db.prepare(`SELECT hash, vi FROM translations WHERE hash IN (${chunk.map(() => '?').join(',')})`).all(...chunk) as Array<{
      hash: string;
      vi: string;
    }>;
    for (const row of rows) out.set(row.hash, row.vi);
  }
  return out;
}

// ---------- Đầu vào cho bản diễn giải ----------

// Đổi số này khi sửa prompt diễn giải để kết quả cũ được làm lại.
export const EXPLAIN_VERSION = 1;
const DESC_LIMIT = 6000;

const vnDate = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 7 * 3_600_000).toISOString().slice(0, 10) : 'không rõ');

function compact(text: string, limit: number): string {
  const clean = text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (clean.length <= limit) return clean;
  const head = Math.floor(limit * 0.75);
  return `${clean.slice(0, head)}\n…(lược bớt ${clean.length - limit} ký tự)…\n${clean.slice(clean.length - (limit - head))}`;
}

const STAGE_TEXT: Record<string, string> = { production: 'production', prod: 'production', uat: 'UAT', staging: 'staging', master: 'master', main: 'main', ci: 'ci', develop: 'develop', dev: 'develop' };

export function mrFact(mr: DocMr): string {
  const parts: string[] = [];
  if (mr.state === 'merged') {
    const top = ['production', 'prod', 'uat', 'staging', 'master', 'main', 'ci', 'develop', 'dev'].find((name) => mr.envBranches.includes(name));
    parts.push(top ? `đã merge, đã vào ${STAGE_TEXT[top]}` : `đã merge vào ${mr.targetBranch}`);
  } else if (mr.state === 'opened') {
    parts.push(mr.draft ? 'đang mở (draft)' : 'đang mở');
  } else {
    parts.push('đã đóng không merge');
  }
  const bot = mr.labels.find((label) => label.startsWith('ai-review::'));
  if (bot) parts.push(`bot review: ${bot.replace('ai-review::', '')}`);
  if (mr.review?.length) parts.push(`bot còn ${mr.review.filter((item) => item.state === 'open').length}/${mr.review.length} issue mở`);
  if (mr.pipeline) parts.push(`pipeline ${mr.pipeline.status}`);
  return `${mr.ref} "${mr.title}" (${parts.join(', ')})`;
}

/** Nội dung gửi AI để diễn giải. Không chứa số ngày tương đối để hash không đổi theo thời gian. */
export function explainInput(doc: TaskDoc): { content: string; hash: string } {
  const comments = textComments(doc).slice(-12);
  const omitted = textComments(doc).length - comments.length;
  const facts = [
    `- Trạng thái: ${doc.statusName} (${GROUP_LABEL[doc.group]})${doc.statusSince ? ` từ ngày ${vnDate(doc.statusSince)}` : ''}`,
    `- Người được giao: ${doc.assignee ?? 'chưa gán'}`,
    `- Loại: ${doc.issueType ?? 'không rõ'} · Ưu tiên: ${doc.priority ?? 'không rõ'} · Hạn: ${doc.dueDate ?? 'không có'}`,
    `- Tạo ngày ${vnDate(doc.createdAt)}`,
    doc.mrs.filter((mr) => mr.state !== 'closed').length
      ? `- MR liên quan:\n${doc.mrs
          .filter((mr) => mr.state !== 'closed')
          .map((mr) => `  - ${mrFact(mr)}`)
          .join('\n')}`
      : '- MR liên quan: chưa có MR nào mang mã task này',
  ].join('\n');
  const content = [
    `TASK ${doc.issueKey} (dự án ${doc.projectName})`,
    `Tiêu đề: ${doc.summary}`,
    '',
    'FACTS (hệ thống đã tính, dùng nguyên văn, không tự tính lại):',
    facts,
    '',
    'MÔ TẢ:',
    '<<<',
    compact(doc.description, DESC_LIMIT) || '(trống)',
    '>>>',
    '',
    `COMMENT (cũ → mới${omitted > 0 ? `, bỏ bớt ${omitted} comment cũ hơn` : ''}):`,
    comments.length
      ? comments.map((comment) => `- [${vnDate(comment.createdAt)}] ${comment.author ?? '?'}: ${compact(comment.content, 700)}`).join('\n')
      : '(không có)',
  ].join('\n');
  return { content, hash: sha(`e${EXPLAIN_VERSION}\u0000${config.ai.model}\u0000${content}`) };
}

export interface Explanation {
  tom_tat: string;
  dien_giai: string;
  hien_trang: string;
  viec_con_lai: string[];
  rui_ro: string[];
  dang_cho: 'dev' | 'review' | 'nghiem_thu' | 'khach_hang' | 'khong_ro';
  thuat_ngu: Array<{ goc: string; vi: string }>;
}

export function getExplanation(issueId: number): { result: Explanation; inputHash: string; model: string; createdAt: string } | null {
  const row = getDb()
    .prepare('SELECT result, input_hash AS inputHash, model, created_at AS createdAt FROM ai_explain WHERE issue_id = ?')
    .get(issueId) as { result: string; inputHash: string; model: string; createdAt: string } | undefined;
  return row ? { ...row, result: JSON.parse(row.result) as Explanation } : null;
}

/** Việc AI còn thiếu cho task: số đoạn chưa dịch và bản diễn giải có cần làm lại không. */
export function pendingWork(doc: TaskDoc): { segments: Segment[]; explain: boolean; explainHash: string; explainContent: string } {
  const all = translationUnits(doc).flatMap((unit) => unit.segments.filter((segment) => segment.translate));
  const known = lookupTranslations(all.map((segment) => segment.hash));
  const seen = new Set<string>();
  const segments = all.filter((segment) => !known.has(segment.hash) && !seen.has(segment.hash) && seen.add(segment.hash));
  const { content, hash } = explainInput(doc);
  const current = getDb().prepare('SELECT input_hash AS h FROM ai_explain WHERE issue_id = ?').get(doc.id) as { h: string } | undefined;
  return { segments, explain: current?.h !== hash, explainHash: hash, explainContent: content };
}
