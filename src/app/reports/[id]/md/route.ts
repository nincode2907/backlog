import { NextResponse } from 'next/server';
import { getReport } from '@/lib/report';

// Tải báo cáo dạng file markdown.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const report = getReport(Number((await params).id));
  if (!report?.markdown) return new NextResponse('Báo cáo chưa có nội dung', { status: 404 });
  const slug = report.label
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
  const filename = `bao-cao-${slug || 'tinh-hinh'}-${report.dateFrom}-${report.dateTo}.md`;
  return new NextResponse(report.markdown, {
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}"`,
    },
  });
}
