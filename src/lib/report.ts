import { chatJson } from './ai-tasks.ts';
import { config } from './config.ts';
import { getDb } from './db.ts';
import { ATTENTION_META, TASK_ATTENTION, listAttention, type AttentionType } from './queries.ts';
import { splitSegments } from './segments.ts';
import { GROUP_LABEL, lookupTranslations, statusGroup, type StatusGroup } from './task-doc.ts';

// Báo cáo tình hình theo phạm vi + khoảng thời gian.
// Số liệu do SQL tính lúc tạo yêu cầu (facts); AI chỉ viết phần nhận định; code ghép markdown.

export type ScopeType = 'all' | 'project' | 'person';

export interface ReportHighlight {
  key: string;
  title: string;
  status: string;
  assignee: string | null;
  events: string[];
  summary: string | null;
}

export interface ReportFacts {
  scope: { type: ScopeType; value: string | null; label: string };
  from: string;
  to: string;
  generatedAt: string;
  period: {
    created: number;
    started: number;
    toReview: number;
    closed: number;
    bounced: number;
    mrOpened: number;
    mrMerged: number;
    mrMergedInProduction: number;
  };
  snapshot: { doing: number; review: number; todo: number; overdue: number; openMrs: number };
  attention: Array<{ type: AttentionType; label: string; count: number }>;
  attentionTop: Array<{ label: string; key: string | null; title: string; person: string | null; since: string }>;
  people: Array<{ name: string; doing: number; review: number; closed: number; toReview: number; mrMerged: number }>;
  highlights: ReportHighlight[];
}

export interface ReportAi {
  tong_quan: string;
  noi_bat: string[];
  rui_ro: string[];
  de_xuat: string[];
}

const VN_OFFSET = '+07:00';
const startOf = (date: string) => new Date(`${date}T00:00:00${VN_OFFSET}`).toISOString();
const endOf = (date: string) => new Date(new Date(`${date}T00:00:00${VN_OFFSET}`).getTime() + 86_400_000).toISOString();
const dm = (iso: string) => {
  const local = new Date(new Date(iso).getTime() + 7 * 3_600_000).toISOString();
  return `${local.slice(8, 10)}/${local.slice(5, 7)}`;
};
const dmy = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;

export function scopeLabel(type: ScopeType, value: string | null): string {
  if (type === 'project') {
    const row = getDb().prepare('SELECT name FROM projects WHERE project_key = ?').get(value) as { name: string } | undefined;
    return `Dự án ${value}${row ? ` · ${row.name}` : ''}`;
  }
  if (type === 'person') return `Thành viên ${value}`;
  return 'Tất cả dự án';
}

/** Điều kiện lọc task theo phạm vi (alias i = issues, p = projects). */
function scopeWhere(type: ScopeType, value: string | null): { sql: string; params: string[] } {
  if (type === 'project' && value) return { sql: 'p.archived = 0 AND p.project_key = ?', params: [value] };
  if (type === 'person' && value) return { sql: 'p.archived = 0 AND i.assignee_name = ?', params: [value] };
  return { sql: 'p.archived = 0', params: [] };
}

export function computeFacts(type: ScopeType, value: string | null, from: string, to: string): ReportFacts {
  const db = getDb();
  const start = startOf(from);
  const end = endOf(to);
  const scope = scopeWhere(type, value);
  const stale = new Date(Date.now() - config.rules.staleDays * 86_400_000).toISOString();

  // Tên trạng thái → nhóm (status_changes lưu theo tên).
  const groupByName = new Map<string, StatusGroup>();
  for (const row of db.prepare('SELECT id, name FROM statuses').all() as Array<{ id: number; name: string }>) {
    groupByName.set(row.name, statusGroup(row.id));
  }

  const created = (
    db
      .prepare(`SELECT COUNT(*) AS n FROM issues i JOIN projects p ON p.id = i.project_id WHERE ${scope.sql} AND i.created_at >= ? AND i.created_at < ?`)
      .get(...scope.params, start, end) as { n: number }
  ).n;

  const changes = db
    .prepare(
      `SELECT sc.issue_id AS issueId, sc.at, sc.from_name AS fromName, sc.to_name AS toName, sc.by_name AS byName,
              i.issue_key AS issueKey, i.assignee_name AS assignee
       FROM status_changes sc JOIN issues i ON i.id = sc.issue_id JOIN projects p ON p.id = i.project_id
       WHERE ${scope.sql} AND sc.at >= ? AND sc.at < ?
       ORDER BY sc.at`,
    )
    .all(...scope.params, start, end) as Array<{
    issueId: number;
    at: string;
    fromName: string | null;
    toName: string | null;
    byName: string | null;
    issueKey: string;
    assignee: string | null;
  }>;
  const toGroup = (name: string | null) => (name ? (groupByName.get(name) ?? 'other') : 'other');
  const count = (pick: (c: (typeof changes)[number]) => boolean) => changes.filter(pick).length;

  // MR trong phạm vi: toàn bộ group nếu phạm vi là tất cả, còn lại qua task liên kết.
  const mrScope =
    type === 'all'
      ? { sql: '1 = 1', params: [] as string[] }
      : {
          sql: `m.id IN (SELECT l.mr_id FROM issue_mr_links l JOIN issues i ON i.id = l.issue_id JOIN projects p ON p.id = i.project_id WHERE ${scope.sql})`,
          params: scope.params,
        };
  const mrCount = (where: string, ...params: string[]) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM gl_merge_requests m WHERE ${mrScope.sql} AND ${where}`).get(...mrScope.params, ...params) as { n: number }).n;

  const snapshot = db
    .prepare(
      `SELECT i.status_id AS statusId, i.due_date AS due FROM issues i JOIN projects p ON p.id = i.project_id
       WHERE ${scope.sql} AND i.is_closed = 0 AND i.updated_at >= ?`,
    )
    .all(...scope.params, stale) as Array<{ statusId: number; due: string | null }>;
  const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

  // Cần chú ý tại thời điểm tạo báo cáo, lọc theo phạm vi.
  const attentionAll = listAttention(false).filter((item) => {
    if (type === 'project') return item.projectKey === value;
    if (type === 'person') return TASK_ATTENTION.includes(item.type) && item.person === value;
    return true;
  });
  const attention = (Object.keys(ATTENTION_META) as AttentionType[])
    .map((key) => ({ type: key, label: ATTENTION_META[key].label, count: attentionAll.filter((item) => item.type === key).length }))
    .filter((row) => row.count > 0);
  const severe = attentionAll.filter((item) => ATTENTION_META[item.type].tone === 'danger');
  const attentionTop = [...severe, ...attentionAll.filter((item) => ATTENTION_META[item.type].tone !== 'danger')]
    .slice(0, 12)
    .map((item) => ({ label: ATTENTION_META[item.type].label, key: item.issueKey, title: item.title, person: item.person, since: item.since }));

  // Theo người (không cần khi phạm vi là một người).
  const people: ReportFacts['people'] = [];
  if (type !== 'person') {
    const rows = db
      .prepare(
        `SELECT i.assignee_name AS name, i.status_id AS statusId FROM issues i JOIN projects p ON p.id = i.project_id
         WHERE ${scope.sql} AND i.is_closed = 0 AND i.updated_at >= ? AND i.assignee_name IS NOT NULL`,
      )
      .all(...scope.params, stale) as Array<{ name: string; statusId: number }>;
    const merged = db
      .prepare(
        `SELECT i.assignee_name AS name, COUNT(DISTINCT m.id) AS n FROM gl_merge_requests m
         JOIN issue_mr_links l ON l.mr_id = m.id JOIN issues i ON i.id = l.issue_id JOIN projects p ON p.id = i.project_id
         WHERE ${scope.sql} AND m.merged_at >= ? AND m.merged_at < ? AND i.assignee_name IS NOT NULL
         GROUP BY i.assignee_name`,
      )
      .all(...scope.params, start, end) as Array<{ name: string; n: number }>;
    const byName = new Map<string, ReportFacts['people'][number]>();
    const get = (name: string) => {
      if (!byName.has(name)) byName.set(name, { name, doing: 0, review: 0, closed: 0, toReview: 0, mrMerged: 0 });
      return byName.get(name)!;
    };
    for (const row of rows) {
      const g = statusGroup(row.statusId);
      if (g === 'doing') get(row.name).doing++;
      if (g === 'review') get(row.name).review++;
    }
    for (const c of changes) {
      if (!c.assignee) continue;
      if (toGroup(c.toName) === 'closed') get(c.assignee).closed++;
      if (toGroup(c.toName) === 'review') get(c.assignee).toReview++;
    }
    for (const row of merged) get(row.name).mrMerged = row.n;
    people.push(
      ...[...byName.values()]
        .filter((p) => p.doing + p.review + p.closed + p.toReview + p.mrMerged > 0)
        .sort((a, b) => b.closed + b.toReview + b.mrMerged - (a.closed + a.toReview + a.mrMerged) || b.doing - a.doing),
    );
  }

  // Task có hoạt động trong kỳ: đổi trạng thái, tạo mới, MR mở/merge.
  const events = new Map<number, Array<{ at: string; text: string }>>();
  const addEvent = (issueId: number, at: string, text: string) => {
    const list = events.get(issueId) ?? [];
    list.push({ at, text });
    events.set(issueId, list);
  };
  for (const c of changes) addEvent(c.issueId, c.at, `${c.fromName ?? '?'} → ${c.toName ?? '?'} (${dm(c.at)}${c.byName ? `, ${c.byName}` : ''})`);
  const createdRows = db
    .prepare(`SELECT i.id, i.created_at AS at FROM issues i JOIN projects p ON p.id = i.project_id WHERE ${scope.sql} AND i.created_at >= ? AND i.created_at < ?`)
    .all(...scope.params, start, end) as Array<{ id: number; at: string }>;
  for (const row of createdRows) addEvent(row.id, row.at, `tạo mới (${dm(row.at)})`);
  const mrRows = db
    .prepare(
      `SELECT l.issue_id AS issueId, p2.path, m.iid, m.web_url AS url, m.created_at AS createdAt, m.merged_at AS mergedAt, m.env_branches AS env
       FROM issue_mr_links l JOIN gl_merge_requests m ON m.id = l.mr_id JOIN gl_projects p2 ON p2.id = m.project_id
       JOIN issues i ON i.id = l.issue_id JOIN projects p ON p.id = i.project_id
       WHERE ${scope.sql} AND m.state <> 'closed' AND ((m.created_at >= ? AND m.created_at < ?) OR (m.merged_at >= ? AND m.merged_at < ?))`,
    )
    .all(...scope.params, start, end, start, end) as Array<{ issueId: number; path: string; iid: number; url: string; createdAt: string; mergedAt: string | null; env: string }>;
  for (const row of mrRows) {
    // Link markdown: trên web hiện thành mã MR bấm được, trong file .md vẫn mở được GitLab.
    const ref = `[${row.path.split('/').pop()}!${row.iid}](${row.url})`;
    if (row.mergedAt && row.mergedAt >= start && row.mergedAt < end) {
      const env = JSON.parse(row.env) as string[];
      const prod = env.includes('production') || env.includes('prod');
      addEvent(row.issueId, row.mergedAt, `merge ${ref} (${dm(row.mergedAt)})${prod ? ', đã vào production' : ''}`);
    } else if (row.createdAt >= start && row.createdAt < end) {
      addEvent(row.issueId, row.createdAt, `mở MR ${ref} (${dm(row.createdAt)})`);
    }
  }
  const topIds = [...events.entries()]
    .sort((a, b) => b[1].length - a[1].length || b[1].at(-1)!.at.localeCompare(a[1].at(-1)!.at))
    .slice(0, 30)
    .map(([id]) => id);
  const highlights: ReportHighlight[] = [];
  if (topIds.length) {
    const info = db
      .prepare(
        `SELECT i.id, i.issue_key AS key, i.summary, i.status_id AS statusId, i.status_name AS statusName, i.assignee_name AS assignee, e.result
         FROM issues i LEFT JOIN ai_explain e ON e.issue_id = i.id WHERE i.id IN (${topIds.join(',')})`,
      )
      .all() as Array<{ id: number; key: string; summary: string; statusId: number; statusName: string; assignee: string | null; result: string | null }>;
    const byId = new Map(info.map((row) => [row.id, row]));
    const titleSegments = new Map(info.map((row) => [row.id, splitSegments(row.summary)]));
    const vi = lookupTranslations([...titleSegments.values()].flatMap((list) => list.map((s) => s.hash)));
    for (const id of topIds) {
      const row = byId.get(id);
      if (!row) continue;
      const segs = titleSegments.get(id) ?? [];
      const viTitle = segs.length && segs.every((s) => !s.translate || vi.has(s.hash)) ? segs.map((s) => (s.translate ? vi.get(s.hash) : s.text)).join(' ') : null;
      highlights.push({
        key: row.key,
        title: viTitle ?? row.summary,
        status: `${row.statusName} (${GROUP_LABEL[statusGroup(row.statusId)]})`,
        assignee: row.assignee,
        events: (events.get(id) ?? []).sort((a, b) => a.at.localeCompare(b.at)).map((e) => e.text),
        summary: row.result ? ((JSON.parse(row.result) as { tom_tat?: string }).tom_tat ?? null) : null,
      });
    }
  }

  return {
    scope: { type, value, label: scopeLabel(type, value) },
    from,
    to,
    generatedAt: new Date().toISOString(),
    period: {
      created,
      started: count((c) => toGroup(c.toName) === 'doing' && toGroup(c.fromName) === 'todo'),
      toReview: count((c) => toGroup(c.toName) === 'review'),
      closed: count((c) => toGroup(c.toName) === 'closed'),
      bounced: count((c) => toGroup(c.fromName) === 'review' && toGroup(c.toName) === 'doing'),
      mrOpened: mrCount('m.created_at >= ? AND m.created_at < ?', start, end),
      mrMerged: mrCount('m.merged_at >= ? AND m.merged_at < ?', start, end),
      mrMergedInProduction: mrCount('m.merged_at >= ? AND m.merged_at < ? AND m.stage_rank = 3', start, end),
    },
    snapshot: {
      doing: snapshot.filter((row) => statusGroup(row.statusId) === 'doing').length,
      review: snapshot.filter((row) => statusGroup(row.statusId) === 'review').length,
      todo: snapshot.filter((row) => statusGroup(row.statusId) === 'todo').length,
      overdue: snapshot.filter((row) => row.due && row.due < today).length,
      openMrs: mrCount("m.state = 'opened'"),
    },
    attention,
    attentionTop,
    people,
    highlights,
  };
}

// ---------- AI ----------

const REPORT_SYSTEM = `Bạn viết phần nhận định cho báo cáo tình hình dự án phần mềm, người đọc là trưởng nhóm người Việt.
Quy tắc:
- Chỉ dùng thông tin trong FACTS. Không bịa. Không tự tính ra con số mới; muốn nêu số thì chép đúng số có trong FACTS.
- Khi nhắc task thì ghi mã task (ví dụ KI-348). Nhắc người thì ghi đúng tên như trong FACTS.
- Tiếng Việt tự nhiên, ngắn gọn, đi thẳng vào điều trưởng nhóm cần biết và cần làm.
- Trả về DUY NHẤT một object JSON, không markdown bao quanh:
{
  "tong_quan": "3–5 câu: tình hình chung trong kỳ, nhịp làm việc, điểm tắc lớn nhất",
  "noi_bat": ["3–6 điểm nổi bật trong kỳ, mỗi điểm 1–2 câu, có mã task"],
  "rui_ro": ["0–5 rủi ro hoặc điểm tắc cần chú ý, có mã task hoặc tên người nếu có"],
  "de_xuat": ["2–5 hành động cụ thể cho tuần tới: ai làm gì, với task nào"]
}`;

function factsForAi(f: ReportFacts): string {
  const lines = [
    `PHẠM VI: ${f.scope.label}`,
    `KỲ: ${dmy(f.from)} – ${dmy(f.to)}`,
    '',
    'SỐ LIỆU TRONG KỲ:',
    `- Task tạo mới: ${f.period.created}`,
    `- Task bắt đầu làm (未対応 → 処理中): ${f.period.started}`,
    `- Lượt chuyển sang chờ nghiệm thu (処理済み): ${f.period.toReview}`,
    `- Lượt chuyển sang hoàn tất (完了): ${f.period.closed}`,
    `- Lượt bị trả lại (処理済み → 処理中): ${f.period.bounced}`,
    `- MR mở mới: ${f.period.mrOpened}; MR merge: ${f.period.mrMerged}, trong đó đã vào production: ${f.period.mrMergedInProduction}`,
    '',
    'HIỆN TRẠNG LÚC TẠO BÁO CÁO (không tính task tồn đọng cũ):',
    `- Đang làm: ${f.snapshot.doing}; chờ nghiệm thu: ${f.snapshot.review}; chưa làm: ${f.snapshot.todo}; quá hạn: ${f.snapshot.overdue}; MR đang mở: ${f.snapshot.openMrs}`,
    `- Cần chú ý: ${f.attention.map((a) => `${a.label} ${a.count}`).join('; ') || 'không có'}`,
    ...f.attentionTop.map((a) => `  - [${a.label}] ${a.key ?? ''} ${a.title} (${a.person ?? 'chưa gán'}, từ ${dm(a.since)})`),
  ];
  if (f.people.length) {
    lines.push('', 'THEO NGƯỜI (đang làm / chờ nghiệm thu / hoàn tất trong kỳ / chuyển nghiệm thu trong kỳ / MR merge trong kỳ):');
    for (const p of f.people.slice(0, 20)) lines.push(`- ${p.name}: ${p.doing} / ${p.review} / ${p.closed} / ${p.toReview} / ${p.mrMerged}`);
  }
  lines.push('', 'TASK CÓ HOẠT ĐỘNG TRONG KỲ:');
  if (!f.highlights.length) lines.push('(không có)');
  for (const h of f.highlights) {
    lines.push(`- ${h.key} "${h.title}" · ${h.status} · ${h.assignee ?? 'chưa gán'}`);
    // Bỏ URL trong link markdown để prompt gọn (AI chỉ cần mã MR).
    lines.push(`  hoạt động: ${h.events.join('; ').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')}`);
    if (h.summary) lines.push(`  tóm tắt: ${h.summary}`);
  }
  return lines.join('\n');
}

const strList = (value: unknown, max: number) =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && !!v.trim()).slice(0, max).map((v) => v.trim().slice(0, 500)) : [];

function validateReport(value: unknown): ReportAi {
  const raw = value as Record<string, unknown>;
  const out: ReportAi = {
    tong_quan: typeof raw?.tong_quan === 'string' ? raw.tong_quan.trim().slice(0, 2000) : '',
    noi_bat: strList(raw?.noi_bat, 6),
    rui_ro: strList(raw?.rui_ro, 5),
    de_xuat: strList(raw?.de_xuat, 5),
  };
  if (!out.tong_quan) throw new Error('thiếu tong_quan');
  return out;
}

// ---------- Markdown ----------

const cell = (text: string | number | null) => String(text ?? '—').replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function buildMarkdown(f: ReportFacts, ai: ReportAi | null, model: string | null, aiError: string | null): string {
  const out: string[] = [
    `# Báo cáo tình hình: ${f.scope.label}`,
    '',
    `Kỳ báo cáo: ${dmy(f.from)} – ${dmy(f.to)} · Tạo lúc ${dm(f.generatedAt)} ${new Date(new Date(f.generatedAt).getTime() + 7 * 3_600_000).toISOString().slice(11, 16)}`,
    '',
    `> Số liệu do hệ thống tính từ Backlog và GitLab. Phần nhận định do AI${model ? ` (${model})` : ''} viết dựa trên số liệu đó.`,
    '',
    '## Tổng quan',
    '',
    ai ? ai.tong_quan : `*AI chưa viết được phần nhận định${aiError ? `: ${aiError}` : ''}.*`,
    '',
    '## Số liệu trong kỳ',
    '',
    '| Chỉ số | Số |',
    '|---|---:|',
    `| Task tạo mới | ${f.period.created} |`,
    `| Task bắt đầu làm | ${f.period.started} |`,
    `| Chuyển sang chờ nghiệm thu | ${f.period.toReview} |`,
    `| Chuyển sang hoàn tất | ${f.period.closed} |`,
    `| Bị trả lại | ${f.period.bounced} |`,
    `| MR mở mới | ${f.period.mrOpened} |`,
    `| MR merge | ${f.period.mrMerged} |`,
    `| MR merge đã vào production | ${f.period.mrMergedInProduction} |`,
    '',
    '## Hiện trạng lúc tạo báo cáo',
    '',
    '| Đang làm | Chờ nghiệm thu | Chưa làm | Quá hạn | MR đang mở |',
    '|---:|---:|---:|---:|---:|',
    `| ${f.snapshot.doing} | ${f.snapshot.review} | ${f.snapshot.todo} | ${f.snapshot.overdue} | ${f.snapshot.openMrs} |`,
    '',
  ];
  if (ai) {
    const section = (title: string, items: string[]) => {
      if (!items.length) return;
      out.push(`## ${title}`, '', ...items.map((item) => `- ${item}`), '');
    };
    section('Điểm nổi bật', ai.noi_bat);
    section('Rủi ro, cần chú ý', ai.rui_ro);
    section('Đề xuất cho tuần tới', ai.de_xuat);
  }
  if (f.attention.length) {
    out.push('## Cần chú ý', '', '| Loại | Số |', '|---|---:|', ...f.attention.map((a) => `| ${cell(a.label)} | ${a.count} |`), '');
    if (f.attentionTop.length) {
      out.push(...f.attentionTop.map((a) => `- **${a.key ?? 'GitLab'}** ${a.title} · ${a.label} · ${a.person ?? 'chưa gán'} · từ ${dm(a.since)}`), '');
    }
  }
  if (f.people.length) {
    out.push(
      '## Theo thành viên',
      '',
      '| Người | Đang làm | Chờ nghiệm thu | Hoàn tất trong kỳ | Chuyển nghiệm thu trong kỳ | MR merge trong kỳ |',
      '|---|---:|---:|---:|---:|---:|',
      ...f.people.map((p) => `| ${cell(p.name)} | ${p.doing} | ${p.review} | ${p.closed} | ${p.toReview} | ${p.mrMerged} |`),
      '',
    );
  }
  out.push('## Task có hoạt động trong kỳ', '');
  if (!f.highlights.length) out.push('Không có hoạt động nào trong kỳ.', '');
  for (const h of f.highlights) {
    out.push(`- **${h.key}** ${h.title} · ${h.status} · ${h.assignee ?? 'chưa gán'}`);
    out.push(`  - ${h.events.join('; ')}`);
    if (h.summary) out.push(`  - ${h.summary}`);
  }
  out.push(
    '',
    '---',
    '',
    '*Ghi chú: lịch sử trạng thái lấy từ comment Backlog, chỉ có cho task cập nhật trong 180 ngày gần nhất. MR liên kết với task qua mã task trong tên nhánh/tiêu đề hoặc link trong Backlog.*',
  );
  return out.join('\n');
}

// ---------- Hàng đợi ----------

export function createReport(type: ScopeType, value: string | null, from: string, to: string): number {
  const facts = computeFacts(type, value, from, to);
  const result = getDb()
    .prepare(
      `INSERT INTO reports (scope_type, scope_value, label, date_from, date_to, status, facts, created_at)
       VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)`,
    )
    .run(type, value, facts.scope.label, from, to, JSON.stringify(facts), new Date().toISOString());
  return Number(result.lastInsertRowid);
}

/** Báo cáo chờ viết (kể cả báo cáo kẹt ở running quá 20 phút do worker bị khởi động lại). */
export function nextQueuedReport(): number | null {
  const stuck = new Date(Date.now() - 20 * 60_000).toISOString();
  const row = getDb()
    .prepare(`SELECT id FROM reports WHERE status = 'queued' OR (status = 'running' AND started_at < ?) ORDER BY id LIMIT 1`)
    .get(stuck) as { id: number } | undefined;
  return row?.id ?? null;
}

export async function processReport(id: number): Promise<void> {
  const db = getDb();
  const row = db.prepare('SELECT facts FROM reports WHERE id = ?').get(id) as { facts: string } | undefined;
  if (!row) return;
  db.prepare("UPDATE reports SET status = 'running', started_at = ? WHERE id = ?").run(new Date().toISOString(), id);
  const facts = JSON.parse(row.facts) as ReportFacts;
  try {
    const { value } = await chatJson(REPORT_SYSTEM, factsForAi(facts), validateReport);
    db.prepare("UPDATE reports SET status = 'done', ai = ?, markdown = ?, model = ?, error = NULL, finished_at = ? WHERE id = ?").run(
      JSON.stringify(value),
      buildMarkdown(facts, value, config.ai.model, null),
      config.ai.model,
      new Date().toISOString(),
      id,
    );
  } catch (error) {
    // AI lỗi vẫn giữ báo cáo số liệu để Nin dùng được ngay.
    const message = error instanceof Error ? error.message : String(error);
    db.prepare("UPDATE reports SET status = 'error', markdown = ?, error = ?, finished_at = ? WHERE id = ?").run(
      buildMarkdown(facts, null, null, message),
      message,
      new Date().toISOString(),
      id,
    );
    throw error;
  }
}

export interface ReportRow {
  id: number;
  label: string;
  dateFrom: string;
  dateTo: string;
  status: 'queued' | 'running' | 'done' | 'error';
  markdown: string | null;
  model: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

const REPORT_COLUMNS = `id, label, date_from AS dateFrom, date_to AS dateTo, status, markdown, model, error, created_at AS createdAt, finished_at AS finishedAt`;

export const listReports = (limit = 30) =>
  getDb().prepare(`SELECT ${REPORT_COLUMNS} FROM reports ORDER BY id DESC LIMIT ?`).all(limit) as unknown as ReportRow[];

export const getReport = (id: number) =>
  getDb().prepare(`SELECT ${REPORT_COLUMNS} FROM reports WHERE id = ?`).get(id) as unknown as ReportRow | undefined;

/** Báo cáo cần làm lại: đưa về hàng đợi với số liệu tính lại. */
export function retryReport(id: number): void {
  const db = getDb();
  const row = db.prepare('SELECT scope_type AS type, scope_value AS value, date_from AS f, date_to AS t FROM reports WHERE id = ?').get(id) as
    | { type: ScopeType; value: string | null; f: string; t: string }
    | undefined;
  if (!row) return;
  const facts = computeFacts(row.type, row.value, row.f, row.t);
  db.prepare("UPDATE reports SET status = 'queued', facts = ?, error = NULL, started_at = NULL, finished_at = NULL WHERE id = ?").run(JSON.stringify(facts), id);
}

// ---------- Khoảng thời gian ----------

export const RANGE_OPTIONS = [
  { value: '7', label: '7 ngày qua' },
  { value: '14', label: '14 ngày qua' },
  { value: '30', label: '30 ngày qua' },
  { value: 'month', label: 'Tháng này' },
  { value: 'lastmonth', label: 'Tháng trước' },
  { value: 'custom', label: 'Tự chọn ngày' },
] as const;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const vnToday = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Đổi lựa chọn khoảng thời gian thành ngày bắt đầu/kết thúc (yyyy-MM-dd, giờ Việt Nam). */
export function resolveRange(range: string, from?: string | null, to?: string | null): { from: string; to: string } | null {
  const today = vnToday();
  if (range === 'custom') {
    if (!from || !to || !DATE_RE.test(from) || !DATE_RE.test(to) || from > to) return null;
    return { from, to };
  }
  if (range === 'month') return { from: `${today.slice(0, 7)}-01`, to: today };
  if (range === 'lastmonth') {
    const firstThis = `${today.slice(0, 7)}-01`;
    const lastPrev = addDays(firstThis, -1);
    return { from: `${lastPrev.slice(0, 7)}-01`, to: lastPrev };
  }
  const days = Number(range);
  if (![7, 14, 30].includes(days)) return null;
  return { from: addDays(today, -(days - 1)), to: today };
}

/** Người có task chưa đóng còn hoạt động, để chọn phạm vi theo người. */
export function listAssignees(): string[] {
  const stale = new Date(Date.now() - config.rules.staleDays * 86_400_000).toISOString();
  return (
    getDb()
      .prepare(
        `SELECT DISTINCT i.assignee_name AS name FROM issues i JOIN projects p ON p.id = i.project_id
         WHERE p.archived = 0 AND i.assignee_name IS NOT NULL AND i.updated_at >= ? ORDER BY 1`,
      )
      .all(stale) as Array<{ name: string }>
  ).map((row) => row.name);
}
