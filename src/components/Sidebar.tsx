'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { Logo } from './Logo';

interface SidebarProject {
  projectKey: string;
  name: string;
  open: number;
  overdue: number;
}

export function Sidebar({ projects }: { projects: SidebarProject[] }) {
  const pathname = usePathname();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? projects.filter((project) => `${project.projectKey} ${project.name}`.toLowerCase().includes(needle))
    : projects;

  return (
    <aside className="panel sidebar">
      <Link href="/" className="brand">
        <Logo />
        <span className="brand-text">
          <strong>Backlog Local</strong>
          <span>Backlog · GitLab · AI</span>
        </span>
      </Link>
      <nav className="nav">
        <Link href="/" className={`nav-item${pathname === '/' ? ' is-active' : ''}`}>
          Tổng quan
        </Link>
        <Link href="/activity" className={`nav-item${pathname.startsWith('/activity') ? ' is-active' : ''}`}>
          Hoạt động
        </Link>
        <Link href="/reports" className={`nav-item${pathname.startsWith('/reports') ? ' is-active' : ''}`}>
          Báo cáo
        </Link>
        <Link href="/ai" className={`nav-item${pathname.startsWith('/ai') ? ' is-active' : ''}`}>
          AI và đồng bộ
        </Link>
      </nav>
      <span className="eyebrow sidebar-section">Dự án</span>
      <input
        className="search"
        type="search"
        placeholder="Tìm dự án..."
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        aria-label="Tìm dự án"
      />
      <nav className="project-list">
        {visible.map((project) => {
          const href = `/projects/${project.projectKey}`;
          const active = pathname === href;
          const tone = project.overdue > 0 ? 'danger' : project.open > 0 ? 'info' : 'muted';
          return (
            <Link key={project.projectKey} href={href} className={`project-item${active ? ' is-active' : ''}`} data-track={`project:${project.projectKey}`}>
              <span className="project-item-head">
                <span className="mono key">{project.projectKey}</span>
                <span className={`dot dot-${tone}`} title={project.overdue > 0 ? `${project.overdue} task quá hạn` : undefined} />
              </span>
              <span className="project-item-name">{project.name}</span>
              <span className="project-item-meta">{project.open} đang mở</span>
            </Link>
          );
        })}
        {visible.length === 0 && <p className="empty">Chưa có dự án nào.</p>}
      </nav>
    </aside>
  );
}
