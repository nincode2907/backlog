import { seeOther, sameOrigin } from '@/lib/http';
import { getProjectStats } from '@/lib/queries';
import { createReport, listAssignees, resolveRange, type ScopeType } from '@/lib/report';

// Chỉ nhận form gửi từ chính trang này (chặn trang web khác gửi hộ để tốn lượt AI).
export async function POST(request: Request) {
  if (!sameOrigin(request)) return new Response('Forbidden', { status: 403 });
  const form = await request.formData();
  const scope = String(form.get('scope') ?? 'all');
  const range = resolveRange(String(form.get('range') ?? '7'), form.get('from') as string | null, form.get('to') as string | null);
  const back = (error: string) => seeOther(`/reports?error=${encodeURIComponent(error)}`);
  if (!range) return back('Khoảng thời gian không hợp lệ: chọn đủ ngày bắt đầu và kết thúc, ngày bắt đầu không sau ngày kết thúc.');

  let type: ScopeType = 'all';
  let value: string | null = null;
  if (scope.startsWith('project:')) {
    type = 'project';
    value = scope.slice('project:'.length);
    if (!getProjectStats(value)) return back('Không tìm thấy dự án.');
  } else if (scope.startsWith('person:')) {
    type = 'person';
    value = scope.slice('person:'.length);
    if (!listAssignees().includes(value)) return back('Không tìm thấy thành viên.');
  }
  const id = createReport(type, value, range.from, range.to);
  return seeOther(`/reports/${id}`);
}
