'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { CHANGE_LABEL, type ChangeItem } from '@/lib/changes';

// Danh sách "có gì mới" của một lượt đồng bộ: mỗi dòng có link tới task (trang nội bộ) và MR (GitLab).

export function ChangeRow({ item }: { item: ChangeItem }) {
  const by = item.who ? <span className="is-muted"> · {item.who}</span> : null;
  const task = item.key ? (
    <Link href={`/tasks/${item.key}`} className="mono key">
      {item.key}
    </Link>
  ) : null;
  const mr = item.ref ? (
    item.url ? (
      <a href={item.url} target="_blank" rel="noreferrer" className="md-ref">
        {item.ref} ↗
      </a>
    ) : (
      <span className="mono">{item.ref}</span>
    )
  ) : null;
  let body: ReactNode;
  switch (item.kind) {
    case 'status':
      body = (
        <>
          {item.from ?? '?'} → <strong>{item.to ?? '?'}</strong>
        </>
      );
      break;
    case 'assign':
      body = (
        <>
          giao cho <strong>{item.to || '(bỏ gán)'}</strong>
        </>
      );
      break;
    case 'comment':
      body = <span className="change-text">{item.text}</span>;
      break;
    default:
      body = <span className="change-text">{item.title}</span>;
  }
  return (
    <li className={`change-row ch-${item.kind}`}>
      <span className={`mr-chip ch-chip-${item.kind}`}>{CHANGE_LABEL[item.kind]}</span>
      <span className="change-main">
        {task}
        {mr}
        <span>{body}</span>
        {by}
      </span>
    </li>
  );
}

export function ChangeList({ items, initial = 6 }: { items: ChangeItem[]; initial?: number }) {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  const shown = open ? items : items.slice(0, initial);
  return (
    <ul className="change-list">
      {shown.map((item, index) => (
        <ChangeRow key={`${item.kind}-${item.key ?? item.ref}-${index}`} item={item} />
      ))}
      {items.length > initial && (
        <li>
          <button type="button" className="link-button" onClick={() => setOpen(!open)}>
            {open ? 'Thu gọn' : `Xem thêm ${items.length - initial} mục`}
          </button>
        </li>
      )}
    </ul>
  );
}
