import type { APIRoute } from 'astro';
import { getDb } from '../../../db';
import { isCronRequest, runCron } from '../../../lib/cron';
import { serverStoreOptions } from '../../../lib/fake-stores';
import { PoliteClient } from '../../../lib/polite-client';
import { sendTelegram } from '../../../lib/telegram';

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' } });

/** Vercel Cron only (Bearer CRON_SECRET). Without TELEGRAM_* the alerts wait for the next GitHub run. */
export const GET: APIRoute = async ({ request }) => {
  if (!isCronRequest(request.headers)) return json({ ok: false }, 401);
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  const r = await runCron({
    db: getDb(),
    client: new PoliteClient(serverStoreOptions()),
    send: token && chatId ? (text) => sendTelegram({ token, chatId, text }) : undefined,
    log: (l) => console.log(l),
  });
  if (!r) return json({ ok: false, error: 'already running' }, 409);
  console.log(`cron: ${JSON.stringify(r)}`);
  // Nothing could be read → 502, so the run shows up as failed in Vercel.
  const dead = r.ok === 0 && r.failed > 0;
  return json({ ...r, ok: !dead, checked: r.ok }, dead ? 502 : 200);
};
