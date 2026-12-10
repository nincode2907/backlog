'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { ChangeItem } from '@/lib/changes';
import type { LiveStatus, LogEntry } from '@/lib/status';
import { ChangeRow } from './ChangeList';

interface Toast {
  id: number;
  kind: LogEntry['kind'];
  title: string;
  href: string;
  changes: ChangeItem[];
  more: number;
  message: string | null;
}

const TOAST_MS = 9000;
const SHOWN = 3;
// Thay đổi nhỏ (MR chỉ đổi nhãn, task chỉ sửa nội dung) không đủ để bật toast.
const MINOR = new Set(['mr_updated', 'task_updated']);

function toToast(entry: LogEntry): Toast | null {
  const d = entry.detail ?? {};
  if (entry.kind === 'sync') {
    const changes = (d.changes as ChangeItem[] | undefined) ?? [];
    const important = changes.filter((c) => !MINOR.has(c.kind));
    if (important.length === 0) return null;
    return { id: entry.id, kind: 'sync', title: entry.title, href: '/ai', changes: important.slice(0, SHOWN), more: important.length - SHOWN, message: null };
  }
  const base = { id: entry.id, kind: entry.kind, title: entry.title, changes: [], more: 0 };
  if (entry.kind === 'report') return { ...base, href: typeof d.id === 'number' ? `/reports/${d.id}` : '/reports', message: null };
  if (entry.kind === 'ai') return { ...base, href: typeof d.key === 'string' ? `/tasks/${d.key}` : '/ai', message: null };
  return { ...base, href: '/ai', message: typeof d.message === 'string' ? d.message : null };
}

/** Hỏi worker mỗi 10 giây; đồng bộ có gì mới, báo cáo xong hoặc lỗi thì hiện toast và làm mới dữ liệu trang. */
export function Toaster() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const lastId = useRef<number | null>(null);
  const pathname = usePathname();
  const pathRef = useRef(pathname);
  const router = useRouter();
  pathRef.current = pathname;

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const query = lastId.current === null ? '?after=999999999' : `?after=${lastId.current}`;
        const response = await fetch(`/api/status${query}`, { cache: 'no-store' });
        if (!alive || !response.ok) return;
        const status = (await response.json()) as LiveStatus;
        const first = lastId.current === null;
        lastId.current = status.lastLogId;
        if (first) return; // lần đầu chỉ lấy mốc, không báo lại chuyện cũ
        const onAiPage = pathRef.current === '/ai';
        const fresh = [...status.logs]
          .reverse()
          .filter((entry) => entry.kind !== 'ai' || onAiPage)
          .map(toToast)
          .filter((toast): toast is Toast => toast !== null);
        if (fresh.length === 0) return;
        setToasts((current) => [...current, ...fresh].slice(-2));
        for (const toast of fresh) setTimeout(() => setToasts((current) => current.filter((item) => item.id !== toast.id)), TOAST_MS);
        // Dữ liệu đã đổi: tải lại phần server của trang đang xem (giữ nguyên vị trí cuộn).
        if (fresh.some((toast) => toast.kind !== 'error')) router.refresh();
      } catch {
        // bỏ qua, lần sau thử lại
      }
    };
    void poll();
    const timer = setInterval(poll, 10_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [router]);

  if (toasts.length === 0) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast is-${toast.kind}`}>
          <div className="toast-head">
            <Link href={toast.href}>
              <strong>{toast.title}</strong>
            </Link>
            <button type="button" className="toast-close" aria-label="Đóng" onClick={() => setToasts((current) => current.filter((t) => t.id !== toast.id))}>
              ×
            </button>
          </div>
          {toast.changes.length > 0 && (
            <ul className="change-list is-compact">
              {toast.changes.map((item, index) => (
                <ChangeRow key={index} item={item} />
              ))}
            </ul>
          )}
          {toast.more > 0 && (
            <Link href="/ai" className="toast-more">
              và {toast.more} mục khác →
            </Link>
          )}
          {toast.message && <span className="toast-message">{toast.message}</span>}
        </div>
      ))}
    </div>
  );
}
