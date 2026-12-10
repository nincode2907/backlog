import { seeOther, sameOrigin } from '@/lib/http';
import { getReport, retryReport } from '@/lib/report';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(request)) return new Response('Forbidden', { status: 403 });
  const id = Number((await params).id);
  if (!getReport(id)) return new Response('Không tìm thấy báo cáo', { status: 404 });
  retryReport(id);
  return seeOther(`/reports/${id}`);
}
