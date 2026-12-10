import { getState } from './db.ts';

// Cache trong bộ nhớ cho các truy vấn nặng của web (tổng quan, cần chú ý, hoạt động).
// Dữ liệu chỉ đổi khi worker đồng bộ xong hoặc AI xong một task, nên khóa phiên bản = mốc đó.
// Phiên bản đổi: trả ngay kết quả cũ và tính lại ở lượt sau của event loop (stale-while-revalidate),
// để người xem không phải chờ; lần đầu (chưa có gì) thì tính luôn.

interface Entry {
  version: string;
  value: unknown;
  refreshing: boolean;
}

const store = ((globalThis as typeof globalThis & { __backlogLocalCache?: Map<string, Entry> }).__backlogLocalCache ??= new Map());

export type VersionSource = 'sync' | 'sync+ai';

function currentVersion(source: VersionSource): string {
  const sync = getState('sync_finished_at') ?? '';
  return source === 'sync' ? sync : `${sync}|${getState('ai_last_ok_at') ?? ''}`;
}

export function cached<T>(key: string, source: VersionSource, compute: () => T): T {
  const version = currentVersion(source);
  const entry = store.get(key);
  if (!entry) {
    const value = compute();
    store.set(key, { version, value, refreshing: false });
    return value;
  }
  if (entry.version !== version && !entry.refreshing) {
    entry.refreshing = true;
    setImmediate(() => {
      try {
        store.set(key, { version, value: compute(), refreshing: false });
      } catch {
        entry.refreshing = false;
      }
    });
  }
  return entry.value as T;
}
