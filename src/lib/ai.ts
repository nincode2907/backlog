import http from 'node:http';
import { config } from './config.ts';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatResult {
  content: string;
  promptTokens: number | null;
  completionTokens: number | null;
  latencyMs: number;
}

export class AiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'AiError';
    this.status = status;
  }
}

// Host header chỉ được đặt khi gọi gateway local, giống cách soul-core kết nối codex-server.
const LOCAL_HOSTNAMES = new Set(['host.docker.internal', 'localhost', '127.0.0.1']);

interface CompletionBody {
  choices?: Array<{ message?: { content?: unknown } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { code?: string };
}

function send(messages: ChatMessage[]): Promise<ChatResult> {
  const { baseUrl, model, reasoningEffort, hostHeader, apiKey, timeoutMs } = config.ai;
  const url = new URL(`${baseUrl}/chat/completions`);
  if (url.protocol !== 'http:') throw new AiError('AI_BASE_URL chỉ hỗ trợ gateway local qua http');
  if (hostHeader && !LOCAL_HOSTNAMES.has(url.hostname)) {
    throw new AiError('AI_HOST_HEADER chỉ dùng được với endpoint local');
  }

  // Gateway Codex từ chối max_tokens và temperature khác 0, nên không gửi hai trường này.
  const payload = JSON.stringify({ model, messages, ...(reasoningEffort && { reasoning_effort: reasoningEffort }) });
  const started = Date.now();

  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        timeout: timeoutMs,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          ...(hostHeader && { host: hostHeader }),
          ...(apiKey && { authorization: `Bearer ${apiKey}` }),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const status = response.statusCode ?? 0;
          let body: CompletionBody = {};
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as CompletionBody;
          } catch {
            // body không phải JSON: xử lý ở nhánh lỗi bên dưới
          }
          if (status !== 200) {
            // 429 = hàng đợi gateway đầy; không đính kèm nội dung phản hồi vì có thể chứa dữ liệu.
            reject(new AiError(`Gateway AI trả về HTTP ${status}${body.error?.code ? ` (${body.error.code})` : ''}`, status));
            return;
          }
          const content = body.choices?.[0]?.message?.content;
          if (typeof content !== 'string' || !content.trim()) {
            reject(new AiError('Gateway AI trả về câu trả lời rỗng hoặc sai định dạng', status));
            return;
          }
          resolve({
            content: content.trim(),
            promptTokens: body.usage?.prompt_tokens ?? null,
            completionTokens: body.usage?.completion_tokens ?? null,
            latencyMs: Date.now() - started,
          });
        });
      },
    );
    request.on('timeout', () => request.destroy(new AiError(`Gateway AI không phản hồi sau ${timeoutMs / 1000} giây`)));
    request.on('error', (error) => reject(error instanceof AiError ? error : new AiError('Không kết nối được gateway AI')));
    request.end(payload);
  });
}

// Gateway chạy tối đa 2 request cùng lúc và dùng chung với app khác (soul-core), nên chỉ gửi tuần tự từng request.
let tail: Promise<unknown> = Promise.resolve();

export function chat(messages: ChatMessage[]): Promise<ChatResult> {
  const run = tail.then(() => send(messages));
  tail = run.catch(() => undefined);
  return run;
}
