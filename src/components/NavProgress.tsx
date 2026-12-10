'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

// Bấm link nội bộ là thanh tiến trình chạy ngay ở đầu trang và nội dung cũ mờ đi,
// tới khi trang mới hiển thị (đường dẫn đổi). Tránh cảm giác bấm mà không có gì xảy ra.
export function NavProgress() {
  const pathname = usePathname();
  const search = useSearchParams();
  const [active, setActive] = useState(false);

  useEffect(() => {
    // Pha capture: chạy trước Link của Next (Link gọi preventDefault nên không thể dựa vào defaultPrevented).
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest('a');
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      const url = new URL(anchor.href, location.href);
      if (url.origin !== location.origin || url.pathname.startsWith('/api/') || /\/(md|files)\//.test(url.pathname)) return;
      if (url.pathname === location.pathname && url.search === location.search) return;
      setActive(true);
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  // Trang mới đã hiển thị: tắt thanh tiến trình.
  useEffect(() => setActive(false), [pathname, search]);

  // Phòng trường hợp điều hướng bị hủy: tự tắt sau 20 giây.
  useEffect(() => {
    if (!active) return;
    document.documentElement.dataset.navigating = '1';
    const timer = setTimeout(() => setActive(false), 20_000);
    return () => {
      clearTimeout(timer);
      delete document.documentElement.dataset.navigating;
    };
  }, [active]);

  return <div className={`nav-progress${active ? ' is-active' : ''}`} aria-hidden />;
}
