import { config } from './config.ts';

export interface BacklogProject {
  id: number;
  projectKey: string;
  name: string;
  archived: boolean;
}

export interface BacklogStatus {
  id: number;
  name: string;
  color: string | null;
  displayOrder: number;
}

export interface BacklogIssue {
  id: number;
  projectId: number;
  issueKey: string;
  summary: string;
  description: string | null;
  status: { id: number; name: string };
  issueType: { name: string } | null;
  priority: { name: string } | null;
  assignee: { id: number; name: string } | null;
  createdUser: { name: string } | null;
  updatedUser: { name: string } | null;
  dueDate: string | null;
  created: string;
  updated: string;
}

export class BacklogError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'BacklogError';
    this.status = status;
  }
}

const PAGE_SIZE = 100;
const MAX_RETRIES = 3;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function retryDelayMs(response: Response): number {
  const resetAt = Number(response.headers.get('x-ratelimit-reset'));
  if (Number.isFinite(resetAt) && resetAt > 0) {
    return Math.min(Math.max(resetAt * 1000 - Date.now(), 1000), 60_000);
  }
  return 5000;
}

// Thông báo lỗi không bao giờ chứa URL vì URL mang theo apiKey.
async function request<T>(pathname: string, params: Array<[string, string]> = []): Promise<T> {
  return (await (await requestRaw(pathname, params)).json()) as T;
}

async function requestRaw(pathname: string, params: Array<[string, string]> = []): Promise<Response> {
  if (!config.backlog.apiKey) throw new BacklogError('BACKLOG_API_KEY chưa được cấu hình');
  const url = new URL(`${config.backlog.spaceUrl}/api/v2${pathname}`);
  for (const [name, value] of params) url.searchParams.append(name, value);
  url.searchParams.set('apiKey', config.backlog.apiKey);

  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new BacklogError(`Không gọi được Backlog ${pathname}`);
    }
    if (response.status === 429 && attempt < MAX_RETRIES) {
      await sleep(retryDelayMs(response));
      continue;
    }
    if (!response.ok) throw new BacklogError(`Backlog ${pathname} trả về HTTP ${response.status}`, response.status);
    return response;
  }
}

// all=true (toàn bộ project của space) chỉ dành cho admin; tài khoản thường bị 403 nên lấy các project mình tham gia.
export async function listProjects(): Promise<BacklogProject[]> {
  try {
    return await request<BacklogProject[]>('/projects', [['all', 'true']]);
  } catch (error) {
    if (error instanceof BacklogError && error.status === 403) return request<BacklogProject[]>('/projects');
    throw error;
  }
}

export const listStatuses = (projectId: number) => request<BacklogStatus[]>(`/projects/${projectId}/statuses`);

/** Trả từng trang issue, mới cập nhật trước. `updatedSince` là yyyy-MM-dd (Backlog chỉ nhận theo ngày). */
export async function* listIssuePages(projectId: number, updatedSince?: string): AsyncGenerator<BacklogIssue[]> {
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const params: Array<[string, string]> = [
      ['projectId[]', String(projectId)],
      ['count', String(PAGE_SIZE)],
      ['offset', String(offset)],
      ['sort', 'updated'],
      ['order', 'desc'],
    ];
    if (updatedSince) params.push(['updatedSince', updatedSince]);
    const page = await request<BacklogIssue[]>('/issues', params);
    if (page.length > 0) yield page;
    if (page.length < PAGE_SIZE) return;
  }
}

export interface BacklogComment {
  id: number;
  content: string | null;
  changeLog: Array<{ field: string; newValue: string | null; originalValue: string | null }> | null;
  createdUser: { name: string } | null;
  created: string;
  updated: string;
}

/** Toàn bộ comment của task, cũ trước. Backlog trả tối đa 100 mỗi lần nên phân trang theo minId. */
export async function listComments(issueKey: string): Promise<BacklogComment[]> {
  const byId = new Map<number, BacklogComment>();
  let minId: number | undefined;
  for (let page = 0; page < 50; page++) {
    const params: Array<[string, string]> = [
      ['count', String(PAGE_SIZE)],
      ['order', 'asc'],
    ];
    if (minId !== undefined) params.push(['minId', String(minId)]);
    const list = await request<BacklogComment[]>(`/issues/${encodeURIComponent(issueKey)}/comments`, params);
    for (const comment of list) byId.set(comment.id, comment);
    if (list.length < PAGE_SIZE) break;
    minId = list[list.length - 1].id;
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

export interface BacklogAttachment {
  id: number;
  name: string;
  size: number;
}

export const listAttachments = (issueKey: string) =>
  request<BacklogAttachment[]>(`/issues/${encodeURIComponent(issueKey)}/attachments`);

/** Tải nội dung một tệp đính kèm (chỉ đọc). */
export async function downloadAttachment(issueKey: string, attachmentId: number): Promise<Buffer> {
  const response = await requestRaw(`/issues/${encodeURIComponent(issueKey)}/attachments/${attachmentId}`);
  return Buffer.from(await response.arrayBuffer());
}
