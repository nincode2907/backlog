// Tiện ích cho route handler (chỉ dùng phía web).

/** Form chỉ được gửi từ chính trang này: so Origin với Host (đúng cả khi chạy sau cổng Docker 16000→3000). */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === request.headers.get('host');
  } catch {
    return false;
  }
}

/** Redirect 303 bằng đường dẫn tương đối, không phụ thuộc host nội bộ của container. */
export const seeOther = (path: string) => new Response(null, { status: 303, headers: { location: path } });
