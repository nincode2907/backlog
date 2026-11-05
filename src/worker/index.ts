import { config } from '../lib/config.ts';
import { setState } from '../lib/db.ts';
import { rebuildLinks } from '../lib/links.ts';
import { syncBacklog } from '../lib/sync-backlog.ts';
import { syncComments } from '../lib/sync-comments.ts';
import { syncGitlab } from '../lib/sync-gitlab.ts';

const once = process.argv.includes('--once');
const log = (message: string) => console.log(`[${new Date().toISOString()}] ${message}`);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Mỗi nguồn ghi trạng thái riêng (<name>_last_ok_at / _last_error) để UI báo đúng nguồn nào lỗi.
async function phase(name: string, work: () => Promise<string | null>): Promise<boolean> {
  setState(`${name}_last_attempt_at`, new Date().toISOString());
  try {
    const problem = await work();
    setState(`${name}_last_error`, problem ?? '');
    if (!problem) setState(`${name}_last_ok_at`, new Date().toISOString());
    return !problem;
  } catch (error) {
    setState(`${name}_last_error`, errorText(error));
    log(`${name}: thất bại: ${errorText(error)}`);
    return false;
  }
}

async function runSync(): Promise<boolean> {
  const backlogOk = await phase('backlog', async () => {
    const summary = await syncBacklog(log);
    const failed = summary.failedProjects.length;
    log(`Backlog: ${summary.projects} project, ${summary.issues} task, ${failed} lỗi`);
    return failed ? `Lỗi ở ${failed} project: ${summary.failedProjects.join(', ')}` : null;
  });

  const commentsOk = await phase('comments', async () => {
    const summary = await syncComments(log);
    log(`Comment: ${summary.issues} task, ${summary.comments} comment, còn ${summary.remaining} task chờ, ${summary.failed} lỗi`);
    return summary.failed ? `Không lấy được comment của ${summary.failed} task` : null;
  });

  const gitlabOk = config.gitlab.token
    ? await phase('gitlab', async () => {
        const summary = await syncGitlab(log);
        log(
          `GitLab: ${summary.projects} project, ${summary.mergeRequests} MR cập nhật, ${summary.pipelines} pipeline, ` +
            `${summary.stagesChecked} MR kiểm tra nhánh`,
        );
        return null;
      })
    : (log('GitLab: bỏ qua vì chưa có GITLAB_TOKEN'), true);

  try {
    log(`Liên kết task–MR: ${rebuildLinks()}`);
  } catch (error) {
    log(`Liên kết task–MR thất bại: ${errorText(error)}`);
  }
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
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

log(`Worker khởi động, sync mỗi ${config.syncIntervalMs / 60_000} phút`);
const loop = async () => {
  await runSync();
  if (!stopping) timer = setTimeout(loop, config.syncIntervalMs);
};
await loop();
