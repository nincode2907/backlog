# backlog-local

Dashboard local tổng hợp dự án và task từ Backlog (`datan.backlog.com`) và GitLab (`gitlab.datanext.jp`, group `datanext-dev`), chạy bằng Docker. Chỉ đọc, không ghi ngược lại hai hệ thống.

```text
Backlog API ─┐
             ├─► worker (sync mỗi 5 phút) ──► SQLite (volume) ◄── web (Next.js, :16000)
GitLab API ──┘
```

Mỗi vòng sync: task Backlog → comment (lịch sử trạng thái) → GitLab (project, MR, pipeline, nhánh môi trường chứa MR) → liên kết task–MR.

## Chạy bằng Docker

```bash
cp .env.example .env      # điền BACKLOG_API_KEY (Backlog: Personal settings → API)
docker compose up -d --build
open http://127.0.0.1:16000
docker compose logs -f worker
```

Sửa `.env` xong chạy lại `docker compose up -d` để container nhận cấu hình mới.

## AI

Dùng codex-server (`gpt-6-luna`, reasoning `low`) qua `http://host.docker.internal:15600/v1` kèm header `Host: codex-server.localhost`, cùng cách soul-core kết nối. Không cần sửa gateway. Kiểm tra:

```bash
docker compose run --rm --no-deps worker node src/worker/ai-check.ts
```

- Gateway Codex từ chối `max_tokens` và `temperature`, nên client không gửi hai trường này.
- Gateway chỉ chạy 2 request cùng lúc và dùng chung với soul-core, nên client gửi tuần tự từng request. HTTP 429 nghĩa là hàng đợi gateway đầy.
- Nội dung task gửi qua Codex CLI đã đăng nhập ChatGPT, tức là đi ra khỏi máy.

## Chạy local không Docker

Cần Node 24 (shell mặc định có thể là Node 16, kiểm tra bằng `node -v`).

```bash
npm ci
DATA_DIR=./data-demo npm run seed:demo   # dữ liệu giả để xem giao diện
DATA_DIR=./data-demo npm run dev         # http://127.0.0.1:16000
npm run sync                             # sync một lần với dữ liệu thật (cần .env)
npm run typecheck
```

## Liên kết task–MR và "Cần chú ý"

- Mã task (`CR-1234`, không phân biệt hoa thường) trong **tên nhánh** hoặc **tiêu đề MR**, hoặc link MR dán trong mô tả/comment Backlog. Không đọc mô tả MR vì thường nhắc task liên quan.
- MR đã merge: hỏi GitLab các nhánh chứa merge commit để biết đã vào `develop` / `uat|master` / `production`. Vào production rồi thì không hỏi lại.
- Team không dùng trường reviewer của GitLab; review đi qua bot với nhãn `ai-review::*`. Chỉ kaimono-neo có CI.
- Loại bất thường và ngưỡng: xem `RULE_*` trong `.env.example`. Task tồn đọng cũ (không cập nhật quá 180 ngày) ẩn mặc định.

## Ghi chú

- `.env` và `data*/` không được commit. API key chỉ nằm trong `.env`; mã không bao giờ log URL chứa key.
- "Đã đóng" là status có ID trong `BACKLOG_CLOSED_STATUS_IDS` (mặc định `4`). Nếu space dùng status tùy chỉnh thì cần chỉnh.
- Sync tăng dần theo `updatedSince` (Backlog chỉ nhận theo ngày, nên lùi 1 ngày để không sót). Task bị xóa trên Backlog chưa được dọn khỏi DB local.
- Port `16000` thuộc block `16000–16099`, đã đăng ký trong Dev Hub registry (`proxy_enabled: false`).
