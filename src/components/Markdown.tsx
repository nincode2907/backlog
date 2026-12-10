import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import { config } from '@/lib/config';

// Render markdown của Backlog (mô tả, comment, bản dịch) và của báo cáo. Viết bằng code, không dùng AI:
// khối code, bảng, danh sách lồng nhau, tiêu đề, trích dẫn, ảnh Backlog ![image][tệp], link rút gọn.
// Xuống dòng đơn được giữ nguyên như trên Backlog. React tự escape nên không có HTML thô.

export interface MarkdownOptions {
  /** Đường dẫn lấy ảnh đính kèm, ví dụ /tasks/KI-348/files (ảnh = `${imageBase}/${tên tệp}`). */
  imageBase?: string;
  /** Regex nguồn của mã task, ví dụ "(?:CR|UL|KI)-\\d+", để biến mã task trơn thành link. */
  keyPattern?: string;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BACKLOG = escapeRegex(config.backlog.spaceUrl.replace(/^https?:\/\//, ''));
const GITLAB = escapeRegex(config.gitlab.baseUrl.replace(/^https?:\/\//, ''));
const BACKLOG_VIEW = new RegExp(`^https?://${BACKLOG}/view/([A-Z][A-Z0-9_]*-\\d+)(?:#comment-(\\d+))?$`);
const GITLAB_MR = new RegExp(`^https?://${GITLAB}/(.+?)/-/merge_requests/(\\d+)`);
const GITLAB_OTHER = new RegExp(`^https?://${GITLAB}/(.+?)/-/(commit|tree|blob|pipelines|jobs|issues)/([^?#]+)`);
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i;

/** Link: rút gọn URL Backlog/GitLab thành nhãn ngắn; task Backlog mở trang chi tiết nội bộ. */
function SmartLink({ url, label }: { url: string; label?: ReactNode }) {
  const view = url.match(BACKLOG_VIEW);
  if (view) {
    return (
      <Link href={`/tasks/${view[1]}`} className="md-key" title={url}>
        {label ?? (view[2] ? `${view[1]} (bình luận)` : view[1])}
      </Link>
    );
  }
  const mr = url.match(GITLAB_MR);
  const other = url.match(GITLAB_OTHER);
  let short: string;
  if (mr) short = `${mr[1].split('/').pop()}!${mr[2]}`;
  else if (other) short = `${other[1].split('/').pop()} ${other[2] === 'commit' ? other[3].slice(0, 8) : `${other[2]}/${other[3]}`}`;
  else {
    try {
      const parsed = new URL(url);
      const rest = `${parsed.pathname}${parsed.search}`.replace(/\/$/, '');
      short = `${parsed.hostname}${rest.length > 32 ? `${rest.slice(0, 30)}…` : rest}`;
    } catch {
      short = url;
    }
  }
  return (
    <a href={url} target="_blank" rel="noreferrer" className={mr || other ? 'md-ref' : 'md-link'} title={url}>
      {label ?? short} ↗
    </a>
  );
}

function Image({ src, alt }: { src: string; alt: string }) {
  return (
    <a href={src} target="_blank" rel="noreferrer" className="md-image" title={alt}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={alt} loading="lazy" />
      <span>{alt}</span>
    </a>
  );
}

function inlineRegex(keyPattern?: string): RegExp {
  const parts = [
    '`(?<code>[^`\\n]+)`',
    '!\\[(?<balt>[^\\]]*)\\]\\[(?<bfile>[^\\]]+)\\]',
    '!\\[(?<ialt>[^\\]]*)\\]\\((?<isrc>[^)\\s]+)\\)',
    '\\[(?<ltext>[^\\]]+)\\]\\((?<lurl>https?:\\/\\/[^)\\s]+)\\)',
    '\\*\\*(?<bold>[^*\\n]+?)\\*\\*',
    '~~(?<strike>[^~\\n]+)~~',
    '(?<url>https?:\\/\\/[^\\s<>()\\[\\]「」（）、。]+)',
    '(?<![\\w*])\\*(?<em>[^*\\n]+?)\\*(?![\\w*])',
  ];
  if (keyPattern) parts.push(`(?<![A-Za-z0-9/_-])(?<key>${keyPattern})(?![0-9])`);
  return new RegExp(parts.join('|'), 'g');
}

function inline(text: string, options: MarkdownOptions, regex: RegExp): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(regex)) {
    const g = match.groups ?? {};
    if (match.index > last) out.push(text.slice(last, match.index));
    let node: ReactNode;
    if (g.code !== undefined) node = <code>{g.code}</code>;
    else if (g.bfile !== undefined) {
      const name = g.bfile;
      node =
        options.imageBase && IMAGE_EXT.test(name) ? (
          <Image src={`${options.imageBase}/${encodeURIComponent(name)}`} alt={name} />
        ) : options.imageBase ? (
          <a href={`${options.imageBase}/${encodeURIComponent(name)}`} target="_blank" rel="noreferrer" className="md-link">
            📎 {name}
          </a>
        ) : (
          <span className="md-file">[ảnh: {name}]</span>
        );
    } else if (g.isrc !== undefined) {
      // Chỉ nhận http(s) hoặc đường dẫn nội bộ; scheme khác (javascript:, data:…) giữ nguyên dạng chữ.
      const safe = /^https?:\/\//i.test(g.isrc) || (g.isrc.startsWith('/') && !g.isrc.startsWith('//'));
      node = safe ? <Image src={g.isrc} alt={g.ialt || g.isrc} /> : match[0];
    }
    else if (g.lurl !== undefined) node = <SmartLink url={g.lurl} label={inline(g.ltext, options, regex)} />;
    else if (g.bold !== undefined) {
      const inner = g.bold;
      node = /^[A-Z][A-Z0-9_]*-\d+$/.test(inner) ? (
        <Link href={`/tasks/${inner}`} className="md-key">
          {inner}
        </Link>
      ) : (
        <strong>{inline(inner, options, regex)}</strong>
      );
    } else if (g.strike !== undefined) node = <del>{g.strike}</del>;
    else if (g.url !== undefined) {
      const url = g.url.replace(/[.,;:!?'"]+$/, '');
      node = (
        <>
          <SmartLink url={url} />
          {g.url.slice(url.length)}
        </>
      );
    } else if (g.em !== undefined) node = <em>{g.em}</em>;
    else if (g.key !== undefined)
      node = (
        <Link href={`/tasks/${g.key}`} className="md-key">
          {g.key}
        </Link>
      );
    out.push(<Fragment key={index++}>{node}</Fragment>);
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

// ---------- Khối ----------

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const FENCE = /^\s*(```|~~~)\s*([\w+-]*)\s*$/;
const RULE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;

interface ListNode {
  ordered: boolean;
  items: Array<{ text: string; children: ListNode | null }>;
}

function parseList(lines: string[]): ListNode {
  // Dựng cây theo độ thụt lề.
  const root: ListNode = { ordered: /^\s*\d/.test(lines[0]), items: [] };
  const stack: Array<{ indent: number; node: ListNode }> = [{ indent: lines[0].match(/^\s*/)?.[0].length ?? 0, node: root }];
  for (const line of lines) {
    const match = line.match(LIST_ITEM);
    if (!match) {
      // Dòng nối tiếp của mục trước.
      const top = stack[stack.length - 1].node;
      const item = top.items[top.items.length - 1];
      if (item) item.text += `\n${line.trim()}`;
      continue;
    }
    const indent = match[1].length;
    while (stack.length > 1 && indent < stack[stack.length - 1].indent) stack.pop();
    let top = stack[stack.length - 1];
    if (indent > top.indent && top.node.items.length) {
      const parent = top.node.items[top.node.items.length - 1];
      parent.children = parent.children ?? { ordered: /\d/.test(match[2]), items: [] };
      stack.push({ indent, node: parent.children });
      top = stack[stack.length - 1];
    }
    top.node.items.push({ text: match[3], children: null });
  }
  return root;
}

function ListView({ node, options, regex }: { node: ListNode; options: MarkdownOptions; regex: RegExp }) {
  const items = node.items.map((item, index) => {
    const check = item.text.match(/^\[( |x|X)\]\s+([\s\S]*)$/);
    const text = check ? check[2] : item.text;
    return (
      <li key={index} className={check ? 'md-check' : undefined}>
        {check && <span className="md-box">{check[1] === ' ' ? '☐' : '☑'}</span>}
        {text.split('\n').map((line, i) => (
          <Fragment key={i}>
            {i > 0 && <br />}
            {inline(line, options, regex)}
          </Fragment>
        ))}
        {item.children && <ListView node={item.children} options={options} regex={regex} />}
      </li>
    );
  });
  return node.ordered ? <ol>{items}</ol> : <ul>{items}</ul>;
}

const splitCells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'));
const isSeparator = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

export function Markdown({ text, imageBase, keyPattern, className }: MarkdownOptions & { text: string; className?: string }) {
  const options: MarkdownOptions = { imageBase, keyPattern };
  const regex = inlineRegex(keyPattern);
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = line.match(FENCE);
    if (fence) {
      const close = new RegExp(`^\\s*${escapeRegex(fence[1])}\\s*$`);
      const code: string[] = [];
      i++;
      while (i < lines.length && !close.test(lines[i])) code.push(lines[i++]);
      i++; // bỏ dòng đóng khối
      blocks.push(
        <pre key={i} className="md-code">
          {fence[2] && <span className="md-code-lang">{fence[2]}</span>}
          <code>{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      blocks.push(
        level === 1 ? (
          <h2 key={i} className="md-h1">
            {inline(heading[2], options, regex)}
          </h2>
        ) : (
          <h3 key={i} className={`md-h${Math.min(level, 4)}`}>
            {inline(heading[2], options, regex)}
          </h3>
        ),
      );
      i++;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push(<hr key={i} />);
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      blocks.push(
        <blockquote key={i}>
          {quote.map((q, k) => (
            <Fragment key={k}>
              {k > 0 && <br />}
              {inline(q, options, regex)}
            </Fragment>
          ))}
        </blockquote>,
      );
      continue;
    }
    if (line.trim().startsWith('|')) {
      const rows: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(lines[i++]);
      const hasHeader = rows.length > 1 && isSeparator(rows[1]);
      const align = hasHeader ? splitCells(rows[1]).map((c) => (c.endsWith(':') ? 'right' : 'left')) : [];
      const body = hasHeader ? rows.slice(2) : rows;
      blocks.push(
        <div key={i} className="md-table">
          <table>
            {hasHeader && (
              <thead>
                <tr>
                  {splitCells(rows[0]).map((c, k) => (
                    <th key={k} style={{ textAlign: align[k] as 'left' | 'right' }}>
                      {inline(c, options, regex)}
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {body.map((row, r) => (
                <tr key={r}>
                  {splitCells(row).map((c, k) => (
                    <td key={k} style={{ textAlign: align[k] as 'left' | 'right' }}>
                      {inline(c, options, regex)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (LIST_ITEM.test(line)) {
      const items: string[] = [];
      while (i < lines.length && (LIST_ITEM.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && !FENCE.test(lines[i])))) items.push(lines[i++]);
      blocks.push(<ListView key={i} node={parseList(items)} options={options} regex={regex} />);
      continue;
    }
    // Đoạn văn: giữ xuống dòng đơn như Backlog.
    const paragraph: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !FENCE.test(lines[i]) &&
      !/^(#{1,6}\s|\s*>|\s*\|)/.test(lines[i]) &&
      !LIST_ITEM.test(lines[i]) &&
      !RULE.test(lines[i])
    ) {
      paragraph.push(lines[i++]);
    }
    if (paragraph.length === 0) paragraph.push(lines[i++]); // phòng vòng lặp vô hạn
    blocks.push(
      <p key={i}>
        {paragraph.map((p, k) => (
          <Fragment key={k}>
            {k > 0 && <br />}
            {inline(p, options, regex)}
          </Fragment>
        ))}
      </p>,
    );
  }
  return <div className={`markdown${className ? ` ${className}` : ''}`}>{blocks}</div>;
}
