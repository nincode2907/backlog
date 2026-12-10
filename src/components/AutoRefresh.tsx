'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** Tải lại dữ liệu trang định kỳ khi AI còn đang xử lý task này. */
export function AutoRefresh({ seconds = 10 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(timer);
  }, [router, seconds]);
  return null;
}
