import { config } from './config.ts';
import { getDb, getState, inTransaction, setState } from './db.ts';
import { branchesContaining, getVersion, groupMergeRequestPages, listGroupProjects, listMrNotes, listPipelines, type GitlabPipeline } from './gitlab.ts';
import { parseReview } from './review-parse.ts';
import type { ChangeItem } from './changes.ts';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

// Thứ hạng nhánh môi trường. Team dùng develop → uat|master|ci → production|prod.
export const ENV_RANK: Record<string, number> = {
  develop: 1,
  dev: 1,
  ci: 2,
  uat: 2,
  staging: 2,
  master: 2,
  main: 2,
  production: 3,
  prod: 3,
};

export interface GitlabSummary {
  projects: number;
  mergeRequests: number;
  pipelines: number;
  stagesChecked: number;
  reviews: number;
  /** MR mới, merge, đóng hoặc cập nhật so với lần trước (kèm link). */
  changedMrs: ChangeItem[];
}

type Log = (message: string) => void;

const isoMinus = (iso: string, ms: number) => new Date(new Date(iso).getTime() - ms).toISOString();

async function syncProjects(syncedAt: string): Promise<number> {
  const db = getDb();
  const projects = await listGroupProjects();
  const upsert = db.prepare(
    `INSERT INTO gl_projects (id, path, name, web_url, default_branch, last_activity_at, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET path = excluded.path, name = excluded.name, web_url = excluded.web_url,
       default_branch = excluded.default_branch, last_activity_at = excluded.last_activity_at, synced_at = excluded.synced_at`,
  );
  inTransaction(db, () => {
    for (const p of projects) upsert.run(p.id, p.path_with_namespace, p.name, p.web_url, p.default_branch, p.last_activity_at, syncedAt);
  });
  return projects.length;
}

async function syncMergeRequests(syncedAt: string, changed: GitlabSummary['changedMrs']): Promise<number> {
  const db = getDb();
  const previous = getState('gitlab_mr_updated_after');
  // Lùi 10 phút để không sót MR cập nhật đúng lúc đang sync.
  const since = previous ? isoMinus(previous, 10 * 60_000) : new Date(Date.now() - config.gitlab.initialDays * DAY_MS).toISOString();
  const upsert = db.prepare(
    `INSERT INTO gl_merge_requests (id, project_id, iid, title, state, draft, source_branch, target_branch, author_username,
                                    author_name, labels, web_url, created_at, updated_at, merged_at, closed_at, merge_sha, synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET title = excluded.title, state = excluded.state, draft = excluded.draft,
       source_branch = excluded.source_branch, target_branch = excluded.target_branch, labels = excluded.labels,
       updated_at = excluded.updated_at, merged_at = excluded.merged_at, closed_at = excluded.closed_at,
       merge_sha = excluded.merge_sha, synced_at = excluded.synced_at`,
  );

  const before = db.prepare('SELECT updated_at AS updatedAt, state FROM gl_merge_requests WHERE id = ?');
  const pathOf = db.prepare('SELECT path FROM gl_projects WHERE id = ?');
  let count = 0;
  let maxUpdated = previous ?? since;
  for await (const page of groupMergeRequestPages(since)) {
    inTransaction(db, () => {
      for (const mr of page) {
        const old = before.get(mr.id) as { updatedAt: string; state: string } | undefined;
        if (previous && old?.updatedAt !== mr.updated_at) {
          const path = (pathOf.get(mr.project_id) as { path: string } | undefined)?.path ?? String(mr.project_id);
          const kind: ChangeItem['kind'] = !old
            ? 'mr_opened'
            : old.state !== mr.state && mr.state === 'merged'
              ? 'mr_merged'
              : old.state !== mr.state && mr.state === 'closed'
                ? 'mr_closed'
                : 'mr_updated';
          changed.push({ kind, ref: `${path.split('/').pop()}!${mr.iid}`, url: mr.web_url, title: mr.title, who: mr.author?.name ?? null, to: mr.state });
        }
        upsert.run(
          mr.id,
          mr.project_id,
          mr.iid,
          mr.title,
          mr.state,
          mr.draft ? 1 : 0,
          mr.source_branch,
          mr.target_branch,
          mr.author?.username ?? null,
          mr.author?.name ?? null,
          JSON.stringify(mr.labels ?? []),
          mr.web_url,
          mr.created_at,
          mr.updated_at,
          mr.merged_at,
          mr.closed_at,
          // Merge kiểu fast-forward không có merge commit: dùng commit đầu nhánh.
          mr.state === 'merged' ? (mr.merge_commit_sha ?? mr.squash_commit_sha ?? mr.sha) : null,
          syncedAt,
        );
        if (mr.updated_at > maxUpdated) maxUpdated = mr.updated_at;
      }
    });
    count += page.length;
  }
  setState('gitlab_mr_updated_after', maxUpdated);
  return count;
}

// Project có CI hay không: kiểm tra lại mỗi ngày, chỉ với project có hoạt động gần đây.
async function detectCi(): Promise<void> {
  const db = getDb();
  const activeSince = new Date(Date.now() - config.gitlab.initialDays * DAY_MS).toISOString();
  const checkBefore = new Date(Date.now() - DAY_MS).toISOString();
  const rows = db
    .prepare(
      `SELECT id FROM gl_projects WHERE last_activity_at >= ? AND (ci_checked_at IS NULL OR ci_checked_at < ?)`,
    )
    .all(activeSince, checkBefore) as Array<{ id: number }>;
  const update = db.prepare('UPDATE gl_projects SET has_ci = ?, ci_checked_at = ? WHERE id = ?');
  for (const { id } of rows) {
    const latest = await listPipelines(id, { per_page: 1 });
    update.run(latest.length > 0 ? 1 : 0, new Date().toISOString(), id);
  }
}

async function syncPipelines(): Promise<number> {
  const db = getDb();
  const projects = db.prepare('SELECT id FROM gl_projects WHERE has_ci = 1').all() as Array<{ id: number }>;
  const upsert = db.prepare(
    `INSERT INTO gl_pipelines (id, project_id, ref, sha, status, web_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
  );
  let count = 0;
  for (const { id } of projects) {
    const key = `gitlab_pipelines_updated_after:${id}`;
    const previous = getState(key);
    const since = previous ? isoMinus(previous, 10 * 60_000) : new Date(Date.now() - 30 * DAY_MS).toISOString();
    let maxUpdated = previous ?? since;
    for (let page = 1; page <= 20; page++) {
      const list: GitlabPipeline[] = await listPipelines(id, { updated_after: since, order_by: 'updated_at', sort: 'asc', page });
      inTransaction(db, () => {
        for (const p of list) {
          upsert.run(p.id, id, p.ref, p.sha, p.status, p.web_url, p.created_at, p.updated_at);
          if (p.updated_at > maxUpdated) maxUpdated = p.updated_at;
        }
      });
      count += list.length;
      if (list.length < 100) break;
    }
    setState(key, maxUpdated);
  }
  return count;
}

// MR đã merge: hỏi GitLab nhánh nào chứa merge commit. Lên production rồi thì thôi không hỏi nữa.
async function checkStages(log: Log): Promise<number> {
  const db = getDb();
  const now = Date.now();
  const rows = db
    .prepare(
      `SELECT id, project_id AS projectId, merge_sha AS sha, merged_at AS mergedAt, stage_checked_at AS checkedAt
       FROM gl_merge_requests
       WHERE state = 'merged' AND merge_sha IS NOT NULL AND stage_rank < 3 AND merged_at >= ?
       ORDER BY merged_at DESC`,
    )
    .all(new Date(now - config.gitlab.initialDays * DAY_MS).toISOString()) as Array<{ id: number; projectId: number; sha: string; mergedAt: string; checkedAt: string | null }>;

  // MR mới merge kiểm tra mỗi giờ, MR cũ hơn 14 ngày kiểm tra mỗi ngày.
  const due = rows.filter((row) => {
    if (!row.checkedAt) return true;
    const interval = now - new Date(row.mergedAt).getTime() < 14 * DAY_MS ? HOUR_MS : DAY_MS;
    return now - new Date(row.checkedAt).getTime() >= interval;
  });

  const update = db.prepare('UPDATE gl_merge_requests SET env_branches = ?, stage_rank = ?, stage_checked_at = ? WHERE id = ?');
  let checked = 0;
  for (const row of due.slice(0, 300)) {
    try {
      const branches = (await branchesContaining(row.projectId, row.sha)).filter((name) => name in ENV_RANK);
      branches.sort((a, b) => ENV_RANK[a] - ENV_RANK[b]);
      const rank = branches.reduce((max, name) => Math.max(max, ENV_RANK[name]), 0);
      update.run(JSON.stringify(branches), rank, new Date().toISOString(), row.id);
      checked++;
    } catch (error) {
      // Commit có thể đã mất (force push); ghi lại thời điểm để không hỏi liên tục.
      update.run('[]', 0, new Date().toISOString(), row.id);
      log(`GitLab: không kiểm tra được nhánh của MR ${row.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (due.length > 300) log(`GitLab: còn ${due.length - 300} MR chờ kiểm tra nhánh ở vòng sau`);
  return checked;
}

// Kết quả bot ai-review: chỉ đọc lại note khi MR có nhãn ai-review và đã thay đổi kể từ lần đọc trước.
async function syncReviews(log: Log): Promise<number> {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT m.id, m.project_id AS projectId, m.iid, m.updated_at AS updatedAt
       FROM gl_merge_requests m LEFT JOIN gl_mr_reviews r ON r.mr_id = m.id
       WHERE m.labels LIKE '%ai-review::%' AND m.state <> 'closed' AND (r.mr_id IS NULL OR r.mr_updated_at <> m.updated_at)
       ORDER BY m.updated_at DESC
       LIMIT 150`,
    )
    .all() as Array<{ id: number; projectId: number; iid: number; updatedAt: string }>;
  const upsert = db.prepare(
    `INSERT INTO gl_mr_reviews (mr_id, mr_updated_at, items, fetched_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(mr_id) DO UPDATE SET mr_updated_at = excluded.mr_updated_at, items = excluded.items, fetched_at = excluded.fetched_at`,
  );
  let count = 0;
  for (const row of rows) {
    try {
      const notes = await listMrNotes(row.projectId, row.iid);
      const items = parseReview(
        notes.filter((note) => !note.system).map((note) => ({ author: note.author.username, body: note.body, createdAt: note.created_at })),
      );
      upsert.run(row.id, row.updatedAt, JSON.stringify(items), new Date().toISOString());
      count++;
    } catch (error) {
      log(`GitLab: không đọc được review của MR ${row.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return count;
}

export async function syncGitlab(log: Log = console.log): Promise<GitlabSummary> {
  // Kiểm tra phiên bản mỗi ngày một lần; các endpoint dùng ở đây có từ GitLab 13 trở lên.
  const versionCheckedAt = getState('gitlab_version_checked_at');
  if (!versionCheckedAt || Date.now() - new Date(versionCheckedAt).getTime() > DAY_MS) {
    const { version } = await getVersion();
    const major = Number(version.split('.')[0]);
    if (!(major >= 13)) throw new Error(`GitLab ${version} quá cũ (cần 13 trở lên)`);
    setState('gitlab_version', version);
    setState('gitlab_version_checked_at', new Date().toISOString());
  }

  const syncedAt = new Date().toISOString();
  const projects = await syncProjects(syncedAt);
  const changedMrs: GitlabSummary['changedMrs'] = [];
  const mergeRequests = await syncMergeRequests(syncedAt, changedMrs);
  await detectCi();
  const pipelines = await syncPipelines();
  const stagesChecked = await checkStages(log);
  const reviews = await syncReviews(log);
  return { projects, mergeRequests, pipelines, stagesChecked, reviews, changedMrs };
}
