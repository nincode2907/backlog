'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';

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
      <Link href="/" className={`sidebar-title${pathname === '/' ? ' is-active' : ''}`}>
        Dự án
      </Link>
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
          const tone = project.overdue > 0 ? 'danger' : project.open > 0 ? 'info' : 'muted';
          return (
            <Link key={project.projectKey} href={href} className={`project-item${pathname === href ? ' is-active' : ''}`}>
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
