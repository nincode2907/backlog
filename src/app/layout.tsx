import type { Metadata } from 'next';
import { Suspense, type ReactNode } from 'react';
import { NavProgress } from '@/components/NavProgress';
import { RecentHighlight } from '@/components/RecentHighlight';
import { Sidebar } from '@/components/Sidebar';
import { Toaster } from '@/components/Toaster';
import { listProjectStats } from '@/lib/queries';
import './globals.css';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: { default: 'Backlog Local', template: '%s · Backlog Local' },
  description: 'Tình hình dự án và task từ Backlog, GitLab, có bản dịch và tóm tắt AI',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  const projects = listProjectStats().map(({ projectKey, name, open, overdue }) => ({ projectKey, name, open, overdue }));
  return (
    <html lang="vi">
      <body>
        <div className="shell">
          <Sidebar projects={projects} />
          <main className="panel main">{children}</main>
        </div>
        <Toaster />
        <Suspense>
          <RecentHighlight />
          <NavProgress />
        </Suspense>
      </body>
    </html>
  );
}
