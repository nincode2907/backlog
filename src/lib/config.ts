const positiveNumber = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return value?.trim() && Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const idList = (value: string | undefined, fallback: number[]) => {
  const ids = (value || '')
    .split(',')
    .map((id) => Number(id.trim()))
    .filter((id) => Number.isInteger(id) && id > 0);
  return ids.length > 0 ? ids : fallback;
};

export const config = {
  dataDir: process.env.DATA_DIR || './data',
  backlog: {
    spaceUrl: (process.env.BACKLOG_SPACE_URL || 'https://datan.backlog.com').replace(/\/+$/, ''),
    apiKey: process.env.BACKLOG_API_KEY || '',
    initialSince: process.env.BACKLOG_INITIAL_SINCE || '',
    // Quy trình của team: 未対応(1) → 処理中(2) → 処理済み(3, dev xong, chờ nghiệm thu) → 完了(4).
    closedStatusIds: idList(process.env.BACKLOG_CLOSED_STATUS_IDS, [4]),
    doingStatusIds: idList(process.env.BACKLOG_DOING_STATUS_IDS, [2]),
    reviewStatusIds: idList(process.env.BACKLOG_REVIEW_STATUS_IDS, [3]),
    todoStatusIds: idList(process.env.BACKLOG_TODO_STATUS_IDS, [1]),
    // Comment chỉ lấy cho task cập nhật trong khoảng này; mỗi vòng sync lấy tối đa N task để không chặn vòng lặp.
    commentDays: positiveNumber(process.env.BACKLOG_COMMENT_DAYS, 180),
    commentBatch: positiveNumber(process.env.BACKLOG_COMMENT_BATCH, 300),
  },
  gitlab: {
    baseUrl: (process.env.GITLAB_BASE_URL || 'http://gitlab.datanext.jp').replace(/\/+$/, ''),
    token: process.env.GITLAB_TOKEN || '',
    group: process.env.GITLAB_GROUP || 'datanext-dev',
    // Lần sync đầu lấy MR cập nhật trong N ngày gần nhất.
    initialDays: positiveNumber(process.env.GITLAB_INITIAL_DAYS, 180),
  },
  // Ngưỡng phát hiện bất thường (Nin đã chốt 05/11/2026).
  rules: {
    doingNoMrDays: positiveNumber(process.env.RULE_DOING_NO_MR_DAYS, 5),
    reviewWaitDays: positiveNumber(process.env.RULE_REVIEW_WAIT_DAYS, 14),
    mrIdleDays: positiveNumber(process.env.RULE_MR_IDLE_DAYS, 7),
    pipelineRedHours: positiveNumber(process.env.RULE_PIPELINE_RED_HOURS, 24),
    botReviewHours: positiveNumber(process.env.RULE_BOT_REVIEW_HOURS, 24),
    staleDays: positiveNumber(process.env.RULE_STALE_DAYS, 180),
  },
  ai: {
    baseUrl: (process.env.AI_BASE_URL || 'http://host.docker.internal:15600/v1').replace(/\/+$/, ''),
    model: process.env.AI_MODEL || 'gpt-6-luna',
    reasoningEffort: process.env.AI_REASONING_EFFORT || 'low',
    hostHeader: process.env.AI_HOST_HEADER || '',
    apiKey: process.env.AI_API_KEY || '',
    timeoutMs: positiveNumber(process.env.AI_TIMEOUT_SECONDS, 180) * 1000,
    // Tự dịch/diễn giải nền cho task chưa đóng cập nhật trong N ngày; task Nin mở trên UI luôn được ưu tiên.
    autoEnabled: process.env.AI_AUTO !== '0',
    autoDays: positiveNumber(process.env.AI_AUTO_DAYS, 30),
  },
  // Chu kỳ đồng bộ Backlog + GitLab (phút), mặc định 15.
  syncIntervalMs: positiveNumber(process.env.SYNC_INTERVAL_MINUTES, 15) * 60_000,
};
