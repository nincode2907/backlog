import { AiMonitor } from '@/components/AiMonitor';
import { config } from '@/lib/config';
import { getLiveStatus } from '@/lib/status';

export const metadata = { title: 'AI và đồng bộ' };

export default function AiPage() {
  return (
    <>
      <header className="page-head">
        <div className="page-head-top">
          <span className="chip">AI</span>
          <span className="eyebrow">
            {config.ai.model} · reasoning {config.ai.reasoningEffort} · tự cập nhật mỗi 3 giây
          </span>
        </div>
        <h1>AI và đồng bộ</h1>
        <p className="lede">
          Worker đồng bộ Backlog và GitLab mỗi {config.syncIntervalMs / 60_000} phút. Song song, AI dịch và diễn giải từng task một: task Nin vừa mở được
          làm trước, sau đó tới task chưa đóng có cập nhật trong {config.ai.autoDays} ngày.
        </p>
      </header>
      <AiMonitor initial={getLiveStatus(undefined, 20)} />
    </>
  );
}
