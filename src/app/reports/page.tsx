import Link from 'next/link';
import { formatDate, formatDateTime } from '@/lib/format';
import { listProjectStats } from '@/lib/queries';
import { RANGE_OPTIONS, listAssignees, listReports, resolveRange } from '@/lib/report';

export const metadata = { title: 'Báo cáo' };

const STATUS_LABEL: Record<string, string> = {
  queued: 'Đang chờ AI',
  running: 'AI đang viết',
  done: 'Xong',
  error: 'Chỉ có số liệu (AI lỗi)',
};

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const projects = listProjectStats();
  const people = listAssignees();
  const reports = listReports();
  const week = resolveRange('7')!;

  return (
    <>
      <header className="page-head">
        <div className="page-head-top">
          <span className="chip">Báo cáo</span>
          <span className="eyebrow">Số liệu do hệ thống tính · nhận định do AI viết</span>
        </div>
        <h1>Báo cáo tình hình</h1>
        <p className="lede">Chọn phạm vi và khoảng thời gian. Worker viết báo cáo ở nền, thường mất 30–90 giây. Báo cáo xuất được ra file markdown.</p>
      </header>

      {error && <p className="notice">{error}</p>}

      <form className="report-form" method="post" action="/reports/create">
        <label>
          <span className="eyebrow">Phạm vi</span>
          <select name="scope" defaultValue="all">
            <option value="all">Tất cả dự án</option>
            <optgroup label="Dự án">
              {projects.map((project) => (
                <option key={project.projectKey} value={`project:${project.projectKey}`}>
                  {project.projectKey} · {project.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="Thành viên">
              {people.map((name) => (
                <option key={name} value={`person:${name}`}>
                  {name}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <label>
          <span className="eyebrow">Khoảng thời gian</span>
          <select name="range" defaultValue="7">
            {RANGE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="eyebrow">Từ ngày</span>
          <input type="date" name="from" defaultValue={week.from} />
        </label>
        <label>
          <span className="eyebrow">Đến ngày</span>
          <input type="date" name="to" defaultValue={week.to} />
        </label>
        <button type="submit">Tạo báo cáo</button>
        <p className="hint">Ô ngày chỉ dùng khi chọn &quot;Tự chọn ngày&quot;.</p>
      </form>

      <h2 className="eyebrow section-label">Báo cáo đã tạo</h2>
      <ul className="rows">
        {reports.map((report) => (
          <li key={report.id}>
            <Link href={`/reports/${report.id}`} className="row report-row" data-track={`report:${report.id}`}>
              <span className="mono key">#{report.id}</span>
              <span className="row-main">
                <span className="row-title">{report.label}</span>
                <span className="row-sub">
                  {formatDate(report.dateFrom)} – {formatDate(report.dateTo)} · tạo {formatDateTime(report.createdAt)}
                </span>
              </span>
              <span className={`mr-chip report-${report.status}`}>{STATUS_LABEL[report.status]}</span>
            </Link>
          </li>
        ))}
      </ul>
      {reports.length === 0 && <p className="empty">Chưa có báo cáo nào.</p>}
    </>
  );
}
