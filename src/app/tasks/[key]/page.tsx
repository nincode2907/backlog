import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '@/components/AutoRefresh';
import { Markdown } from '@/components/Markdown';
import { StatCard } from '@/components/Pills';
import { TabBar, TabPanel, TabsProvider } from '@/components/Tabs';
import { config } from '@/lib/config';
import { ageText, formatDate, formatDateTime } from '@/lib/format';
import { splitSegments } from '@/lib/segments';
import { GROUP_LABEL, loadTaskDoc, lookupTranslations, type DocMr, type StatusGroup } from '@/lib/task-doc';
import { getTaskView, issueKeySource, type UnitView } from '@/lib/task-view';

const TABS = [
  { key: 'tong-quan', label: 'Tổng quan AI' },
  { key: 'noi-dung', label: 'Gốc / Bản dịch' },
  { key: 'dong-thoi-gian', label: 'Dòng thời gian' },
  { key: 'mr', label: 'MR & review' },
] as const;
type Tab = (typeof TABS)[number]['key'];

const WAITING_LABEL: Record<string, string> = {
  dev: 'Dev đang cần làm tiếp',
  review: 'Đang chờ review code',
  nghiem_thu: 'Đang chờ nghiệm thu',
  khach_hang: 'Đang chờ phía khách hàng',
  khong_ro: 'Chưa rõ ai cần làm tiếp',
};
const STAGE_RANK: Record<string, number> = { develop: 1, dev: 1, ci: 2, uat: 2, staging: 2, master: 2, main: 2, production: 3, prod: 3 };
const REVIEW_STATE: Record<string, string> = { open: 'đang mở', resolved: 'đã xử lý', dismissed: 'bỏ qua' };
const SEVERITY_LABEL: Record<string, string> = { blocker: 'Chặn', warning: 'Cảnh báo', suggestion: 'Gợi ý' };

// Nội dung task dùng chung bộ render markdown: ảnh đính kèm qua proxy, mã task thành link.
interface RenderOptions {
  imageBase: string;
  keyPattern: string;
}

function Prose({ text, muted, render }: { text: string; muted?: boolean; render: RenderOptions }) {
  return <Markdown text={text} imageBase={render.imageBase} keyPattern={render.keyPattern} className={`prose${muted ? ' is-muted' : ''}`} />;
}

function Translated({ unit, fallback, render }: { unit: UnitView | undefined; fallback: string; render: RenderOptions }) {
  if (!unit || unit.segments.length === 0) return <Prose text={fallback} render={render} />;
  return (
    <>
      <Prose text={unit.viText} render={render} />
      {!unit.complete && <p className="hint">Một phần chưa dịch xong, đang hiện bản gốc ở chỗ đó.</p>}
      {unit.segments.some((segment) => segment.translated) && (
        <details className="original">
          <summary>Xem bản gốc</summary>
          <Prose text={fallback} muted render={render} />
        </details>
      )}
    </>
  );
}

function Journey({ group, mrs }: { group: StatusGroup; mrs: DocMr[] }) {
  const backlog: Array<[StatusGroup, string]> = [
    ['todo', 'Chưa làm'],
    ['doing', 'Đang làm'],
    ['review', 'Chờ nghiệm thu'],
    ['closed', 'Hoàn tất'],
  ];
  const current = backlog.findIndex(([key]) => key === group);
  const live = mrs.filter((mr) => mr.state !== 'closed');
  const rank = Math.max(0, ...live.filter((mr) => mr.state === 'merged').map((mr) => Math.max(1, ...mr.envBranches.map((b) => STAGE_RANK[b] ?? 0))));
  const code: Array<[string, boolean]> = [
    ['Có MR', live.length > 0],
    ['develop', rank >= 1],
    ['UAT / master', rank >= 2],
    ['Production', rank >= 3],
  ];
  return (
    <div className="journey">
      <div className="journey-track">
        <span className="eyebrow">Backlog</span>
        <ol>
          {backlog.map(([key, label], index) => (
            <li key={key} className={index < current ? 'is-done' : index === current ? 'is-current' : undefined}>
              {label}
            </li>
          ))}
        </ol>
      </div>
      <div className="journey-track">
        <span className="eyebrow">Code</span>
        <ol>
          {code.map(([label, done]) => (
            <li key={label} className={done ? 'is-done' : undefined}>
              {label}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

function MrCard({ mr }: { mr: DocMr }) {
  const bot = mr.labels.find((label) => label.startsWith('ai-review::'));
  const open = mr.review?.filter((item) => item.state === 'open').length ?? 0;
  const stateLabel = mr.state === 'merged' ? 'đã merge' : mr.state === 'opened' ? (mr.draft ? 'draft' : 'đang mở') : 'đã đóng';
  return (
    <article className={`mr-card${mr.state === 'closed' ? ' is-closed' : ''}`}>
      <header className="mr-card-head">
        <a className="mono key" href={mr.url} target="_blank" rel="noreferrer">
          {mr.ref}
        </a>
        <span className={`mr-chip mr-${mr.state === 'merged' ? 'merged' : mr.state === 'opened' ? (mr.draft ? 'draft' : 'open') : 'draft'}`}>{stateLabel}</span>
        {bot && <span className={`mr-chip bot-${bot.split('::')[1]}`}>{bot}</span>}
        {mr.pipeline && <span className={`mr-chip ${mr.pipeline.status === 'failed' ? 'mr-red' : 'mr-draft'}`}>pipeline {mr.pipeline.status}</span>}
        <span className="age">{formatDateTime(mr.mergedAt ?? mr.updatedAt)}</span>
      </header>
      <p className="mr-card-title">{mr.title}</p>
      <p className="row-sub">
        <span className="mono">{mr.sourceBranch}</span> → <span className="mono">{mr.targetBranch}</span> · {mr.author ?? '?'} · liên kết qua{' '}
        {mr.linkSource === 'branch' ? 'tên nhánh' : mr.linkSource === 'title' ? 'tiêu đề' : 'link trong Backlog'}
      </p>
      {mr.state === 'merged' && (
        <p className="row-sub">Đã vào: {mr.envBranches.length ? mr.envBranches.join(' → ') : 'đang kiểm tra nhánh'}</p>
      )}
      {mr.review && mr.review.length > 0 && (
        <>
          <p className="eyebrow review-head">
            Bot review · {open} đang mở / {mr.review.length}
          </p>
          <ul className="review-list">
            {mr.review.map((item) => (
              <li key={item.n} className={`review-item is-${item.state}`}>
                <span className="mono">#{item.n}</span>
                <span className="review-main">
                  <span>{item.title}</span>
                  {item.file && <span className="mono row-sub">{item.file}</span>}
                </span>
                <span className={`mr-chip sev-${item.severity}`}>{SEVERITY_LABEL[item.severity]}</span>
                <span className={`mr-chip state-${item.state}`}>{REVIEW_STATE[item.state]}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </article>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const doc = loadTaskDoc(decodeURIComponent(key).toUpperCase());
  if (!doc) return { title: 'Không tìm thấy task' };
  // Có bản dịch tiêu đề thì dùng tiếng Việt cho tab trình duyệt.
  const segments = splitSegments(doc.summary);
  const vi = lookupTranslations(segments.map((segment) => segment.hash));
  const title = segments.every((segment) => !segment.translate || vi.has(segment.hash))
    ? segments.map((segment) => (segment.translate ? vi.get(segment.hash) : segment.text)).join(' ')
    : doc.summary;
  return { title: `${doc.issueKey} ${title}` };
}

export default async function TaskPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { key } = await params;
  const { tab: tabParam } = await searchParams;
  const view = getTaskView(decodeURIComponent(key).toUpperCase());
  if (!view) notFound();
  const { doc, explanation, ai } = view;
  const tab: Tab = TABS.find((item) => item.key === tabParam)?.key ?? 'tong-quan';
  const tabs = TABS.map((item) => ({
    key: item.key,
    label: item.label,
    count: item.key === 'dong-thoi-gian' ? view.timeline.length : item.key === 'mr' ? doc.mrs.length : undefined,
  }));
  const liveMrs = doc.mrs.filter((mr) => mr.state !== 'closed');
  const botOpen = liveMrs.reduce((sum, mr) => sum + (mr.state === 'opened' ? (mr.review?.filter((item) => item.state === 'open').length ?? 0) : 0), 0);
  const render: RenderOptions = { imageBase: `/tasks/${doc.issueKey}/files`, keyPattern: issueKeySource() };
  const viTitle = view.summary.complete && view.summary.viText !== doc.summary ? view.summary.viText : null;

  return (
    <TabsProvider initial={tab} defaultTab="tong-quan">
      {ai.pending && !ai.error && <AutoRefresh seconds={10} />}
      <header className="page-head">
        <div className="page-head-top">
          <Link href={`/projects/${doc.projectKey}`} className="chip">
            ← {doc.projectKey} · {doc.projectName}
          </Link>
          <a className="eyebrow" href={`${config.backlog.spaceUrl}/view/${doc.issueKey}`} target="_blank" rel="noreferrer">
            Mở trên Backlog ↗
          </a>
        </div>
        <p className="mono key task-key">{doc.issueKey}</p>
        <h1>{viTitle ?? doc.summary}</h1>
        {viTitle && <p className="lede">{doc.summary}</p>}
        <TabBar tabs={tabs} />
      </header>

      {ai.error ? (
        <p className="notice">
          AI chưa xử lý được task này: {ai.error}. Worker sẽ thử lại sau {ai.retryAfter ? formatDateTime(ai.retryAfter) : 'ít phút'}.
        </p>
      ) : (
        ai.pending && (
          <p className="notice is-info">
            AI đang dịch và diễn giải task này{ai.queuePosition && ai.queuePosition > 1 ? ` (thứ ${ai.queuePosition} trong hàng đợi)` : ''}. Trang tự cập nhật,
            mỗi task thường mất 20–60 giây.
          </p>
        )
      )}

      <section className="stats">
        <StatCard label="Trạng thái" value={GROUP_LABEL[doc.group]} hint={`${doc.statusName}${doc.statusSince ? ` · từ ${formatDate(doc.statusSince)} (${ageText(doc.statusSince)})` : ''}`} />
        <StatCard label="Người được giao" value={doc.assignee ?? 'Chưa gán'} hint={[doc.issueType, doc.priority, doc.dueDate ? `hạn ${formatDate(doc.dueDate)}` : null].filter(Boolean).join(' · ')} />
        <StatCard
          label="MR"
          value={liveMrs.length}
          hint={
            <>
              {liveMrs.filter((mr) => mr.state === 'opened').length} mở · {liveMrs.filter((mr) => mr.state === 'merged').length} đã merge
              {liveMrs.length > 0 && (
                <span className="stat-links">
                  {liveMrs.slice(0, 3).map((mr) => (
                    <a key={mr.id} href={mr.url} target="_blank" rel="noreferrer" className="md-ref">
                      {mr.ref} ↗
                    </a>
                  ))}
                  {liveMrs.length > 3 && <span>+{liveMrs.length - 3}</span>}
                </span>
              )}
            </>
          }
        />
        <StatCard label="Bot review đang mở" value={botOpen} tone="danger" hint="issue chưa xử lý trên MR đang mở" />
      </section>

      <Journey group={doc.group} mrs={doc.mrs} />

      <TabPanel name="tong-quan">
        <section className="ai-panel">
          {explanation ? (
            <>
              <p className="eyebrow">
                AI tóm tắt · {explanation.model} · {formatDateTime(explanation.createdAt)}
                {explanation.stale ? ' · task đã thay đổi, đang cập nhật lại' : ''}
              </p>
              <p className="ai-lead">{explanation.result.tom_tat}</p>
              <div className="ai-grid">
                <div className="ai-block">
                  <h3>Nói cho dễ hiểu</h3>
                  <p>{explanation.result.dien_giai}</p>
                </div>
                <div className="ai-block">
                  <h3>Hiện trạng</h3>
                  <p>{explanation.result.hien_trang}</p>
                  <p className="waiting">{WAITING_LABEL[explanation.result.dang_cho]}</p>
                </div>
                {explanation.result.viec_con_lai.length > 0 && (
                  <div className="ai-block">
                    <h3>Việc còn lại</h3>
                    <ul>
                      {explanation.result.viec_con_lai.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {explanation.result.rui_ro.length > 0 && (
                  <div className="ai-block is-risk">
                    <h3>Rủi ro, điểm vướng</h3>
                    <ul>
                      {explanation.result.rui_ro.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
              {explanation.result.thuat_ngu.length > 0 && (
                <dl className="terms">
                  {explanation.result.thuat_ngu.map((term) => (
                    <div key={term.goc}>
                      <dt>{term.goc}</dt>
                      <dd>{term.vi}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <p className="hint">AI chỉ diễn giải. Trạng thái, ngày và số liệu ở các ô phía trên do hệ thống tính từ Backlog/GitLab.</p>
            </>
          ) : (
            <p className="empty">Chưa có bản diễn giải. {ai.pending ? 'AI đang xử lý.' : ''}</p>
          )}
          <h2 className="eyebrow section-label">Mô tả (bản dịch)</h2>
          <Translated unit={view.description} fallback={doc.description || '(Không có mô tả)'} render={render} />
        </section>
      </TabPanel>

      <TabPanel name="noi-dung">
        <section className="bilingual">
          <div className="bilingual-head">
            <span className="eyebrow">Bản gốc</span>
            <span className="eyebrow">Bản dịch tiếng Việt</span>
          </div>
          {[...view.summary.segments, ...view.description.segments].map((segment, index) => (
            <div key={index} className={`bilingual-row${index === 0 ? ' is-title' : ''}`}>
              <Prose text={segment.original} render={render} />
              {segment.vi === null ? <p className="hint">Đang chờ dịch…</p> : <Prose text={segment.vi} muted={!segment.translated} render={render} />}
            </div>
          ))}
          {view.description.segments.length === 0 && <p className="empty">Task không có mô tả.</p>}
        </section>
      </TabPanel>

      <TabPanel name="dong-thoi-gian">
        <ol className="timeline">
          {!doc.commentsSynced && <p className="hint">Đang lấy comment của task này từ Backlog…</p>}
          {view.timeline.map((event, index) => (
            <li key={index} className={`timeline-item is-${event.kind}`}>
              <span className="timeline-dot" />
              <div className="timeline-body">
                <p className="timeline-head">
                  <strong>{event.url ? <a href={event.url} target="_blank" rel="noreferrer">{event.title}</a> : event.title}</strong>
                  {event.who && <span> · {event.who}</span>}
                  <span className="age">{formatDateTime(event.at)}</span>
                </p>
                {event.lines?.map((line) => (
                  <p key={line} className="row-sub">
                    {line}
                  </p>
                ))}
                {event.body && <Translated unit={event.body} fallback={event.body.segments.map((segment) => segment.original).join('\n\n')} render={render} />}
              </div>
            </li>
          ))}
        </ol>
      </TabPanel>

      <TabPanel name="mr">
        <section className="mr-list">
          {doc.mrs.length === 0 && <p className="empty">Chưa thấy MR nào có mã {doc.issueKey} trong tên nhánh, tiêu đề, hoặc link trong Backlog.</p>}
          {[...liveMrs, ...doc.mrs.filter((mr) => mr.state === 'closed')].map((mr) => (
            <MrCard key={mr.id} mr={mr} />
          ))}
        </section>
      </TabPanel>
    </TabsProvider>
  );
}
