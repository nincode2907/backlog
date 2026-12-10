import Link from 'next/link';
import { AttentionRow } from '@/components/Attention';
import { Pills, StatCard, type Pill } from '@/components/Pills';
import { config } from '@/lib/config';
import { formatDateTime } from '@/lib/format';
import { ATTENTION_META, countOpenMrs, getSyncInfo, listAttention, listPeople, listProjectStats, type AttentionType } from '@/lib/queries';

export const metadata = { title: { absolute: 'Tổng quan · Backlog Local' } };

const TYPES = Object.keys(ATTENTION_META) as AttentionType[];
const LIST_LIMIT = 200;

interface Search {
  a?: string;
  p?: string;
  old?: string;
}

// Giữ các tham số lọc khác khi đổi một tham số.
function hrefWith(current: Search, patch: Partial<Search>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...current, ...patch })) if (value) params.set(key, value);
  const query = params.toString();
  return query ? `/?${query}` : '/';
}

export default async function OverviewPage({ searchParams }: { searchParams: Promise<Search> }) {
  const search = await searchParams;
  const includeStale = search.old === '1';
  const type = TYPES.find((item) => item === search.a);
  const person = search.p || undefined;

  const projects = listProjectStats();
  const sync = getSyncInfo();
  const all = listAttention(includeStale);
  const people = listPeople(all);
  const forPerson = person ? all.filter((item) => item.person === person) : all;
  const visible = type ? forPerson.filter((item) => item.type === type) : forPerson;
  const total = (pick: (project: (typeof projects)[number]) => number) => projects.reduce((sum, project) => sum + pick(project), 0);

  const pills: Pill[] = [
    { label: 'Tất cả', count: forPerson.length, href: hrefWith(search, { a: undefined }), active: !type },
    ...TYPES.map((key) => ({
      label: ATTENTION_META[key].label,
      count: forPerson.filter((item) => item.type === key).length,
      href: hrefWith(search, { a: key }),
      active: type === key,
      tone: ATTENTION_META[key].tone,
    })),
  ];
  const errors = [
    sync.backlog.lastError && `Backlog: ${sync.backlog.lastError}`,
    sync.comments.lastError && `Comment: ${sync.comments.lastError}`,
    sync.gitlab.lastError && `GitLab: ${sync.gitlab.lastError}`,
  ].filter(Boolean);

  return (
    <>
      <header className="page-head">
        <div className="page-head-top">
          <span className="chip">Tổng quan</span>
          <span className="eyebrow">
            Backlog {sync.backlog.lastOkAt ? formatDateTime(sync.backlog.lastOkAt) : 'chưa đồng bộ'} · GitLab{' '}
            {sync.gitlab.lastOkAt ? formatDateTime(sync.gitlab.lastOkAt) : 'chưa đồng bộ'}
          </span>
        </div>
        <h1>Tình hình các dự án</h1>
        <p className="lede">
          {projects.length} dự án · {total((project) => project.open)} task chưa đóng
          {!includeStale && `, trong đó ${total((project) => project.stale)} task tồn đọng cũ (không cập nhật quá ${config.rules.staleDays} ngày) đang ẩn`}
        </p>
        <Pills pills={pills} />
      </header>

      {errors.map((error) => (
        <p key={error} className="notice">
          Lần đồng bộ gần nhất có lỗi. {error}
        </p>
      ))}

      <section className="stats">
        <StatCard label="Đang làm" value={total((project) => project.doing)} hint="処理中" />
        <StatCard label="Chờ nghiệm thu" value={total((project) => project.review)} hint="処理済み" />
        <StatCard label="MR đang mở" value={countOpenMrs()} hint="GitLab" />
        <StatCard label="Cần chú ý" value={all.length} tone="danger" hint={person ? `${forPerson.length} của ${person}` : undefined} />
      </section>

      <div className="section-head">
        <h2 className="eyebrow">
          Cần chú ý{type ? ` · ${ATTENTION_META[type].label}` : ''}
          {person ? ` · ${person}` : ''}
        </h2>
        <span className="section-tools">
          {person && <Link href={hrefWith(search, { p: undefined })}>Bỏ lọc người</Link>}
          <Link href={hrefWith(search, { old: includeStale ? undefined : '1' })}>
            {includeStale ? 'Ẩn tồn đọng cũ' : 'Gồm tồn đọng cũ'}
          </Link>
        </span>
      </div>

      {type ? (
        <>
          <p className="hint">{ATTENTION_META[type].hint}</p>
          <ul className="rows">
            {visible.slice(0, LIST_LIMIT).map((item, index) => (
              <AttentionRow key={`${item.type}-${item.issueKey ?? ''}-${index}`} item={item} backlogUrl={config.backlog.spaceUrl} />
            ))}
          </ul>
          {visible.length === 0 && <p className="empty">Không có mục nào.</p>}
          {visible.length > LIST_LIMIT && <p className="empty">Đang hiện {LIST_LIMIT} mục lâu nhất trên tổng {visible.length}.</p>}
        </>
      ) : (
        <div className="cards">
          {TYPES.map((key) => {
            const list = forPerson.filter((item) => item.type === key);
            return (
              <Link key={key} href={hrefWith(search, { a: key })} className={`card tone-${ATTENTION_META[key].tone}`} data-track={`attn:${key}`}>
                <span className="card-head">
                  <span className={`dot dot-${ATTENTION_META[key].tone}`} />
                  <span className="card-title">{ATTENTION_META[key].label}</span>
                  <strong>{list.length}</strong>
                </span>
                <span className="card-hint">{ATTENTION_META[key].hint}</span>
                <span className="card-sample">
                  {list.slice(0, 3).map((item, index) => (
                    <span key={index} className="card-sample-row">
                      <span className="mono key">{item.issueKey ?? item.mrs[0]?.ref}</span> {item.title}
                    </span>
                  ))}
                </span>
              </Link>
            );
          })}
        </div>
      )}

      <h2 className="eyebrow section-label">Thành viên</h2>
      <div className="table-wrap">
        <table className="people">
          <thead>
            <tr>
              <th>Người được giao</th>
              <th>Đang làm</th>
              <th>Chờ nghiệm thu</th>
              <th>Chưa làm</th>
              <th title="MR đang mở của các task được giao">MR mở</th>
              <th>Cần chú ý</th>
            </tr>
          </thead>
          <tbody>
            {people.map((row) => (
              <tr key={row.name} className={person === row.name ? 'is-active' : undefined} data-track={`person:${row.name}`}>
                <td>
                  <Link href={hrefWith(search, { p: person === row.name ? undefined : row.name })}>{row.name}</Link>
                </td>
                <td>{row.doing || '·'}</td>
                <td>{row.review || '·'}</td>
                <td>{row.todo || '·'}</td>
                <td>{row.openMrs || '·'}</td>
                <td className={row.attention ? 'is-danger' : undefined}>{row.attention || '·'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 className="eyebrow section-label">Dự án</h2>
      <ul className="rows">
        {projects.map((project) => (
          <li key={project.id}>
            <Link href={`/projects/${project.projectKey}`} className="row project-row" data-track={`project:${project.projectKey}`}>
              <span className="mono key">{project.projectKey}</span>
              <span className="row-main">
                <span className="row-title">{project.name}</span>
                <span className="bar" aria-hidden>
                  {project.statuses.map((status) => (
                    <span key={status.name} style={{ flex: status.count, background: status.color }} title={`${status.name}: ${status.count}`} />
                  ))}
                </span>
              </span>
              <span className="row-figures">
                <span>{project.doing} đang làm</span>
                <span>{project.review} chờ nghiệm thu</span>
                {project.overdue > 0 && <span className="is-danger">{project.overdue} quá hạn</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {projects.length === 0 && <p className="empty">Chưa có dữ liệu. Điền BACKLOG_API_KEY vào .env rồi chạy worker để đồng bộ.</p>}
    </>
  );
}
