import { config } from './config.ts';

// Chỉ đọc. GitLab của team chạy http:// nên token đi không mã hóa: chỉ dùng token scope read_api,
// không log header/URL, và không theo redirect (tránh gửi token sang host khác).

export interface GitlabProject {
  id: number;
  path_with_namespace: string;
  name: string;
  web_url: string;
  default_branch: string | null;
  last_activity_at: string | null;
}

export interface GitlabMergeRequest {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  state: 'opened' | 'closed' | 'merged' | 'locked';
  draft: boolean;
  source_branch: string;
  target_branch: string;
  author: { username: string; name: string } | null;
  labels: string[];
  web_url: string;
  created_at: string;
  updated_at: string;
  merged_at: string | null;
  closed_at: string | null;
  merge_commit_sha: string | null;
  squash_commit_sha: string | null;
  sha: string | null;
}

export interface GitlabPipeline {
  id: number;
  project_id: number;
  ref: string;
  sha: string;
  status: string;
  web_url: string;
  created_at: string;
  updated_at: string;
}

export class GitlabError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'GitlabError';
    this.status = status;
  }
}

const MAX_RETRIES = 3;
const MAX_PAGES = 200;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function waitMs(response: Response): number {
  const retryAfter = Number(response.headers.get('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, 60_000);
  const resetAt = Number(response.headers.get('ratelimit-reset'));
  if (Number.isFinite(resetAt) && resetAt > 0) return Math.min(Math.max(resetAt * 1000 - Date.now(), 1000), 60_000);
  return 5000;
}

async function fetchOnce(url: URL, label: string): Promise<Response> {
  if (!config.gitlab.token) throw new GitlabError('GITLAB_TOKEN chưa được cấu hình');
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { 'PRIVATE-TOKEN': config.gitlab.token, accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new GitlabError(`Không gọi được GitLab ${label}`);
    }
    if (response.status === 429 && attempt < MAX_RETRIES) {
      await sleep(waitMs(response));
      continue;
    }
    if (!response.ok) throw new GitlabError(`GitLab ${label} trả về HTTP ${response.status}`, response.status);
    // Sắp chạm giới hạn thì chờ tới lúc reset thay vì để bị 429.
    const remaining = Number(response.headers.get('ratelimit-remaining'));
    if (response.headers.has('ratelimit-remaining') && remaining < 5) await sleep(waitMs(response));
    return response;
  }
}

function buildUrl(pathname: string, params: Record<string, string | number | boolean> = {}): URL {
  const url = new URL(`${config.gitlab.baseUrl}/api/v4${pathname}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
  return url;
}

// label chỉ là đường dẫn API (không có query), dùng trong thông báo lỗi.
export async function get<T>(pathname: string, params: Record<string, string | number | boolean> = {}): Promise<T> {
  const response = await fetchOnce(buildUrl(pathname, params), pathname);
  return (await response.json()) as T;
}

/** Trả từng trang, phân trang theo header x-next-page. */
export async function* pages<T>(pathname: string, params: Record<string, string | number | boolean> = {}): AsyncGenerator<T[]> {
  const url = buildUrl(pathname, { per_page: 100, ...params });
  for (let page = 1; page <= MAX_PAGES; page++) {
    url.searchParams.set('page', String(page));
    const response = await fetchOnce(url, pathname);
    const items = (await response.json()) as T[];
    if (items.length > 0) yield items;
    const next = response.headers.get('x-next-page');
    if (!next || Number(next) !== page + 1) return;
  }
}

export async function getAll<T>(pathname: string, params: Record<string, string | number | boolean> = {}): Promise<T[]> {
  const out: T[] = [];
  for await (const page of pages<T>(pathname, params)) out.push(...page);
  return out;
}

const group = () => encodeURIComponent(config.gitlab.group);

export const getVersion = () => get<{ version: string }>('/version');

export const listGroupProjects = () =>
  getAll<GitlabProject>(`/groups/${group()}/projects`, { include_subgroups: true, archived: false, simple: true });

export const groupMergeRequestPages = (updatedAfter: string) =>
  pages<GitlabMergeRequest>(`/groups/${group()}/merge_requests`, {
    scope: 'all',
    state: 'all',
    updated_after: updatedAfter,
    order_by: 'updated_at',
    sort: 'asc',
  });

export const listPipelines = (projectId: number, params: Record<string, string | number>) =>
  get<GitlabPipeline[]>(`/projects/${projectId}/pipelines`, { per_page: 100, ...params });

/** Các nhánh đang chứa commit (để biết MR đã lên develop/uat/production chưa). */
export async function branchesContaining(projectId: number, sha: string): Promise<string[]> {
  const refs = await getAll<{ name: string }>(`/projects/${projectId}/repository/commits/${encodeURIComponent(sha)}/refs`, {
    type: 'branch',
  });
  return refs.map((ref) => ref.name);
}

export interface GitlabNote {
  author: { username: string };
  body: string;
  system: boolean;
  created_at: string;
}

export const listMrNotes = (projectId: number, iid: number) =>
  getAll<GitlabNote>(`/projects/${projectId}/merge_requests/${iid}/notes`, { sort: 'asc', order_by: 'created_at' });
