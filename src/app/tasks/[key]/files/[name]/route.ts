import { getAttachmentFile } from '@/lib/attachments';

// Ảnh/tệp đính kèm của task. Ảnh hiển thị trực tiếp; loại khác (kể cả SVG/HTML) chỉ cho tải về để tránh chạy script.
export async function GET(_request: Request, { params }: { params: Promise<{ key: string; name: string }> }) {
  const { key, name } = await params;
  try {
    const file = await getAttachmentFile(decodeURIComponent(key).toUpperCase(), decodeURIComponent(name));
    if (!file) return new Response('Không tìm thấy tệp đính kèm', { status: 404 });
    return new Response(new Uint8Array(file.body), {
      headers: {
        'content-type': file.contentType,
        'content-disposition': `${file.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, max-age=86400',
      },
    });
  } catch {
    return new Response('Không lấy được tệp từ Backlog', { status: 502 });
  }
}
