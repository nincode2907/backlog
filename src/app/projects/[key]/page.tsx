import Link from 'next/link';
import { notFound } from 'next/navigation';
import { MrChips } from '@/components/Attention';
import { Pills, StatCard, StatusBadge, type Pill } from '@/components/Pills';
import { config } from '@/lib/config';
import { formatDate, todayVN } from '@/lib/format';
import { CLOSED_FILTER, GROUP_LABEL, PAGE_SIZE, getProjectStats, listIssues } from '@/lib/queries';

interface Search {
  status?: string;
  q?: string;
  page?: string;
  old?: string;
}

export async function generateMetadata({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const project = getProjectStats(decodeURIComponent(key));
  return { title: project ? `${project.projectKey} · ${project.name}` : 'Không tìm thấy dự án' };
}

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<Search> }) {
  const { key } = await params;
  const search = await searchParams;
  const project = getProjectStats(decodeURIComponent(key));
  if (!project) notFound();

  const page = Math.max(1, Number(search.page) || 1);
  const includeStale = search.old === '1';
  const { rows: issues, total } = listIssues(project.id, { status: search.status, q: search.q, page, includeStale });
  const today = todayVN();
  const base = `/projects/${project.projectKey}`;
  const hrefWith = (patch: Partial<Search>) => {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries({ ...search, page: undefined, ...patch })) if (value) query.set(name, value);
    const text = query.toString();
    return text ? `${base}?${text}` : base;
  };
  const pills: Pill[] = [
    { label: 'Chưa đóng', count: project.open, href: hrefWith({ status: undefined }), active: !search.status },
    ...project.statuses.map((item) => ({
      label: item.group === 'other' ? item.name : `${GROUP_LABEL[item.group]} · ${item.name}`,
      count: item.count,
      color: item.color,
      href: hrefWith({ status: item.name }),
      active: search.status === item.name,
    })),
    { label: 'Đã đóng', count: project.closed, href: hrefWith({ status: CLOSED_FILTER }), active: search.status === CLOSED_FILTER },
  ];
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <>
      <header className="page-head">
        <div className="page-head-top">
          <span className="chip">Dự án</span>
          <span className="eyebrow mono">{project.projectKey}</span>
        </div>
        <h1>{project.name}</h1>
        <Pills pills={pills} />
      </header>

      <section className="stats">
        <StatCard label="Đang làm" value={project.doing} hint="処理中" />
        <StatCard label="Chờ nghiệm thu" value={project.review} hint="処理済み" />
        <StatCard label="Quá hạn" value={project.overdue} tone="danger" />
        <StatCard label="Tồn đọng cũ" value={project.stale} hint={`Không cập nhật quá ${config.rules.staleDays} ngày`} />
      </section>

      <div className="section-head">
        <form className="toolbar" action={base}>
          {search.status && <input type="hidden" name="status" value={search.status} />}
          {includeStale && <input type="hidden" name="old" value="1" />}
          <input className="search" type="search" name="q" defaultValue={search.q ?? ''} placeholder="Tìm mã hoặc tiêu đề..." aria-label="Tìm task" />
        </form>
        <span className="section-tools">
          <span className="is-muted">{total} task</span>
          {search.status !== CLOSED_FILTER && (
            <Link href={hrefWith({ old: includeStale ? undefined : '1' })}>{includeStale ? 'Ẩn tồn đọng cũ' : 'Gồm tồn đọng cũ'}</Link>
          )}
        </span>
      </div>

      <ul className="rows">
        {issues.map((issue) => {
          const overdue = !issue.isClosed && issue.dueDate !== null && issue.dueDate < today;
          return (
            <li key={issue.id} className="row issue-row" data-track={issue.issueKey}>
              <Link className="mono key" href={`/tasks/${issue.issueKey}`}>
                {issue.issueKey}
              </Link>
              <span className="row-main">
                <Link className="row-title" href={`/tasks/${issue.issueKey}`} title={issue.summary}>
                  {issue.summary}
                </Link>
                <span className="row-sub">
                  {issue.assigneeName ?? 'Chưa gán'}
                  {issue.issueType ? ` · ${issue.issueType}` : ''}
                  {issue.priority ? ` · ${issue.priority}` : ''}
                  {issue.dueDate && <span className={overdue ? 'is-danger' : undefined}> · Hạn {formatDate(issue.dueDate)}</span>}
                </span>
              </span>
              <MrChips mrs={issue.mrs} />
              <StatusBadge name={issue.statusName} color={issue.statusColor} label={issue.group === 'other' ? issue.statusName : GROUP_LABEL[issue.group]} />
            </li>
          );
        })}
      </ul>
      {issues.length === 0 && <p className="empty">Không có task nào.</p>}
      {pages > 1 && (
        <nav className="pager">
          {page > 1 && <Link href={hrefWith({ page: String(page - 1) })}>← Trước</Link>}
          <span className="is-muted">
            Trang {page}/{pages}
          </span>
          {page < pages && <Link href={hrefWith({ page: String(page + 1) })}>Sau →</Link>}
        </nav>
      )}
    </>
  );
}
