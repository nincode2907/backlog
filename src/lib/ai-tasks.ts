import { AiError, chat, type ChatMessage } from './ai.ts';
import { config } from './config.ts';
import { getDb } from './db.ts';
import type { Segment } from './segments.ts';
import { syncIssueComments } from './sync-comments.ts';
import { loadTaskDoc, pendingWork, type Explanation } from './task-doc.ts';

// Chạy nền trong worker: dịch và diễn giải từng task một. UI không bao giờ chờ AI.

const TRANSLATE_SYSTEM = `Bạn là biên dịch viên kỹ thuật Nhật/Anh → Việt cho một đội phát triển web.
Dịch TỪNG phần tử trong mảng "segments" sang tiếng Việt: sát nghĩa, đủ ý, không thêm, không bớt, không tóm tắt, không giải thích.
Giữ nguyên: code, tên biến/hàm/class/file/đường dẫn, URL, mã task (ví dụ CR-1234), số và đơn vị, tên người/công ty/sản phẩm,
cú pháp markdown (#, -, *, |, \`\`\`, ![image][...]) và cách xuống dòng. Tên màn hình hoặc nút bằng tiếng Nhật: dịch nghĩa rồi để nguyên văn trong ngoặc, ví dụ: Danh sách yêu thích (お気に入り一覧).
Phần nào đã là tiếng Việt thì trả lại nguyên văn.
Trả về DUY NHẤT một object JSON {"vi": [...]} có đúng số phần tử và đúng thứ tự như "segments". Không dùng markdown bao quanh JSON.`;

const EXPLAIN_SYSTEM = `Bạn giúp một trưởng nhóm phát triển người Việt nắm nhanh một task trên Backlog. Task có thể viết bằng tiếng Nhật, tiếng Anh hoặc trộn.
Quy tắc:
- Chỉ dựa vào dữ liệu được cung cấp. Không bịa. Thiếu thông tin thì ghi "chưa rõ".
- Không tự đếm, không tự tính ngày hay số lượng. Trạng thái, ngày, MR, số issue review lấy nguyên từ FACTS.
- Viết tiếng Việt tự nhiên, câu ngắn, dễ hiểu cho người không đọc tiếng Nhật. Giữ nguyên tên file, hàm, mã task, tên người.
- Trả về DUY NHẤT một object JSON đúng schema dưới đây, không markdown, không lời dẫn.
Schema:
{
  "tom_tat": "1 câu (tối đa 200 ký tự): task này là gì",
  "dien_giai": "3–6 câu, giải thích lại bằng lời dễ hiểu như nói với đồng nghiệp mới: vấn đề hiện tại là gì, vì sao cần làm, làm xong thì thay đổi gì",
  "hien_trang": "1–3 câu: task đang tới đâu, dựa trên FACTS và comment",
  "viec_con_lai": ["0–5 việc còn phải làm, mỗi việc 1 câu ngắn"],
  "rui_ro": ["0–3 rủi ro hoặc điểm vướng, chỉ khi dữ liệu có dấu hiệu"],
  "dang_cho": "dev | review | nghiem_thu | khach_hang | khong_ro  (ai/bước nào đang cần hành động tiếp)",
  "thuat_ngu": [{"goc": "thuật ngữ gốc", "vi": "nghĩa tiếng Việt"}]
}`;

const BATCH_CHARS = 3500;
const BATCH_ITEMS = 10;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Gọi AI; HTTP 429 (hàng đợi gateway đầy) thì chờ rồi thử lại, tối đa 3 lần. */
async function chatRetry(messages: ChatMessage[]) {
  const waits = [15_000, 45_000, 90_000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await chat(messages);
    } catch (error) {
      if (error instanceof AiError && error.status === 429 && attempt < waits.length) {
        await sleep(waits[attempt]);
        continue;
      }
      throw error;
    }
  }
}

export function extractJson(text: string): unknown {
  const stripped = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('không tìm thấy JSON');
  return JSON.parse(stripped.slice(start, end + 1));
}

/** Gọi AI và kiểm tra kết quả; sai schema thì yêu cầu sửa một lần. */
export async function chatJson<T>(system: string, user: string, validate: (value: unknown) => T): Promise<{ value: T; latencyMs: number }> {
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
  let latencyMs = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await chatRetry(messages);
    latencyMs += result.latencyMs;
    try {
      return { value: validate(extractJson(result.content)), latencyMs };
    } catch (error) {
      if (attempt === 1) throw new Error(`AI trả sai định dạng: ${error instanceof Error ? error.message : String(error)}`);
      messages.push(
        { role: 'assistant', content: result.content },
        { role: 'user', content: `Câu trả lời trên không hợp lệ (${error instanceof Error ? error.message : String(error)}). Trả lại đúng một object JSON theo yêu cầu.` },
      );
    }
  }
  throw new Error('không thể xảy ra');
}

function validateTranslation(count: number) {
  return (value: unknown): string[] => {
    const list = (value as { vi?: unknown })?.vi;
    if (!Array.isArray(list)) throw new Error('thiếu mảng "vi"');
    if (list.length !== count) throw new Error(`"vi" có ${list.length} phần tử, cần ${count}`);
    if (!list.every((item) => typeof item === 'string' && item.trim())) throw new Error('"vi" có phần tử rỗng');
    return list as string[];
  };
}

const str = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const strList = (value: unknown, maxItems: number) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && !!item.trim()).slice(0, maxItems).map((item) => item.trim().slice(0, 300)) : [];
const WAITING = new Set(['dev', 'review', 'nghiem_thu', 'khach_hang', 'khong_ro']);

export function validateExplanation(value: unknown): Explanation {
  const raw = value as Record<string, unknown>;
  const result: Explanation = {
    tom_tat: str(raw?.tom_tat, 300),
    dien_giai: str(raw?.dien_giai, 1500),
    hien_trang: str(raw?.hien_trang, 800),
    viec_con_lai: strList(raw?.viec_con_lai, 5),
    rui_ro: strList(raw?.rui_ro, 3),
    dang_cho: (WAITING.has(String(raw?.dang_cho)) ? raw.dang_cho : 'khong_ro') as Explanation['dang_cho'],
    thuat_ngu: Array.isArray(raw?.thuat_ngu)
      ? (raw.thuat_ngu as Array<Record<string, unknown>>)
          .map((term) => ({ goc: str(term?.goc, 80), vi: str(term?.vi, 160) }))
          .filter((term) => term.goc && term.vi)
          .slice(0, 6)
      : [],
  };
  if (!result.tom_tat || !result.dien_giai || !result.hien_trang) throw new Error('thiếu tom_tat/dien_giai/hien_trang');
  return result;
}

function batches(segments: Segment[]): Segment[][] {
  const out: Segment[][] = [];
  let current: Segment[] = [];
  let size = 0;
  for (const segment of segments) {
    if (current.length && (size + segment.text.length > BATCH_CHARS || current.length >= BATCH_ITEMS)) {
      out.push(current);
      current = [];
      size = 0;
    }
    current.push(segment);
    size += segment.text.length;
  }
  if (current.length) out.push(current);
  return out;
}

type Progress = (step: string) => void;

async function translateSegments(segments: Segment[], progress: Progress): Promise<number> {
  const save = getDb().prepare('INSERT OR REPLACE INTO translations (hash, vi, model, created_at) VALUES (?, ?, ?, ?)');
  let done = 0;
  const all = batches(segments);
  for (const [index, batch] of all.entries()) {
    progress(`Dịch lô ${index + 1}/${all.length} (${segments.length} đoạn)`);
    let pairs: Array<[Segment, string]>;
    try {
      const { value } = await chatJson(TRANSLATE_SYSTEM, JSON.stringify({ segments: batch.map((s) => s.text) }), validateTranslation(batch.length));
      pairs = batch.map((segment, index) => [segment, value[index]]);
    } catch (error) {
      if (batch.length === 1) throw error;
      // Cả lô lỗi (thường do lệch số phần tử) thì dịch lẻ từng đoạn.
      pairs = [];
      for (const segment of batch) {
        const { value } = await chatJson(TRANSLATE_SYSTEM, JSON.stringify({ segments: [segment.text] }), validateTranslation(1));
        pairs.push([segment, value[0]]);
      }
    }
    const now = new Date().toISOString();
    for (const [segment, vi] of pairs) save.run(segment.hash, vi, config.ai.model, now);
    done += pairs.length;
  }
  return done;
}

export interface AiTaskResult {
  issueKey: string;
  translated: number;
  explained: boolean;
}

/** Làm phần còn thiếu của một task. Trả null nếu task không cần làm gì. */
export async function processTask(issueKey: string, progress: Progress = () => {}): Promise<AiTaskResult | null> {
  let doc = loadTaskDoc(issueKey);
  if (!doc) return null;
  // Task cũ (ngoài khoảng sync comment) chưa có comment: lấy trước để bản dịch và diễn giải đủ ngữ cảnh.
  if (!doc.commentsSynced) {
    progress('Lấy comment từ Backlog');
    await syncIssueComments({ id: doc.id, issueKey: doc.issueKey, updatedAt: doc.updatedAt });
    doc = loadTaskDoc(issueKey);
    if (!doc) return null;
  }
  const work = pendingWork(doc);
  if (work.segments.length === 0 && !work.explain) return null;

  const translated = work.segments.length ? await translateSegments(work.segments, progress) : 0;
  if (work.explain) {
    progress('Viết bản diễn giải');
    const { value, latencyMs } = await chatJson(EXPLAIN_SYSTEM, work.explainContent, validateExplanation);
    getDb()
      .prepare(
        `INSERT INTO ai_explain (issue_id, input_hash, result, model, latency_ms, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(issue_id) DO UPDATE SET input_hash = excluded.input_hash, result = excluded.result, model = excluded.model,
           latency_ms = excluded.latency_ms, created_at = excluded.created_at`,
      )
      .run(doc.id, work.explainHash, JSON.stringify(value), config.ai.model, latencyMs, new Date().toISOString());
  }
  return { issueKey, translated, explained: work.explain };
}

const DAY_MS = 86_400_000;

/**
 * Danh sách task theo thứ tự ưu tiên: task Nin vừa mở trên UI, rồi task chưa đóng cập nhật gần đây (mới trước).
 * Bỏ qua task đang bị lùi lại vì lỗi.
 */
export function aiCandidates(): Array<{ id: number; issueKey: string; requested: boolean }> {
  const db = getDb();
  const now = new Date().toISOString();
  const requested = db
    .prepare(
      `SELECT i.id, i.issue_key AS issueKey FROM ai_requests r JOIN issues i ON i.id = r.issue_id
       LEFT JOIN ai_failures f ON f.issue_id = i.id
       WHERE f.issue_id IS NULL OR f.retry_after <= ?
       ORDER BY r.requested_at DESC`,
    )
    .all(now) as Array<{ id: number; issueKey: string }>;
  const auto = config.ai.autoEnabled
    ? (db
        .prepare(
          `SELECT i.id, i.issue_key AS issueKey FROM issues i JOIN projects p ON p.id = i.project_id
           LEFT JOIN ai_failures f ON f.issue_id = i.id
           WHERE p.archived = 0 AND i.is_closed = 0 AND i.updated_at >= ? AND (f.issue_id IS NULL OR f.retry_after <= ?)
           ORDER BY i.updated_at DESC`,
        )
        .all(new Date(Date.now() - config.ai.autoDays * DAY_MS).toISOString(), now) as Array<{ id: number; issueKey: string }>)
    : [];
  const seen = new Set<number>();
  const out: Array<{ id: number; issueKey: string; requested: boolean }> = [];
  for (const row of requested) if (!seen.has(row.id) && seen.add(row.id)) out.push({ ...row, requested: true });
  for (const row of auto) if (!seen.has(row.id) && seen.add(row.id)) out.push({ ...row, requested: false });
  return out;
}

export interface QueueSnapshot {
  total: number;
  pending: Array<{ key: string; requested: boolean; segments: number; explain: boolean }>;
  failures: number;
  computedAt: string;
}

/** Kiểm tra toàn bộ ứng viên để biết còn bao nhiêu task cần AI (worker ghi vào sync_state cho trang AI). */
export function queueSnapshot(): QueueSnapshot {
  const candidates = aiCandidates();
  const pending: QueueSnapshot['pending'] = [];
  for (const candidate of candidates) {
    const doc = loadTaskDoc(candidate.issueKey);
    if (!doc) continue;
    const work = pendingWork(doc);
    const needsComments = !doc.commentsSynced;
    if (work.segments.length || work.explain || needsComments) {
      pending.push({ key: candidate.issueKey, requested: candidate.requested, segments: work.segments.length, explain: work.explain });
    }
  }
  const failures = (getDb().prepare('SELECT COUNT(*) AS n FROM ai_failures').get() as { n: number }).n;
  return { total: candidates.length, pending, failures, computedAt: new Date().toISOString() };
}

export function recordFailure(issueId: number, error: unknown): void {
  const db = getDb();
  const row = db.prepare('SELECT attempts FROM ai_failures WHERE issue_id = ?').get(issueId) as { attempts: number } | undefined;
  const attempts = (row?.attempts ?? 0) + 1;
  // Lùi 10 phút, 20, 40... tối đa 6 giờ.
  const delay = Math.min(10 * 60_000 * 2 ** (attempts - 1), 6 * 3_600_000);
  db.prepare(
    `INSERT INTO ai_failures (issue_id, error, attempts, retry_after) VALUES (?, ?, ?, ?)
     ON CONFLICT(issue_id) DO UPDATE SET error = excluded.error, attempts = excluded.attempts, retry_after = excluded.retry_after`,
  ).run(issueId, error instanceof Error ? error.message : String(error), attempts, new Date(Date.now() + delay).toISOString());
}

export function clearTask(issueId: number): void {
  const db = getDb();
  db.prepare('DELETE FROM ai_failures WHERE issue_id = ?').run(issueId);
  db.prepare('DELETE FROM ai_requests WHERE issue_id = ?').run(issueId);
}
