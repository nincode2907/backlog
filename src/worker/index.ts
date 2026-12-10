import { clearTask, processTask, queueSnapshot, recordFailure } from '../lib/ai-tasks.ts';
import { changeTitle, countChanges, topChanges, type ChangeItem } from '../lib/changes.ts';
import { config } from '../lib/config.ts';
import { getDb, logActivity, setState } from '../lib/db.ts';
import { rebuildLinks } from '../lib/links.ts';
import { nextQueuedReport, processReport } from '../lib/report.ts';
import { syncBacklog } from '../lib/sync-backlog.ts';
import { syncComments } from '../lib/sync-comments.ts';
import { syncGitlab } from '../lib/sync-gitlab.ts';
import { loadTaskDoc } from '../lib/task-doc.ts';

const once = process.argv.includes('--once');
const log = (message: string) => console.log(`[${new Date().toISOString()}] ${message}`);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Trạng thái trực tiếp cho trang AI: pha sync đang chạy và việc AI đang làm.
const setPhase = (phase: string) => setState('sync_phase', JSON.stringify({ phase, startedAt: new Date().toISOString() }));
const setAiCurrent = (current: { kind: 'task' | 'report'; key: string; step: string; startedAt: string } | null) =>
  setState('ai_current', current ? JSON.stringify(current) : '');

// Mỗi nguồn ghi trạng thái riêng (<name>_last_ok_at / _last_error) để UI báo đúng nguồn nào lỗi.
async function phase(name: string, work: () => Promise<string | null>): Promise<boolean> {
  setPhase(name);
  setState(`${name}_last_attempt_at`, new Date().toISOString());
  try {
    const problem = await work();
    setState(`${name}_last_error`, problem ?? '');
    if (!problem) setState(`${name}_last_ok_at`, new Date().toISOString());
    return !problem;
  } catch (error) {
    setState(`${name}_last_error`, errorText(error));
    log(`${name}: thất bại: ${errorText(error)}`);
    logActivity('error', `Sync ${name} lỗi`, { message: errorText(error) });
    return false;
  }
}

async function runSync(): Promise<boolean> {
  const startedAt = new Date().toISOString();
  setState('sync_started_at', startedAt);
  let changedKeys: string[] = [];
  let commentIssues = 0;
  const changes: ChangeItem[] = [];

  const backlogOk = await phase('backlog', async () => {
    const summary = await syncBacklog(log);
    changedKeys = summary.changedKeys;
    changes.push(...summary.changes);
    const failed = summary.failedProjects.length;
    log(`Backlog: ${summary.projects} project, ${summary.issues} task (${summary.changedKeys.length} thay đổi), ${failed} lỗi`);
    return failed ? `Lỗi ở ${failed} project: ${summary.failedProjects.join(', ')}` : null;
  });

  const commentsOk = await phase('comments', async () => {
    const summary = await syncComments(log);
    commentIssues = summary.issues;
    changes.push(...summary.changes);
    log(`Comment: ${summary.issues} task, ${summary.comments} comment, còn ${summary.remaining} task chờ, ${summary.failed} lỗi`);
    return summary.failed ? `Không lấy được comment của ${summary.failed} task` : null;
  });

  const gitlabOk = config.gitlab.token
    ? await phase('gitlab', async () => {
        const summary = await syncGitlab(log);
        changes.push(...summary.changedMrs);
        log(
          `GitLab: ${summary.projects} project, ${summary.mergeRequests} MR cập nhật (${summary.changedMrs.length} thay đổi), ` +
            `${summary.pipelines} pipeline, ${summary.stagesChecked} MR kiểm tra nhánh, ${summary.reviews} MR đọc review`,
        );
        return null;
      })
    : (log('GitLab: bỏ qua vì chưa có GITLAB_TOKEN'), true);

  setPhase('links');
  try {
    log(`Liên kết task–MR: ${rebuildLinks()}`);
  } catch (error) {
    log(`Liên kết task–MR thất bại: ${errorText(error)}`);
  }

  const finishedAt = new Date().toISOString();
  setPhase('idle');
  setState('sync_finished_at', finishedAt);
  setState('sync_next_at', new Date(Date.now() + config.syncIntervalMs).toISOString());
  // Bỏ "sửa nội dung" khi task đã có mục cụ thể hơn; gắn mã task cho MR (sau khi đã liên kết lại).
  const specific = new Set(changes.filter((c) => c.key && c.kind !== 'task_updated').map((c) => c.key));
  const taskOfMr = getDb().prepare(
    `SELECT i.issue_key AS key FROM gl_merge_requests m JOIN issue_mr_links l ON l.mr_id = m.id JOIN issues i ON i.id = l.issue_id
     WHERE m.web_url = ? LIMIT 1`,
  );
  const items = changes
    .filter((c) => !(c.kind === 'task_updated' && specific.has(c.key)))
    .map((c) => (c.url && !c.key ? { ...c, key: (taskOfMr.get(c.url) as { key: string } | undefined)?.key } : c));
  logActivity('sync', changeTitle(items), {
    changes: topChanges(items),
    counts: countChanges(items),
    changedKeys: changedKeys.slice(0, 30),
    commentIssues,
    startedAt,
    finishedAt,
    ok: backlogOk && commentsOk && gitlabOk,
  });
  return backlogOk && commentsOk && gitlabOk;
}

if (once) {
  process.exit((await runSync()) ? 0 : 1);
}

let stopping = false;
let timer: NodeJS.Timeout | undefined;
const stop = () => {
  stopping = true;
  clearTimeout(timer);
  setAiCurrent(null);
  setPhase('stopped');
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

async function runReport(reportId: number): Promise<void> {
  const startedAt = new Date().toISOString();
  setAiCurrent({ kind: 'report', key: `#${reportId}`, step: 'Viết nhận định báo cáo', startedAt });
  try {
    await processReport(reportId);
    const seconds = Math.round((Date.now() - Date.parse(startedAt)) / 1000);
    log(`AI báo cáo #${reportId}: xong sau ${seconds} giây`);
    logActivity('report', `Báo cáo #${reportId} xong`, { id: reportId, seconds });
  } catch (error) {
    setState('ai_last_error', `Báo cáo #${reportId}: ${errorText(error)}`);
    log(`AI báo cáo #${reportId}: lỗi ${errorText(error)}`);
    logActivity('error', `Báo cáo #${reportId}: AI lỗi`, { message: errorText(error) });
  }
}

/** Làm một task trong hàng đợi. Trả false nếu hàng đợi trống. */
async function runNextTask(): Promise<boolean> {
  const snapshot = queueSnapshot();
  setState('ai_queue', JSON.stringify(snapshot));
  const next = snapshot.pending[0];
  if (!next) return false;
  const issueId = loadTaskDoc(next.key)?.id;
  const startedAt = new Date().toISOString();
  setAiCurrent({ kind: 'task', key: next.key, step: 'Bắt đầu', startedAt });
  try {
    const result = await processTask(next.key, (step) => setAiCurrent({ kind: 'task', key: next.key, step, startedAt }));
    if (issueId !== undefined) clearTask(issueId);
    const seconds = Math.round((Date.now() - Date.parse(startedAt)) / 1000);
    if (result) {
      setState('ai_last_ok_at', new Date().toISOString());
      setState('ai_last_error', '');
      log(`AI ${result.issueKey}: dịch ${result.translated} đoạn${result.explained ? ', diễn giải' : ''} (${seconds} giây)`);
      logActivity('ai', `AI xong ${result.issueKey}`, { key: result.issueKey, translated: result.translated, explained: result.explained, seconds });
    }
  } catch (error) {
    if (issueId !== undefined) recordFailure(issueId, error);
    setState('ai_last_error', `${next.key}: ${errorText(error)}`);
    log(`AI ${next.key}: lỗi ${errorText(error)}`);
    logActivity('error', `AI lỗi ở ${next.key}`, { key: next.key, message: errorText(error) });
  }
  return true;
}

// Vòng AI chạy song song với vòng sync: mỗi lần một việc, gửi tuần tự (gateway dùng chung với soul-core).
async function aiLoop(): Promise<void> {
  while (!stopping) {
    let worked = false;
    try {
      // Báo cáo Nin vừa yêu cầu được làm trước dịch/diễn giải task.
      const reportId = nextQueuedReport();
      if (reportId !== null) {
        await runReport(reportId);
        worked = true;
      } else {
        worked = await runNextTask();
      }
    } catch (error) {
      log(`AI: lỗi vòng lặp ${errorText(error)}`);
    }
    setAiCurrent(null);
    // Có việc thì nghỉ ngắn để nhường gateway; hết việc thì 30 giây kiểm tra lại.
    await sleep(worked ? 2_000 : 30_000);
  }
}

log(`Worker khởi động, sync mỗi ${config.syncIntervalMs / 60_000} phút`);
setState('sync_interval_ms', String(config.syncIntervalMs));
setAiCurrent(null);
const loop = async () => {
  await runSync();
  if (!stopping) timer = setTimeout(loop, config.syncIntervalMs);
};
void aiLoop();
await loop();
