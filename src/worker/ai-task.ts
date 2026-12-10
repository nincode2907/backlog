// Chạy AI cho một task để kiểm tra: node src/worker/ai-task.ts CR-1519
import { processTask } from '../lib/ai-tasks.ts';

const key = process.argv[2];
if (!key) {
  console.error('Cách dùng: node src/worker/ai-task.ts <MÃ-TASK>');
  process.exit(1);
}
const started = Date.now();
try {
  const result = await processTask(key.toUpperCase());
  console.log(result ? `OK ${result.issueKey}: dịch ${result.translated} đoạn, diễn giải: ${result.explained}` : 'Không có việc (đã đủ bản dịch và diễn giải, hoặc không tìm thấy task)');
  console.log(`${Math.round((Date.now() - started) / 1000)} giây`);
} catch (error) {
  console.error(`LỖI: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
