import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Sidebar } from '@/components/Sidebar';
import { listProjectStats } from '@/lib/queries';
import './globals.css';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Backlog Local',
  description: 'Tổng quan dự án và task từ Backlog',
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
      </body>
    </html>
  );
}
