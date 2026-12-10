'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { ChangeItem } from '@/lib/changes';
import type { LiveStatus, LogEntry } from '@/lib/status';
import { ChangeList } from './ChangeList';

const PHASE_LABEL: Record<string, string> = {
  backlog: 'Đang lấy task từ Backlog',
  comments: 'Đang lấy comment Backlog',
  gitlab: 'Đang lấy MR, pipeline, review từ GitLab',
  links: 'Đang liên kết task với MR',
  idle: 'Chờ lượt đồng bộ tiếp theo',
  stopped: 'Worker đã dừng',
};

const KIND_LABEL: Record<LogEntry['kind'], string> = { sync: 'Đồng bộ', ai: 'AI', report: 'Báo cáo', error: 'Lỗi' };

const clock = (iso: string) => new Date(Date.parse(iso) + 7 * 3_600_000).toISOString().slice(11, 19);
function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} phút ${String(s % 60).padStart(2, '0')} giây` : `${s} giây`;
}

function Bar({ value, busy }: { value?: number; busy?: boolean }) {
  return (
    <div className={`bar-track${busy ? ' is-busy' : ''}`}>
      <span style={busy ? undefined : { width: `${Math.min(100, Math.max(0, (value ?? 0) * 100))}%` }} />
    </div>
  );
}

function LogDetail({ entry }: { entry: LogEntry }) {
  const d = entry.detail ?? {};
  if (entry.kind === 'sync') {
    // Định dạng mới: danh sách thay đổi chi tiết có link.
    const changes = d.changes as ChangeItem[] | undefined;
    if (changes) return changes.length ? <ChangeList items={changes} /> : null;
    // Định dạng cũ (trước khi có chi tiết): chỉ có mã task và mã MR.
    const keys = (d.changedKeys as string[] | undefined) ?? [];
    const mrs = (d.changedMrs as Array<{ ref: string; state: string }> | undefined) ?? [];
    if (!keys.length && !mrs.length) return null;
    return (
      <span className="log-detail">
        {keys.slice(0, 12).map((key) => (
          <Link key={key} href={`/tasks/${key}`} className="mono key">
            {key}
          </Link>
        ))}
        {mrs.slice(0, 8).map((mr) => (
          <span key={mr.ref} className="mono">
            {mr.ref} ({mr.state === 'merged' ? 'merge' : mr.state === 'opened' ? 'mở' : 'đóng'})
          </span>
        ))}
      </span>
    );
  }
  if (entry.kind === 'ai' && typeof d.key === 'string') {
    return (
      <span className="log-detail">
        <Link href={`/tasks/${d.key}`} className="mono key">
          {d.key}
        </Link>
        <span>
          dịch {String(d.translated ?? 0)} đoạn{d.explained ? ', diễn giải' : ''} · {String(d.seconds ?? '?')} giây
        </span>
      </span>
    );
  }
  if (entry.kind === 'report' && typeof d.id === 'number') {
    return (
      <span className="log-detail">
        <Link href={`/reports/${d.id}`}>Xem báo cáo</Link>
      </span>
    );
  }
  if (entry.kind === 'error' && typeof d.message === 'string') return <span className="log-detail is-danger">{d.message}</span>;
  return null;
}

const PAGE_SIZE = 20;

export function AiMonitor({ initial }: { initial: LiveStatus }) {
  const [status, setStatus] = useState(initial);
  const [now, setNow] = useState(() => Date.now());
  // Trang nhật ký: 0 = mới nhất (tự cập nhật); trang sau lấy theo con trỏ id cuối của trang trước.
  const [cursors, setCursors] = useState<number[]>([]);
  const [olderLogs, setOlderLogs] = useState<LogEntry[] | null>(null);
  const page = cursors.length;
  const logs = page === 0 ? status.logs : (olderLogs ?? []);
  const totalPages = Math.max(1, Math.ceil(status.logTotal / PAGE_SIZE));

  const goOlder = async () => {
    const last = logs[logs.length - 1];
    if (!last) return;
    const response = await fetch(`/api/status?before=${last.id}&limit=${PAGE_SIZE}`, { cache: 'no-store' });
    if (!response.ok) return;
    setOlderLogs(((await response.json()) as LiveStatus).logs);
    setCursors([...cursors, last.id]);
  };
  const goNewer = async () => {
    const next = cursors.slice(0, -1);
    setCursors(next);
    if (next.length === 0) return setOlderLogs(null);
    const response = await fetch(`/api/status?before=${next[next.length - 1]}&limit=${PAGE_SIZE}`, { cache: 'no-store' });
    if (response.ok) setOlderLogs(((await response.json()) as LiveStatus).logs);
  };

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const response = await fetch('/api/status', { cache: 'no-store' });
        if (alive && response.ok) setStatus((await response.json()) as LiveStatus);
      } catch {
        // mạng chập chờn: lần sau thử lại
      }
    };
    const pollTimer = setInterval(poll, 3000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      alive = false;
      clearInterval(pollTimer);
      clearInterval(tick);
    };
  }, []);

  const { sync, ai } = status;
  const syncing = sync.phase !== 'idle' && sync.phase !== 'stopped';
  const nextAt = sync.nextAt ? Date.parse(sync.nextAt) : null;
  const finishedAt = sync.finishedAt ? Date.parse(sync.finishedAt) : null;
  const waitShare = nextAt && finishedAt && nextAt > finishedAt ? (now - finishedAt) / (nextAt - finishedAt) : 0;
  const queue = ai.queue;
  const requested = queue?.pending.filter((item) => item.requested) ?? [];
  const autoPending = queue ? queue.pending.length - requested.length : 0;
  const autoTotal = queue ? queue.total - requested.length : 0;
  const done = Math.max(0, autoTotal - autoPending);

  return (
    <>
      <section className="live-grid">
        <div className="live-card">
          <span className="eyebrow">Đồng bộ Backlog + GitLab</span>
          <strong>{PHASE_LABEL[sync.phase] ?? sync.phase}</strong>
          <Bar value={waitShare} busy={syncing} />
          <span className="row-sub">
            {syncing && sync.phaseStartedAt
              ? `Đã chạy ${duration(now - Date.parse(sync.startedAt ?? sync.phaseStartedAt))}`
              : nextAt
                ? now < nextAt
                  ? `Lần tới sau ${duration(nextAt - now)} · mỗi ${Math.round(sync.intervalMs / 60_000)} phút`
                  : 'Sắp chạy…'
                : 'Chưa có lượt đồng bộ nào'}
            {sync.finishedAt ? ` · lần trước xong lúc ${clock(sync.finishedAt)}` : ''}
          </span>
        </div>

        <div className="live-card">
          <span className="eyebrow">AI đang làm</span>
          {ai.current ? (
            <>
              <strong>
                {ai.current.kind === 'report' ? (
                  <Link href={`/reports/${ai.current.key.slice(1)}`}>Báo cáo {ai.current.key}</Link>
                ) : (
                  <Link href={`/tasks/${ai.current.key}`} className="mono">
                    {ai.current.key}
                  </Link>
                )}{' '}
                · {ai.current.step}
              </strong>
              <Bar busy />
              <span className="row-sub">Đã chạy {duration(now - Date.parse(ai.current.startedAt))} · mỗi task thường 20–60 giây</span>
            </>
          ) : (
            <>
              <strong>Đang rảnh</strong>
              <Bar value={1} />
              <span className="row-sub">{queue?.pending.length ? 'Chuẩn bị việc tiếp theo…' : 'Không còn việc trong hàng đợi'}</span>
            </>
          )}
        </div>

        <div className="live-card">
          <span className="eyebrow">Tiến độ tự động (task chưa đóng cập nhật 30 ngày)</span>
          <strong>
            {done}/{autoTotal} task đã có bản dịch và diễn giải
          </strong>
          <Bar value={autoTotal ? done / autoTotal : 1} />
          <span className="row-sub">
            {requested.length ? `${requested.length} task Nin vừa mở được ưu tiên · ` : ''}
            {ai.reportsQueued ? `${ai.reportsQueued} báo cáo đang chờ · ` : ''}
            {queue?.failures ? `${queue.failures} task đang lùi lại vì lỗi` : 'không có task lỗi'}
          </span>
        </div>
      </section>

      {ai.lastError && <p className="notice">Lỗi AI gần nhất: {ai.lastError}</p>}

      <div className="live-columns">
        <section>
          <h2 className="eyebrow section-label">Hàng đợi tiếp theo</h2>
          <ul className="rows compact">
            {(queue?.pending ?? []).slice(0, 20).map((item, index) => (
              <li key={item.key} className={`row queue-row${ai.current?.key === item.key ? ' is-running' : ''}`}>
                <span className="mono is-muted">{index + 1}</span>
                <Link href={`/tasks/${item.key}`} className="mono key">
                  {item.key}
                </Link>
                <span className="row-sub">
                  {[item.segments ? `dịch ${item.segments} đoạn` : '', item.explain ? 'diễn giải' : ''].filter(Boolean).join(' + ') || 'lấy comment'}
                </span>
                {item.requested && <span className="mr-chip mr-open">Nin mở</span>}
              </li>
            ))}
          </ul>
          {!queue?.pending.length && <p className="empty">Hàng đợi trống.</p>}
          {(queue?.pending.length ?? 0) > 20 && <p className="hint">Còn {queue!.pending.length - 20} task nữa.</p>}
        </section>

        <section>
          <div className="section-head">
            <h2 className="eyebrow">Nhật ký · {status.logTotal} dòng</h2>
            <span className="section-tools pager-inline">
              <button type="button" className="link-button" disabled={page === 0} onClick={goNewer}>
                ← Mới hơn
              </button>
              <span className="is-muted">
                Trang {page + 1}/{totalPages}
              </span>
              <button type="button" className="link-button" disabled={page + 1 >= totalPages} onClick={goOlder}>
                Cũ hơn →
              </button>
            </span>
          </div>
          <ul className="log-list">
            {logs.map((entry) => (
              <li key={entry.id} className={`log-item is-${entry.kind}`}>
                <span className="mono is-muted">{clock(entry.at)}</span>
                <span className={`mr-chip log-${entry.kind}`}>{KIND_LABEL[entry.kind]}</span>
                <span className="log-main">
                  <span>{entry.title}</span>
                  <LogDetail entry={entry} />
                </span>
              </li>
            ))}
          </ul>
          {logs.length === 0 && <p className="empty">Chưa có nhật ký.</p>}
        </section>
      </div>
    </>
  );
}
