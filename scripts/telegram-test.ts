// `bun run telegram:test` — sends a sample digest (marked as a test) to TELEGRAM_CHAT_ID.
import { buildMessages } from '../src/lib/alert-run';
import { sampleAlerts } from '../src/lib/alert-sample';
import { sendTelegram } from '../src/lib/telegram';
import { todayInMontevideo } from '../src/lib/dates';

const token = process.env.TELEGRAM_BOT_TOKEN;
const chatId = process.env.TELEGRAM_CHAT_ID;
if (!token || !chatId) {
  console.error('Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID (.env.local).');
  process.exit(1);
}
const today = todayInMontevideo();
const sample = sampleAlerts(today);
for (const m of buildMessages(today, sample)) await sendTelegram({ token, chatId, text: `🧪 <i>Mensaje de prueba</i>\n\n${m.text}` });
console.log('sent');
