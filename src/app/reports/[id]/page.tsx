import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '@/components/AutoRefresh';
import { Markdown } from '@/components/Markdown';
import { formatDate, formatDateTime } from '@/lib/format';
import { getReport } from '@/lib/report';

const STATUS_LABEL: Record<string, string> = {
  queued: 'Đang chờ AI',
  running: 'AI đang viết',
  done: 'Xong',
  error: 'Chỉ có số liệu (AI lỗi)',
};

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const report = getReport(Number((await params).id));
  return { title: report ? `Báo cáo #${report.id} · ${report.label}` : 'Không tìm thấy báo cáo' };
}

export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const report = getReport(Number((await params).id));
  if (!report) notFound();
  const pending = report.status === 'queued' || report.status === 'running';

  return (
    <>
      {pending && <AutoRefresh seconds={5} />}
      <header className="page-head">
        <div className="page-head-top">
          <Link href="/reports" className="chip">
            ← Báo cáo
          </Link>
          <span className="eyebrow">
            #{report.id} · {STATUS_LABEL[report.status]}
            {report.finishedAt ? ` · ${formatDateTime(report.finishedAt)}` : ''}
          </span>
        </div>
        <h1>{report.label}</h1>
        <p className="lede">
          Kỳ {formatDate(report.dateFrom)} – {formatDate(report.dateTo)}
          {report.model ? ` · nhận định bởi ${report.model}` : ''}
        </p>
        <div className="actions">
          {report.markdown && (
            <a className="button" href={`/reports/${report.id}/md`}>
              Tải markdown
            </a>
          )}
          {!pending && (
            <form method="post" action={`/reports/${report.id}/retry`}>
              <button type="submit" className="button is-ghost">
                Tạo lại với số liệu mới
              </button>
            </form>
          )}
        </div>
      </header>

      {pending && <p className="notice is-info">AI đang viết phần nhận định. Trang tự cập nhật, thường mất 30–90 giây.</p>}
      {report.status === 'error' && <p className="notice">AI chưa viết được nhận định ({report.error}). Phần số liệu bên dưới vẫn dùng được.</p>}
      {report.markdown && (
        <article className="report-body">
          <Markdown text={report.markdown} />
        </article>
      )}
    </>
  );
}
