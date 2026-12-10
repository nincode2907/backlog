'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';

// Nhớ mục vừa bấm trên từng trang (phần tử có data-track). Khi quay lại trang đó, mục ấy sáng lên rồi dịu xuống.
const storageKey = (path: string) => `bl:recent:${path}`;

export function RecentHighlight() {
  const pathname = usePathname();
  const search = useSearchParams();
  const path = `${pathname}?${search.toString()}`;

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = (event.target as Element | null)?.closest('[data-track]');
      const value = target?.getAttribute('data-track');
      if (!value) return;
      try {
        sessionStorage.setItem(storageKey(`${location.pathname}?${location.search.replace(/^\?/, '')}`), value);
      } catch {
        // trình duyệt chặn storage: bỏ qua hiệu ứng
      }
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  useEffect(() => {
    let value: string | null = null;
    try {
      value = sessionStorage.getItem(storageKey(path));
    } catch {
      return;
    }
    if (!value) return;
    const selector = `[data-track="${CSS.escape(value)}"]`;
    // Trang có thể còn đang hiện khung xương tải: chờ tới khi mục xuất hiện (tối đa 4 giây).
    let tries = 0;
    const timer = setInterval(() => {
      const elements = document.querySelectorAll(selector);
      if (elements.length === 0 && ++tries < 40) return;
      clearInterval(timer);
      try {
        sessionStorage.removeItem(storageKey(path));
      } catch {
        // bỏ qua
      }
      const first = elements[0] as HTMLElement | undefined;
      if (!first) return;
      const rect = first.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) first.scrollIntoView({ block: 'center' });
      for (const element of elements) {
        element.classList.remove('is-recent');
        void (element as HTMLElement).offsetWidth; // chạy lại animation nếu đã có
        element.classList.add('is-recent');
        setTimeout(() => element.classList.remove('is-recent'), 2600);
      }
    }, 100);
    return () => clearInterval(timer);
  }, [path]);

  return null;
}
