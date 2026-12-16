// `bun run telegram:test` — sends a sample digest (marked as a test) to TELEGRAM_CHAT_ID.
import { buildMessages, type QueuedAlert } from '../src/lib/alert-run';
import { sendTelegram } from '../src/lib/telegram';
import { todayInMontevideo } from '../src/lib/dates';

const token = process.env.TELEGRAM_BOT_TOKEN;
const chatId = process.env.TELEGRAM_CHAT_ID;
if (!token || !chatId) {
  console.error('Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID (.env.local).');
  process.exit(1);
}
const today = todayInMontevideo();
const base = { productId: 1, productName: 'Arroz Blue Patna 1 kg', myPriceCents: 6500, myCurrency: 'UYU' as const, checkedOn: today };
const sample: QueuedAlert[] = [
  { ...base, id: 1, listingId: 1, store: 'revoltijo', type: 'below_my_price', priceCents: 5200, previousCents: 6800 },
  { ...base, id: 2, listingId: 2, store: 'devoto', type: 'price_drop', priceCents: 5900, previousCents: 6600, dropPct: 10.6 },
  { ...base, productId: 2, productName: 'Café Chaná molido 250 g', myPriceCents: 40000, id: 3, listingId: 3, store: 'eldorado', type: 'out_of_stock' },
];
for (const m of buildMessages(today, sample)) await sendTelegram({ token, chatId, text: `🧪 <i>Mensaje de prueba</i>\n\n${m.text}` });
console.log('sent');
