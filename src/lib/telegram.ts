import type { FetchLike } from './polite-client';

/** Telegram HTML parse mode only needs these three escaped. */
export function escapeHtml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Telegram's limit is 4096 characters; leave room. Callers pack whole blocks under this. */
export const MAX_MESSAGE = 4000;

/**
 * Sends one HTML message. Retries once on 429 honoring retry_after (≤ 30 s).
 * Errors never include the token (it is part of the URL).
 */
export async function sendTelegram(opts: {
  token: string;
  chatId: string;
  text: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}): Promise<void> {
  if (opts.text.length > 4096) throw new Error(`message too long (${opts.text.length})`);
  const doFetch = opts.fetch ?? ((u, i) => fetch(u, i));
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const redact = (s: string) => s.replaceAll(opts.token, '[redacted]');
  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Response;
    try {
      res = await doFetch(`https://api.telegram.org/bot${opts.token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: opts.chatId, text: opts.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      throw new Error(redact(`Telegram request failed: ${(e as Error).message}`));
    }
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string; parameters?: { retry_after?: number } };
    if (res.ok && body.ok) return;
    const wait = body.parameters?.retry_after;
    if (res.status === 429 && attempt === 0 && wait != null && wait <= 30) {
      await sleep(wait * 1000);
      continue;
    }
    throw new Error(redact(`Telegram sendMessage failed: ${res.status} ${body.description ?? ''}`.trim()));
  }
}
