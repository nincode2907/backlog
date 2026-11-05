import { chat } from '../lib/ai.ts';
import { config } from '../lib/config.ts';

try {
  const result = await chat([
    { role: 'user', content: 'Dịch sang tiếng Việt, chỉ trả bản dịch: SEO対策のためtitleとkeywordsとdescriptionを追加' },
  ]);
  console.log(`OK ${config.ai.model} (${result.latencyMs}ms, ${result.promptTokens}+${result.completionTokens} token): ${result.content}`);
} catch (error) {
  console.error(`LỖI: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
