import Link from 'next/link';
import { Pills, type Pill } from '@/components/Pills';
import { KIND_LABEL, KIND_ORDER, PERIODS, collectEvents, periodRange, summarize, type EventKind, type PeriodKey } from '@/lib/activity';
import { formatDate } from '@/lib/format';

export const metadata = { title: 'Hoạt động' };

const FEED_LIMIT = 300;
// Cột chi tiết trong bảng theo người (bỏ các loại hiếm để bảng gọn).
const PERSON_KINDS: EventKind[] = ['comment', 'started', 'review', 'closed', 'bounced', 'assign', 'created', 'mr_opened', 'mr_merged'];

interface Search {
  p?: string;
  who?: string;
  kind?: string;
}

const time = (iso: string) => new Date(Date.parse(iso) + 7 * 3_600_000).toISOString().slice(11, 16);
const day = (iso: string) => new Date(Date.parse(iso) + 7 * 3_600_000).toISOString().slice(0, 10);

export default async function ActivityPage({ searchParams }: { searchParams: Promise<Search> }) {
  const search = await searchParams;
  const period: PeriodKey = PERIODS.find((p) => p.key === search.p)?.key ?? 'today';
  const kind = KIND_ORDER.find((k) => k === search.kind);
  const who = search.who || undefined;
  const href = (patch: Partial<Search>) => {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries({ ...search, ...patch })) if (value) query.set(name, value);
    const text = query.toString();
    return text ? `/activity?${text}` : '/activity';
  };

  const events = collectEvents();
  const summary = summarize(events, period);
  const range = periodRange(period);
  const feed = events.filter(
    (event) => event.at >= range.start && event.at < range.end && (!who || `${event.source}:${event.who}` === who) && (!kind || event.kind === kind),
  );
  const pills: Pill[] = PERIODS.map((p) => ({
    label: p.label,
    count: events.filter((event) => {
      const r = periodRange(p.key);
      return event.at >= r.start && event.at < r.end;
    }).length,
    href: href({ p: p.key === 'today' ? undefined : p.key }),
    active: period === p.key,
  }));
  const [whoSource, whoName] = who ? [who.split(':')[0], who.slice(who.indexOf(':') + 1)] : [null, null];

  // Nhóm dòng sự kiện theo ngày.
  const days: Array<{ day: string; items: typeof feed }> = [];
  for (const event of feed.slice(0, FEED_LIMIT)) {
    const d = day(event.at);
    if (days[days.length - 1]?.day !== d) days.push({ day: d, items: [] });
    days[days.length - 1].items.push(event);
  }

  return (
    <>
      <header className="page-head">
        <div className="page-head-top">
          <span className="chip">Hoạt động</span>
          <span className="eyebrow">Từ lịch sử Backlog và GitLab · giờ Việt Nam</span>
        </div>
        <h1>Ai làm gì, việc gì xảy ra</h1>
        <p className="lede">Đếm từ comment, đổi trạng thái, giao việc, task mới trên Backlog và MR trên GitLab.</p>
        <Pills pills={pills} />
      </header>

      <h2 className="eyebrow section-label">Tổng hợp theo loại việc</h2>
      <div className="table-wrap">
        <table className="people stats-table">
          <thead>
            <tr>
              <th>Loại</th>
              {PERIODS.map((p) => (
                <th key={p.key} className={p.key === period ? 'is-selected' : undefined}>
                  {p.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {KIND_ORDER.filter((k) => summary.byKind[k]['30d'] > 0).map((k) => (
              <tr key={k} className={kind === k ? 'is-active' : undefined} data-track={`kind:${k}`}>
                <td>
                  <Link href={href({ kind: kind === k ? undefined : k })}>{KIND_LABEL[k]}</Link>
                </td>
                {PERIODS.map((p) => (
                  <td key={p.key} className={p.key === period ? 'is-selected' : undefined}>
                    {summary.byKind[k][p.key] || '·'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 className="eyebrow section-label">Theo người · {PERIODS.find((p) => p.key === period)!.label}</h2>
      <div className="table-wrap">
        <table className="people stats-table">
          <thead>
            <tr>
              <th>Người</th>
              {PERSON_KINDS.map((k) => (
                <th key={k}>{KIND_LABEL[k]}</th>
              ))}
              <th className="is-selected">Tổng</th>
              <th>30 ngày</th>
            </tr>
          </thead>
          <tbody>
            {summary.people
              .filter((person) => person.total[period] > 0 || `${person.source}:${person.who}` === who)
              .map((person) => {
                const id = `${person.source}:${person.who}`;
                return (
                  <tr key={id} className={who === id ? 'is-active' : undefined} data-track={`who:${id}`}>
                    <td>
                      <Link href={href({ who: who === id ? undefined : id })}>{person.who}</Link>
                      {person.source === 'gitlab' && <span className="mr-chip mr-merged source-tag">GitLab</span>}
                    </td>
                    {PERSON_KINDS.map((k) => (
                      <td key={k}>{person.kinds[k] || '·'}</td>
                    ))}
                    <td className="is-selected">
                      <strong>{person.total[period]}</strong>
                    </td>
                    <td className="is-muted">{person.total['30d']}</td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
      {summary.people.every((person) => person.total[period] === 0) && <p className="empty">Chưa có hoạt động nào trong khoảng này.</p>}

      <div className="section-head">
        <h2 className="eyebrow">
          Dòng sự kiện{kind ? ` · ${KIND_LABEL[kind]}` : ''}
          {whoName ? ` · ${whoName}${whoSource === 'gitlab' ? ' (GitLab)' : ''}` : ''} · {feed.length}
        </h2>
        <span className="section-tools">
          {(who || kind) && <Link href={href({ who: undefined, kind: undefined })}>Bỏ lọc</Link>}
        </span>
      </div>
      {days.map((group) => (
        <section key={group.day} className="feed-day">
          <h3 className="eyebrow feed-date">{formatDate(group.day)}</h3>
          <ul className="feed">
            {group.items.map((event, index) => (
              <li key={`${event.at}-${index}`} className={`feed-item kind-${event.kind}`} data-track={event.issueKey ?? undefined}>
                <span className="mono is-muted">{time(event.at)}</span>
                <span className={`mr-chip ev-${event.kind}`}>{KIND_LABEL[event.kind]}</span>
                <span className="feed-main">
                  <span className="feed-head">
                    <strong>{event.who}</strong>
                    {event.issueKey && (
                      <Link href={`/tasks/${event.issueKey}`} className="mono key">
                        {event.issueKey}
                      </Link>
                    )}
                    {event.title && <span className="feed-title">{event.title}</span>}
                  </span>
                  {event.detail &&
                    (event.url ? (
                      <a href={event.url} target="_blank" rel="noreferrer" className="row-sub">
                        {event.detail} ↗
                      </a>
                    ) : (
                      <span className="row-sub">{event.detail}</span>
                    ))}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {feed.length > FEED_LIMIT && <p className="hint">Đang hiện {FEED_LIMIT} sự kiện mới nhất trên tổng {feed.length}. Lọc theo người hoặc loại để xem hết.</p>}
      {feed.length === 0 && <p className="empty">Không có sự kiện nào.</p>}
    </>
  );
}
