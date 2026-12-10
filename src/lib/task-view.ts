import { getDb } from './db.ts';
import type { Segment } from './segments.ts';
import {
  getExplanation,
  loadTaskDoc,
  lookupTranslations,
  pendingWork,
  textComments,
  translationUnits,
  type DocMr,
  type Explanation,
  type TaskDoc,
} from './task-doc.ts';

// Dữ liệu đã ghép sẵn cho trang chi tiết task. Chỉ đọc DB, trừ việc xếp task vào hàng đợi AI.

export interface SegmentView {
  original: string;
  vi: string | null; // null = đang chờ dịch
  translated: boolean; // false = đoạn không cần dịch (code, đã là tiếng Việt)
}

export interface UnitView {
  segments: SegmentView[];
  complete: boolean;
  /** Bản tiếng Việt ghép lại (đoạn chưa dịch thì dùng bản gốc). */
  viText: string;
}

export interface TimelineEvent {
  at: string;
  kind: 'created' | 'comment' | 'change' | 'mr';
  who: string | null;
  title: string;
  lines?: string[];
  body?: UnitView;
  url?: string;
}

export interface AiStatus {
  pending: boolean;
  queuePosition: number | null;
  error: string | null;
  retryAfter: string | null;
}

export interface TaskView {
  doc: TaskDoc;
  summary: UnitView;
  description: UnitView;
  explanation: { result: Explanation; model: string; createdAt: string; stale: boolean } | null;
  ai: AiStatus;
  timeline: TimelineEvent[];
}

const FIELD_LABEL: Record<string, string> = {
  status: 'Trạng thái',
  assigner: 'Người được giao',
  limitDate: 'Hạn',
  startDate: 'Ngày bắt đầu',
  milestone: 'Mốc',
  version: 'Phiên bản',
  component: 'Danh mục',
  priority: 'Ưu tiên',
  issueType: 'Loại',
  description: 'Mô tả',
  summary: 'Tiêu đề',
  attachment: 'Tệp đính kèm',
  estimatedHours: 'Giờ dự kiến',
  actualHours: 'Giờ thực tế',
  parentIssue: 'Task cha',
  notification: 'Thông báo',
};

function unitView(segments: Segment[], known: Map<string, string>): UnitView {
  const views = segments.map((segment) => ({
    original: segment.text,
    vi: segment.translate ? (known.get(segment.hash) ?? null) : segment.text,
    translated: segment.translate,
  }));
  return {
    segments: views,
    complete: views.every((view) => view.vi !== null),
    viText: views.map((view) => view.vi ?? view.original).join('\n\n'),
  };
}

function changeLine(change: { field: string; from: string | null; to: string | null }): string {
  const label = FIELD_LABEL[change.field] ?? change.field;
  if (change.field === 'description') return 'Sửa mô tả';
  if (change.field === 'attachment') return change.to ? `Thêm tệp ${change.to}` : `Xóa tệp ${change.from ?? ''}`.trim();
  return `${label}: ${change.from || '—'} → ${change.to || '—'}`;
}

function mrEvents(mr: DocMr): TimelineEvent[] {
  const events: TimelineEvent[] = [
    { at: mr.createdAt, kind: 'mr', who: mr.author, title: `Mở MR ${mr.ref}`, lines: [`${mr.sourceBranch} → ${mr.targetBranch}`, mr.title], url: mr.url },
  ];
  if (mr.mergedAt) events.push({ at: mr.mergedAt, kind: 'mr', who: null, title: `Merge ${mr.ref} vào ${mr.targetBranch}`, url: mr.url });
  if (mr.state === 'closed' && mr.closedAt) events.push({ at: mr.closedAt, kind: 'mr', who: null, title: `Đóng ${mr.ref} (không merge)`, url: mr.url });
  return events;
}

export function getTaskView(issueKey: string): TaskView | null {
  const doc = loadTaskDoc(issueKey);
  if (!doc) return null;
  const db = getDb();

  const units = translationUnits(doc);
  const known = lookupTranslations(units.flatMap((unit) => unit.segments.map((segment) => segment.hash)));
  const byKey = new Map(units.map((unit) => [unit.key, unitView(unit.segments, known)]));

  const work = pendingWork(doc);
  const pending = work.segments.length > 0 || work.explain || !doc.commentsSynced;
  // Mở trang = đưa task lên đầu hàng đợi AI của worker (worker làm yêu cầu mới nhất trước).
  if (pending) {
    db.prepare(
      `INSERT INTO ai_requests (issue_id, requested_at) VALUES (?, ?)
       ON CONFLICT(issue_id) DO UPDATE SET requested_at = excluded.requested_at`,
    ).run(doc.id, new Date().toISOString());
  }
  const failure = db.prepare('SELECT error, retry_after AS retryAfter FROM ai_failures WHERE issue_id = ?').get(doc.id) as
    | { error: string; retryAfter: string }
    | undefined;
  const position = pending
    ? (db
        .prepare('SELECT COUNT(*) AS n FROM ai_requests WHERE requested_at > (SELECT requested_at FROM ai_requests WHERE issue_id = ?)')
        .get(doc.id) as { n: number }).n + 1
    : null;

  const explanation = getExplanation(doc.id);

  const timeline: TimelineEvent[] = [{ at: doc.createdAt, kind: 'created', who: null, title: 'Tạo task' }];
  const withText = new Set(textComments(doc).map((comment) => comment.id));
  for (const comment of doc.comments) {
    const lines = comment.changes.map(changeLine);
    if (withText.has(comment.id)) {
      timeline.push({ at: comment.createdAt, kind: 'comment', who: comment.author, title: 'Bình luận', lines, body: byKey.get(`comment:${comment.id}`) });
    } else if (lines.length) {
      timeline.push({ at: comment.createdAt, kind: 'change', who: comment.author, title: 'Cập nhật', lines });
    }
  }
  for (const mr of doc.mrs) timeline.push(...mrEvents(mr));
  timeline.sort((a, b) => b.at.localeCompare(a.at));

  return {
    doc,
    summary: byKey.get('summary') ?? unitView([], known),
    description: byKey.get('description') ?? unitView([], known),
    explanation: explanation
      ? { result: explanation.result, model: explanation.model, createdAt: explanation.createdAt, stale: explanation.inputHash !== work.explainHash }
      : null,
    ai: { pending, queuePosition: position, error: failure?.error ?? null, retryAfter: failure?.retryAfter ?? null },
    timeline,
  };
}

/** Regex nguồn của mã task theo các project key Backlog, để bộ render biến mã task trơn thành link. */
export function issueKeySource(): string {
  const keys = (getDb().prepare('SELECT project_key AS key FROM projects').all() as Array<{ key: string }>)
    .map((row) => row.key.replace(/[^A-Z0-9_]/gi, ''))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  return keys.length ? `(?:${keys.join('|')})-\\d+` : '(?!x)x';
}
