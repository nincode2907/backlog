import { cached } from './cache.ts';
import { getDb } from './db.ts';
import { splitSegments } from './segments.ts';
import { lookupTranslations, statusGroup, type StatusGroup } from './task-doc.ts';

// Ai làm gì, việc gì xảy ra: gom sự kiện từ lịch sử trạng thái, comment, task mới và MR GitLab.

export type PeriodKey = 'today' | 'yesterday' | '7d' | '30d';
export const PERIODS: Array<{ key: PeriodKey; label: string }> = [
  { key: 'today', label: 'Hôm nay' },
  { key: 'yesterday', label: 'Hôm qua' },
  { key: '7d', label: '7 ngày' },
  { key: '30d', label: '30 ngày' },
];

export type EventKind = 'created' | 'started' | 'review' | 'closed' | 'bounced' | 'status' | 'assign' | 'comment' | 'mr_opened' | 'mr_merged';
export const KIND_LABEL: Record<EventKind, string> = {
  created: 'Tạo task',
  started: 'Bắt đầu làm',
  review: 'Chuyển chờ nghiệm thu',
  closed: 'Hoàn tất',
  bounced: 'Trả lại',
  status: 'Đổi trạng thái khác',
  assign: 'Giao việc',
  comment: 'Bình luận',
  mr_opened: 'Mở MR',
  mr_merged: 'Merge MR',
};
export const KIND_ORDER = Object.keys(KIND_LABEL) as EventKind[];

export interface ActivityEvent {
  at: string;
  kind: EventKind;
  who: string;
  source: 'backlog' | 'gitlab';
  issueKey: string | null;
  title: string;
  detail: string;
  url: string | null;
}

const VN = 7 * 3_600_000;
const vnMidnight = (offsetDays: number) => {
  const local = new Date(Date.now() + VN).toISOString().slice(0, 10);
  return Date.parse(`${local}T00:00:00+07:00`) + offsetDays * 86_400_000;
};

export function periodRange(key: PeriodKey): { start: string; end: string } {
  const now = new Date().toISOString();
  if (key === 'today') return { start: new Date(vnMidnight(0)).toISOString(), end: now };
  if (key === 'yesterday') return { start: new Date(vnMidnight(-1)).toISOString(), end: new Date(vnMidnight(0)).toISOString() };
  if (key === '7d') return { start: new Date(vnMidnight(-6)).toISOString(), end: now };
  return { start: new Date(vnMidnight(-29)).toISOString(), end: now };
}

const snippet = (text: string, max = 180) => {
  const flat = text
    .replace(/!\[[^\]]*\]\[[^\]]*\]/g, '[ảnh]')
    .replace(/```[\s\S]*?(```|$)/g, ' [code] ')
    .replace(/\*\*|__|`|^#+\s*/gm, '')
    .replace(/^\s*[-*]\s+/gm, '· ')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

/** Tất cả sự kiện trong 30 ngày (khoảng lớn nhất), mới trước. Cache theo lượt đồng bộ và lượt AI (tiêu đề đã dịch). */
export const collectEvents = (): ActivityEvent[] => cached('activityEvents', 'sync+ai', computeEvents);

function computeEvents(): ActivityEvent[] {
  const db = getDb();
  const { start } = periodRange('30d');
  const groupByName = new Map<string, StatusGroup>();
  for (const row of db.prepare('SELECT id, name FROM statuses').all() as Array<{ id: number; name: string }>) groupByName.set(row.name, statusGroup(row.id));
  const g = (name: string | null) => (name ? (groupByName.get(name) ?? 'other') : 'other');
  const events: ActivityEvent[] = [];

  // Tiêu đề task: ưu tiên bản dịch tiếng Việt nếu đã có.
  const issues = new Map(
    (db.prepare('SELECT id, issue_key AS key, summary FROM issues').all() as Array<{ id: number; key: string; summary: string }>).map((row) => [row.id, row]),
  );
  const titleCache = new Map<number, string>();
  const pendingTitles: Array<{ id: number; segments: ReturnType<typeof splitSegments> }> = [];
  const wantTitle = (id: number) => {
    if (!titleCache.has(id) && issues.has(id)) {
      titleCache.set(id, issues.get(id)!.summary);
      pendingTitles.push({ id, segments: splitSegments(issues.get(id)!.summary) });
    }
  };

  const changes = db
    .prepare(
      `SELECT c.issue_id AS issueId, c.created_at AS at, c.author_name AS who, c.content, c.changes
       FROM comments c WHERE c.created_at >= ? ORDER BY c.created_at DESC`,
    )
    .all(start) as Array<{ issueId: number; at: string; who: string | null; content: string; changes: string }>;
  const commentTexts: Array<{ index: number; segments: ReturnType<typeof splitSegments> }> = [];
  for (const row of changes) {
    const issue = issues.get(row.issueId);
    if (!issue) continue;
    wantTitle(row.issueId);
    const base = { at: row.at, who: row.who ?? '?', source: 'backlog' as const, issueKey: issue.key, title: '', url: null };
    for (const change of JSON.parse(row.changes) as Array<{ field: string; from: string | null; to: string | null }>) {
      if (change.field === 'status') {
        const from = g(change.from);
        const to = g(change.to);
        const kind: EventKind =
          to === 'closed' ? 'closed' : to === 'review' ? 'review' : from === 'review' && to === 'doing' ? 'bounced' : from === 'todo' && to === 'doing' ? 'started' : 'status';
        events.push({ ...base, kind, detail: `${change.from ?? '?'} → ${change.to ?? '?'}` });
      } else if (change.field === 'assigner') {
        events.push({ ...base, kind: 'assign', detail: `giao cho ${change.to || '(bỏ gán)'}` });
      }
    }
    if (row.content.trim()) {
      commentTexts.push({ index: events.length, segments: splitSegments(row.content) });
      events.push({ ...base, kind: 'comment', detail: snippet(row.content) });
    }
  }

  const created = db
    .prepare('SELECT id, created_at AS at, created_by AS who FROM issues WHERE created_at >= ?')
    .all(start) as Array<{ id: number; at: string; who: string | null }>;
  for (const row of created) {
    wantTitle(row.id);
    events.push({ at: row.at, kind: 'created', who: row.who ?? '(chưa rõ người tạo)', source: 'backlog', issueKey: issues.get(row.id)!.key, title: '', detail: '', url: null });
  }

  const mrs = db
    .prepare(
      `SELECT m.id, m.iid, m.title, m.author_name AS who, m.created_at AS createdAt, m.merged_at AS mergedAt, m.web_url AS url,
              m.target_branch AS target, p.path,
              (SELECT i.issue_key FROM issue_mr_links l JOIN issues i ON i.id = l.issue_id WHERE l.mr_id = m.id LIMIT 1) AS issueKey
       FROM gl_merge_requests m JOIN gl_projects p ON p.id = m.project_id
       WHERE m.created_at >= ? OR m.merged_at >= ?`,
    )
    .all(start, start) as Array<{
    id: number;
    iid: number;
    title: string;
    who: string | null;
    createdAt: string;
    mergedAt: string | null;
    url: string;
    target: string;
    path: string;
    issueKey: string | null;
  }>;
  for (const mr of mrs) {
    const ref = `${mr.path.split('/').pop()}!${mr.iid}`;
    const base = { who: mr.who ?? '?', source: 'gitlab' as const, issueKey: mr.issueKey, title: mr.title, url: mr.url };
    if (mr.createdAt >= start) events.push({ ...base, at: mr.createdAt, kind: 'mr_opened', detail: `${ref} → ${mr.target}` });
    if (mr.mergedAt && mr.mergedAt >= start) events.push({ ...base, at: mr.mergedAt, kind: 'mr_merged', detail: `${ref} vào ${mr.target}` });
  }

  // Thay tiêu đề và đoạn comment bằng bản dịch tiếng Việt nếu có.
  const known = lookupTranslations([
    ...pendingTitles.flatMap((t) => t.segments.map((s) => s.hash)),
    ...commentTexts.flatMap((c) => c.segments.map((s) => s.hash)),
  ]);
  const viOf = (segments: ReturnType<typeof splitSegments>) =>
    segments.length && segments.every((s) => !s.translate || known.has(s.hash)) ? segments.map((s) => (s.translate ? known.get(s.hash) : s.text)).join('\n\n') : null;
  for (const t of pendingTitles) titleCache.set(t.id, viOf(t.segments) ?? titleCache.get(t.id)!);
  for (const c of commentTexts) {
    const vi = viOf(c.segments);
    if (vi) events[c.index].detail = snippet(vi);
  }
  const idByKey = new Map([...issues.values()].map((row) => [row.key, row.id]));

  // Gộp tên GitLab với tên Backlog của cùng người khi tên chuẩn hóa trùng nhau ("luat" ≈ "Luat(ルット)").
  const normalize = (name: string) => name.replace(/[（(].*?[)）]/g, '').toLowerCase().replace(/[^a-z]/g, '');
  const backlogNames = new Map<string, Set<string>>();
  for (const event of events) {
    if (event.source !== 'backlog') continue;
    const key = normalize(event.who);
    if (key) (backlogNames.get(key) ?? backlogNames.set(key, new Set()).get(key)!).add(event.who);
  }
  for (const event of events) {
    if (event.source !== 'gitlab') continue;
    const match = backlogNames.get(normalize(event.who));
    if (match?.size === 1) {
      event.who = [...match][0];
      event.source = 'backlog';
    }
  }
  for (const event of events) if (event.source === 'backlog' && event.issueKey) event.title = titleCache.get(idByKey.get(event.issueKey)!) ?? '';

  return events.sort((a, b) => b.at.localeCompare(a.at));
}

export interface ActivitySummary {
  byKind: Record<EventKind, Record<PeriodKey, number>>;
  people: Array<{ who: string; source: 'backlog' | 'gitlab'; total: Record<PeriodKey, number>; kinds: Partial<Record<EventKind, number>> }>;
}

/** Đếm theo loại × mốc thời gian, và theo người (chi tiết loại cho mốc đang chọn). */
export function summarize(events: ActivityEvent[], selected: PeriodKey): ActivitySummary {
  const ranges = Object.fromEntries(PERIODS.map((p) => [p.key, periodRange(p.key)])) as Record<PeriodKey, { start: string; end: string }>;
  const inRange = (at: string, key: PeriodKey) => at >= ranges[key].start && at < ranges[key].end;
  const byKind = Object.fromEntries(KIND_ORDER.map((k) => [k, { today: 0, yesterday: 0, '7d': 0, '30d': 0 }])) as ActivitySummary['byKind'];
  const people = new Map<string, ActivitySummary['people'][number]>();
  for (const event of events) {
    for (const p of PERIODS) if (inRange(event.at, p.key)) byKind[event.kind][p.key]++;
    const id = `${event.source}:${event.who}`;
    if (!people.has(id)) people.set(id, { who: event.who, source: event.source, total: { today: 0, yesterday: 0, '7d': 0, '30d': 0 }, kinds: {} });
    const person = people.get(id)!;
    for (const p of PERIODS) if (inRange(event.at, p.key)) person.total[p.key]++;
    if (inRange(event.at, selected)) person.kinds[event.kind] = (person.kinds[event.kind] ?? 0) + 1;
  }
  return {
    byKind,
    people: [...people.values()].filter((p) => p.total['30d'] > 0).sort((a, b) => b.total[selected] - a.total[selected] || b.total['30d'] - a.total['30d']),
  };
}
