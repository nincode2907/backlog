// Đọc comment của bot ai-review trên MR bằng code (không cần AI).
// Mỗi issue là một DiffNote "#### <emoji> #N <tiêu đề>". Dòng "**Status:**" trong note đó KHÔNG được bot sửa lại,
// nên trạng thái cuối lấy từ các note sau: "Still open: #2, #3" / "Still open: none", "Dismissed #N", "#N ... → RESOLVED".

export type ReviewSeverity = 'blocker' | 'warning' | 'suggestion';
export type ReviewState = 'open' | 'resolved' | 'dismissed';

export interface ReviewItem {
  n: number;
  severity: ReviewSeverity;
  title: string;
  file: string | null;
  state: ReviewState;
}

export interface ReviewNote {
  author: string;
  body: string;
  createdAt: string;
}

const SEVERITY: Record<string, ReviewSeverity> = { '🚨': 'blocker', '⚠️': 'warning', '⚠': 'warning', '💡': 'suggestion' };
const ISSUE_HEAD = /^####\s*(🚨|⚠️|⚠|💡)\s*#(\d+)\s+(.+)$/m;

export const isBot = (username: string) => /^project_\d+_bot_/.test(username);

export function parseReview(notes: ReviewNote[]): ReviewItem[] {
  const sorted = [...notes].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const items = new Map<number, ReviewItem>();
  let stillOpen: Set<number> | null = null;
  const dismissed = new Set<number>();
  const resolved = new Set<number>();

  for (const note of sorted) {
    if (!isBot(note.author)) continue;
    const head = note.body.match(ISSUE_HEAD);
    if (head) {
      const n = Number(head[2]);
      const file = note.body.match(/\*\*File\(s\):\*\*\s*`([^`]+)`/)?.[1] ?? null;
      const status = note.body.match(/\*\*Status:\*\*\s*([A-Z]+)/)?.[1];
      items.set(n, {
        n,
        severity: SEVERITY[head[1]] ?? 'warning',
        title: head[3].trim(),
        file,
        state: status === 'RESOLVED' ? 'resolved' : status === 'DISMISSED' ? 'dismissed' : 'open',
      });
      continue;
    }
    for (const match of note.body.matchAll(/Dismissed\s+#(\d+)/g)) dismissed.add(Number(match[1]));
    for (const match of note.body.matchAll(/#(\d+)\b[^\n]*?→\s*\*{0,2}RESOLVED/g)) resolved.add(Number(match[1]));
    for (const match of note.body.matchAll(/#(\d+) resolved/g)) resolved.add(Number(match[1]));
    const open = note.body.match(/Still open:\*{0,2}\s*([^\n]*)/);
    if (open) stillOpen = new Set([...open[1].matchAll(/#(\d+)/g)].map((m) => Number(m[1])));
  }

  for (const item of items.values()) {
    if (dismissed.has(item.n)) item.state = 'dismissed';
    else if (resolved.has(item.n)) item.state = 'resolved';
    // Note "Still open" mới nhất là nguồn đáng tin nhất cho issue còn mở.
    if (stillOpen) {
      if (stillOpen.has(item.n)) item.state = 'open';
      else if (item.state === 'open') item.state = 'resolved';
    }
  }
  return [...items.values()].sort((a, b) => a.n - b.n);
}
