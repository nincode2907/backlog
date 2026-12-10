import { getDb, getState } from './db.ts';

// Trạng thái trực tiếp của worker cho trang AI và toast. Chỉ đọc DB, rẻ để gọi mỗi vài giây.

export interface LogEntry {
  id: number;
  at: string;
  kind: 'sync' | 'ai' | 'report' | 'error';
  title: string;
  detail: Record<string, unknown> | null;
}

export interface LiveStatus {
  now: string;
  sync: { phase: string; phaseStartedAt: string | null; startedAt: string | null; finishedAt: string | null; nextAt: string | null; intervalMs: number };
  ai: {
    current: { kind: 'task' | 'report'; key: string; step: string; startedAt: string } | null;
    queue: { total: number; pending: Array<{ key: string; requested: boolean; segments: number; explain: boolean }>; failures: number; computedAt: string } | null;
    reportsQueued: number;
    lastError: string | null;
  };
  lastLogId: number;
  logTotal: number;
  logs: LogEntry[];
}

const parse = <T>(text: string | null): T | null => {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};

/**
 * after: chỉ lấy log có id lớn hơn (toast). before: lấy log cũ hơn id này (phân trang nhật ký).
 * Không truyền cả hai thì lấy `limit` log gần nhất.
 */
export function getLiveStatus(after?: number, limit = 20, before?: number): LiveStatus {
  const db = getDb();
  const phase = parse<{ phase: string; startedAt: string }>(getState('sync_phase'));
  const rows = (
    after !== undefined
      ? db.prepare('SELECT id, at, kind, title, detail FROM activity_log WHERE id > ? ORDER BY id DESC LIMIT ?').all(after, limit)
      : before !== undefined
        ? db.prepare('SELECT id, at, kind, title, detail FROM activity_log WHERE id < ? ORDER BY id DESC LIMIT ?').all(before, limit)
        : db.prepare('SELECT id, at, kind, title, detail FROM activity_log ORDER BY id DESC LIMIT ?').all(limit)
  ) as Array<Omit<LogEntry, 'detail'> & { detail: string | null }>;
  const lastLogId = (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM activity_log').get() as { id: number }).id;
  return {
    now: new Date().toISOString(),
    sync: {
      phase: phase?.phase ?? 'idle',
      phaseStartedAt: phase?.startedAt ?? null,
      startedAt: getState('sync_started_at'),
      finishedAt: getState('sync_finished_at'),
      nextAt: getState('sync_next_at'),
      intervalMs: Number(getState('sync_interval_ms')) || 300_000,
    },
    ai: {
      current: parse(getState('ai_current')),
      queue: parse(getState('ai_queue')),
      reportsQueued: (db.prepare("SELECT COUNT(*) AS n FROM reports WHERE status IN ('queued', 'running')").get() as { n: number }).n,
      lastError: getState('ai_last_error') || null,
    },
    lastLogId,
    logTotal: (db.prepare('SELECT COUNT(*) AS n FROM activity_log').get() as { n: number }).n,
    logs: rows.map((row) => ({ ...row, detail: parse<Record<string, unknown>>(row.detail) })),
  };
}
