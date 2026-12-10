import Link from 'next/link';
import { ageText } from '@/lib/format';
import { ATTENTION_META, type AttentionItem, type MrBrief } from '@/lib/queries';

const STAGE_LABEL: Record<string, string> = { production: 'production', prod: 'production' };

const STAGE_ORDER = ['production', 'prod', 'uat', 'staging', 'master', 'main', 'ci', 'develop', 'dev'];
// Ưu tiên MR đang mở, rồi MR đã lên môi trường cao nhất, rồi MR mới nhất.
const weight = (mr: MrBrief) =>
  mr.state === 'opened' || mr.state === 'pipeline' ? 0 : mr.stage ? 1 + STAGE_ORDER.indexOf(mr.stage) : 1 + STAGE_ORDER.length;

export function MrChips({ mrs, limit = 3 }: { mrs: MrBrief[]; limit?: number }) {
  if (mrs.length === 0) return null;
  const sorted = mrs
    .map((mr, index) => ({ mr, index }))
    .sort((a, b) => weight(a.mr) - weight(b.mr) || b.index - a.index)
    .map(({ mr }) => mr);
  const shown = sorted.slice(0, limit);
  const rest = sorted.slice(limit);
  return (
    <span className="mr-chips">
      {rest.length > 0 && (
        <span className="mr-chip mr-draft" title={rest.map((mr) => mr.ref).join(', ')}>
          +{rest.length} MR
        </span>
      )}
      {shown.map((mr) => {
        const tone = mr.state === 'merged' ? (mr.stage && STAGE_LABEL[mr.stage] ? 'prod' : 'merged') : mr.state === 'pipeline' ? 'red' : mr.draft ? 'draft' : 'open';
        const label = mr.state === 'merged' ? (mr.stage ? `→ ${STAGE_LABEL[mr.stage] ?? mr.stage}` : 'đã merge') : mr.state === 'pipeline' ? 'lỗi' : mr.draft ? 'draft' : 'mở';
        return (
          <a key={mr.url} className={`mr-chip mr-${tone}`} href={mr.url} target="_blank" rel="noreferrer" title={`${mr.ref} · ${label}`}>
            <span className="mono">{mr.ref}</span> {label}
          </a>
        );
      })}
    </span>
  );
}

export function AttentionRow({ item, backlogUrl }: { item: AttentionItem; backlogUrl: string }) {
  const meta = ATTENTION_META[item.type];
  return (
    <li className="row attention-row" data-track={item.issueKey ?? item.mrs[0]?.ref}>
      <span className={`dot dot-${meta.tone}`} title={meta.label} />
      {item.issueKey ? (
        <Link className="mono key" href={`/tasks/${item.issueKey}`} title={`Mở chi tiết (Backlog: ${backlogUrl}/view/${item.issueKey})`}>
          {item.issueKey}
        </Link>
      ) : (
        <span className="mono key is-muted">GitLab</span>
      )}
      <span className="row-main">
        {item.issueKey ? (
          <Link className="row-title" href={`/tasks/${item.issueKey}`} title={item.title}>
            {item.title}
          </Link>
        ) : (
          <span className="row-title" title={item.title}>
            {item.title}
          </span>
        )}
        <span className="row-sub">
          {[item.person ?? 'Chưa gán', item.detail].filter(Boolean).join(' · ')}
        </span>
      </span>
      <MrChips mrs={item.mrs} />
      <span className="age" title={`Từ ${item.since.slice(0, 10)}`}>
        {ageText(item.since)}
      </span>
    </li>
  );
}
