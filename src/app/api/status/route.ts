import { getLiveStatus } from '@/lib/status';

// Trạng thái worker cho trang AI và toast.
// ?after=<id>: chỉ log mới hơn (toast). ?before=<id>: log cũ hơn (phân trang nhật ký, 20 dòng mỗi trang).
export function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const num = (name: string) => (params.has(name) ? Number(params.get(name)) || 0 : undefined);
  const limit = Math.min(Math.max(num('limit') ?? 20, 1), 100);
  return Response.json(getLiveStatus(num('after'), limit, num('before')), { headers: { 'cache-control': 'no-store' } });
}
