import Link from 'next/link';
import type { ReactNode } from 'react';

export interface Pill {
  label: string;
  count?: number;
  href: string;
  active: boolean;
  color?: string;
  tone?: 'danger' | 'warn' | 'info';
}

export function Pills({ pills }: { pills: Pill[] }) {
  return (
    <div className="pills">
      {pills.map((pill) => (
        <Link key={pill.label} href={pill.href} className={`pill${pill.active ? ' is-active' : ''}`}>
          {pill.color && <span className="dot" style={{ background: pill.color }} />}
          {pill.tone && <span className={`dot dot-${pill.tone}`} />}
          {pill.label} {pill.count !== undefined && <span className="pill-count">{pill.count}</span>}
        </Link>
      ))}
    </div>
  );
}

export function StatCard({ label, value, hint, tone }: { label: string; value: number | string; hint?: ReactNode; tone?: 'danger' }) {
  return (
    <div className="stat">
      <span className="eyebrow">{label}</span>
      <strong className={[tone === 'danger' && Number(value) > 0 ? 'is-danger' : '', typeof value === 'string' ? 'is-text' : ''].filter(Boolean).join(' ') || undefined}>
        {value}
      </strong>
      {hint && <span className="stat-hint">{hint}</span>}
    </div>
  );
}

export function StatusBadge({ name, color, label }: { name: string; color: string; label?: string }) {
  return (
    <span className="badge" style={{ ['--badge' as string]: color }} title={name}>
      {label ?? name}
    </span>
  );
}
