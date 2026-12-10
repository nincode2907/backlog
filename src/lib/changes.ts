// Những gì mới trong một lượt đồng bộ, để báo cho Nin (toast, trang AI): task mới, đổi trạng thái, giao việc,
// bình luận mới, MR mới/merge. Chỉ ghi khi đã có dữ liệu lượt trước để lần sync đầu không báo hàng nghìn mục.

export type ChangeKind =
  | 'new_task'
  | 'status'
  | 'assign'
  | 'comment'
  | 'task_updated'
  | 'mr_opened'
  | 'mr_merged'
  | 'mr_closed'
  | 'mr_updated';

export interface ChangeItem {
  kind: ChangeKind;
  /** Mã task Backlog (nếu có). */
  key?: string;
  /** Mã MR dạng repo!iid (nếu có). */
  ref?: string;
  url?: string;
  title: string;
  from?: string | null;
  to?: string | null;
  who?: string | null;
  text?: string;
}

export const CHANGE_LABEL: Record<ChangeKind, string> = {
  new_task: 'task mới',
  status: 'đổi trạng thái',
  assign: 'giao việc',
  comment: 'bình luận mới',
  task_updated: 'task sửa nội dung',
  mr_opened: 'MR mới',
  mr_merged: 'MR merge',
  mr_closed: 'MR đóng',
  mr_updated: 'MR cập nhật',
};

// Thứ tự ưu tiên khi hiển thị: việc quan trọng trước.
export const CHANGE_ORDER: ChangeKind[] = ['new_task', 'status', 'assign', 'comment', 'mr_merged', 'mr_opened', 'mr_closed', 'task_updated', 'mr_updated'];

export function countChanges(items: ChangeItem[]): Partial<Record<ChangeKind, number>> {
  const counts: Partial<Record<ChangeKind, number>> = {};
  for (const item of items) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
  return counts;
}

/** Tiêu đề ngắn: "Đồng bộ: 2 task mới, 3 đổi trạng thái, 1 bình luận mới". */
export function changeTitle(items: ChangeItem[]): string {
  const counts = countChanges(items);
  const parts = CHANGE_ORDER.filter((kind) => counts[kind]).map((kind) => `${counts[kind]} ${CHANGE_LABEL[kind]}`);
  return parts.length ? `Đồng bộ: ${parts.join(', ')}` : 'Đồng bộ: không có thay đổi';
}

/** Một dòng mô tả cho toast/nhật ký, ví dụ "KI-348: 未対応 → 処理中 (Luat)". */
export function changeLine(item: ChangeItem): string {
  const subject = item.key ?? item.ref ?? '';
  const by = item.who ? ` (${item.who})` : '';
  switch (item.kind) {
    case 'new_task':
      return `Task mới ${subject}: ${item.title}${by}`;
    case 'status':
      return `${subject}: ${item.from ?? '?'} → ${item.to ?? '?'}${by}`;
    case 'assign':
      return `${subject} giao cho ${item.to || '(bỏ gán)'}${by}`;
    case 'comment':
      return `Bình luận ở ${subject}${by}: ${item.text ?? ''}`;
    case 'task_updated':
      return `${subject} được sửa: ${item.title}`;
    case 'mr_opened':
      return `MR mới ${subject}: ${item.title}${by}`;
    case 'mr_merged':
      return `Merge ${subject}: ${item.title}`;
    case 'mr_closed':
      return `Đóng ${subject}: ${item.title}`;
    default:
      return `${subject}: ${item.title}`;
  }
}

/** Sắp theo mức quan trọng và giữ tối đa `limit` mục để lưu nhật ký. */
export function topChanges(items: ChangeItem[], limit = 60): ChangeItem[] {
  return [...items].sort((a, b) => CHANGE_ORDER.indexOf(a.kind) - CHANGE_ORDER.indexOf(b.kind)).slice(0, limit);
}
