const VN_OFFSET_MS = 7 * 3_600_000;

/** Ngày hiện tại theo UTC+7, dạng yyyy-MM-dd. */
export const todayVN = () => new Date(Date.now() + VN_OFFSET_MS).toISOString().slice(0, 10);

/** yyyy-MM-dd hoặc ISO datetime -> dd/MM/yyyy. */
export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const [year, month, day] = value.slice(0, 10).split('-');
  return `${day}/${month}/${year}`;
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const shifted = new Date(new Date(value).getTime() + VN_OFFSET_MS).toISOString();
  return `${formatDate(shifted)} ${shifted.slice(11, 16)}`;
}

/** Khoảng thời gian từ mốc tới nay, dạng ngắn: "5 giờ", "12 ngày", "3 tháng". */
export function ageText(value: string): string {
  const hours = Math.max(0, (Date.now() - new Date(value).getTime()) / 3_600_000);
  if (hours < 24) return `${Math.max(1, Math.floor(hours))} giờ`;
  const days = Math.floor(hours / 24);
  if (days < 60) return `${days} ngày`;
  return `${Math.floor(days / 30)} tháng`;
}
