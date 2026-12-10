import { createHash } from 'node:crypto';

// Cắt văn bản Backlog thành đoạn để dịch. Khối code giữ nguyên, đoạn đã là tiếng Việt hoặc không có chữ thì không dịch.

export interface Segment {
  text: string;
  translate: boolean;
  hash: string;
}

// Đổi số này khi sửa prompt dịch để bản dịch cũ được làm lại.
export const TRANSLATE_VERSION = 1;
const MAX_SEGMENT = 1800;

export const sha = (text: string) => createHash('sha256').update(text).digest('hex');
export const translationHash = (text: string) => sha(`t${TRANSLATE_VERSION}\u0000${text}`);

const VI_CHARS = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/gi;

/** Có cần dịch không: có chữ thật (sau khi bỏ URL, code inline) và chưa phải tiếng Việt. */
export function needsTranslation(text: string): boolean {
  const plain = text
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*\]\[[^\]]*\]/g, ' ');
  const cjk = plain.match(/[぀-ヿ㐀-鿿]/g)?.length ?? 0;
  const latinWords = plain.match(/[A-Za-z]{3,}/g)?.length ?? 0;
  if (cjk === 0 && latinWords === 0) return false;
  if (cjk > 0) return true;
  const letters = plain.match(/\p{L}/gu)?.length ?? 1;
  return (plain.match(VI_CHARS)?.length ?? 0) / letters < 0.04;
}

function chunkLines(block: string): string[] {
  const out: string[] = [];
  let current = '';
  for (const line of block.split('\n')) {
    if (current && current.length + line.length + 1 > MAX_SEGMENT) {
      out.push(current);
      current = '';
    }
    current = current ? `${current}\n${line}` : line;
  }
  if (current) out.push(current);
  return out;
}

/** Tách thành đoạn: khối ``` giữ riêng, phần còn lại gộp đoạn văn tới ~1800 ký tự. */
export function splitSegments(text: string): Segment[] {
  const normalized = text.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];
  const parts: Array<{ text: string; code: boolean }> = [];
  const fence = /```[\s\S]*?(```|$)/g;
  let last = 0;
  for (const match of normalized.matchAll(fence)) {
    if (match.index > last) parts.push({ text: normalized.slice(last, match.index), code: false });
    parts.push({ text: match[0], code: true });
    last = match.index + match[0].length;
  }
  if (last < normalized.length) parts.push({ text: normalized.slice(last), code: false });

  const raw: Array<{ text: string; code: boolean }> = [];
  for (const part of parts) {
    if (part.code) {
      raw.push({ text: part.text.trim(), code: true });
      continue;
    }
    let current = '';
    for (const paragraph of part.text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)) {
      const pieces = paragraph.length > MAX_SEGMENT ? chunkLines(paragraph) : [paragraph];
      for (const piece of pieces) {
        if (current && current.length + piece.length + 2 > MAX_SEGMENT) {
          raw.push({ text: current, code: false });
          current = '';
        }
        current = current ? `${current}\n\n${piece}` : piece;
      }
    }
    if (current) raw.push({ text: current, code: false });
  }
  return raw
    .filter((part) => part.text)
    .map((part) => ({ text: part.text, translate: !part.code && needsTranslation(part.text), hash: translationHash(part.text) }));
}
