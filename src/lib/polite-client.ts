import { ALLOW_ALL, DISALLOW_ALL, parseRobots, type Robots } from './robots';
import { assertSafeUrl, type Resolver } from './url-guard';
import type { ErrorKind } from './types';

export const USER_AGENT = 'monitor-precios-demo/0.1 (portfolio project)';
const PRODUCT_TOKEN = 'monitor-precios-demo';
export const MAX_CRAWL_DELAY_SEC = 30;
const MAX_HOPS = 5;
const MAX_BODY_BYTES = 3_000_000;
/** Hard ceiling for callers that need more (store sitemaps are ~7 MB). */
const MAX_BODY_BYTES_LIMIT = 20_000_000;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type ClientOptions = {
  fetch?: FetchLike;
  minDelayMs?: number; // between two requests to the same host
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** SSRF guard on every hop (admin preview). The daily job can skip it: its URLs are built from known store origins. */
  guard?: { resolve?: Resolver } | false;
};

export type GetResult =
  | { ok: true; status: number; body: string; finalUrl: string }
  | { ok: false; error: ErrorKind; detail?: string };

const CHALLENGE = /cf-chl-|cf_chl_|Just a moment\.\.\.|Attention Required! \| Cloudflare|captcha-delivery\.com|Access Denied/i;

/**
 * One instance per run (the admin preview shares one per warm instance).
 * - robots.txt fetched once per origin, checked on every hop (redirects followed by hand).
 * - waits max(minDelay, Crawl-delay) between requests to a host; Crawl-delay > 30 s → skip host.
 * - 403/429/challenge → 'blocked' and the host is skipped for the rest of the run.
 */
export class PoliteClient {
  private robots = new Map<string, Promise<Robots>>();
  private lastHit = new Map<string, number>();
  private blockedHosts = new Set<string>();
  private readonly fetchFn: FetchLike;
  private readonly minDelayMs: number;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly guard: ClientOptions['guard'];

  constructor(opts: ClientOptions = {}) {
    this.fetchFn = opts.fetch ?? ((u, i) => fetch(u, i));
    this.minDelayMs = opts.minDelayMs ?? 2500;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
    this.guard = opts.guard ?? false;
  }

  isBlocked(host: string): boolean {
    return this.blockedHosts.has(host);
  }

  async get(rawUrl: string, accept = 'text/html,application/json', opts: { maxBytes?: number } = {}): Promise<GetResult> {
    const maxBytes = Math.min(opts.maxBytes ?? MAX_BODY_BYTES, MAX_BODY_BYTES_LIMIT);
    let url = rawUrl;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      let parsed: URL;
      try {
        parsed = this.guard ? await assertSafeUrl(url, this.guard.resolve) : new URL(url);
      } catch (e) {
        return { ok: false, error: 'unsafe_url', detail: (e as Error).message };
      }
      if (this.blockedHosts.has(parsed.host)) return { ok: false, error: 'blocked', detail: 'host blocked earlier in this run' };
      const robots = await this.robotsFor(parsed);
      if (robots.crawlDelaySec != null && robots.crawlDelaySec > MAX_CRAWL_DELAY_SEC) {
        return { ok: false, error: 'robots', detail: `crawl-delay ${robots.crawlDelaySec}s` };
      }
      if (!robots.isAllowed(parsed.pathname + parsed.search)) return { ok: false, error: 'robots' };

      const res = await this.request(parsed, accept, Math.max(this.minDelayMs, (robots.crawlDelaySec ?? 0) * 1000));
      if ('error' in res) return res;
      const { response } = res;
      const status = response.status;
      if (status >= 300 && status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location) return { ok: false, error: 'http', detail: `${status} without location` };
        try {
          url = new URL(location, parsed).toString();
        } catch {
          return { ok: false, error: 'http', detail: `${status} with invalid location` };
        }
        continue;
      }
      if (status === 403 || status === 429) {
        await response.body?.cancel();
        this.blockedHosts.add(parsed.host);
        return { ok: false, error: 'blocked', detail: String(status) };
      }
      if (status === 404 || status === 410) {
        await response.body?.cancel();
        return { ok: false, error: 'not_found', detail: String(status) };
      }
      let body: string;
      try {
        body = await readCapped(response, maxBytes);
      } catch (e) {
        return { ok: false, error: isTimeout(e) ? 'timeout' : 'network', detail: (e as Error).message };
      }
      // Only HTML can be a challenge page: a JSON product named "Access Denied" must not block the store.
      const isHtml = /text\/html/i.test(response.headers.get('content-type') ?? '') || /^\s*</.test(body);
      if (isHtml && CHALLENGE.test(body.slice(0, 20_000)) && (status === 503 || !body.includes('"@type"'))) {
        this.blockedHosts.add(parsed.host);
        return { ok: false, error: 'blocked', detail: 'challenge page' };
      }
      // VTEX answers 206 Partial Content for paged searches: that's a success.
      if (status < 200 || status >= 300) return { ok: false, error: 'http', detail: String(status) };
      return { ok: true, status, body, finalUrl: parsed.toString() };
    }
    return { ok: false, error: 'http', detail: 'too many redirects' };
  }

  private async request(url: URL, accept: string, delayMs: number): Promise<{ response: Response } | { ok: false; error: ErrorKind; detail?: string }> {
    // Reserve this host's next slot before sleeping, so concurrent callers (the shared admin
    // preview client) queue up instead of firing together.
    const last = this.lastHit.get(url.host);
    const slot = last == null ? this.now() : Math.max(this.now(), last + delayMs);
    this.lastHit.set(url.host, slot);
    const wait = slot - this.now();
    if (wait > 0) await this.sleep(wait);
    try {
      const response = await this.fetchFn(url.toString(), {
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { 'user-agent': USER_AGENT, accept },
      });
      return { response };
    } catch (e) {
      return { ok: false, error: isTimeout(e) ? 'timeout' : 'network', detail: (e as Error).message };
    }
  }

  private robotsFor(url: URL): Promise<Robots> {
    let p = this.robots.get(url.origin);
    if (!p) {
      p = this.loadRobots(url);
      this.robots.set(url.origin, p);
    }
    return p;
  }

  /** RFC 9309: 4xx → allow all; 5xx/network → disallow all (be conservative). Redirects followed on the same host only. */
  private async loadRobots(url: URL): Promise<Robots> {
    let target = new URL('/robots.txt', url.origin);
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const res = await this.request(target, 'text/plain', this.minDelayMs);
      if ('error' in res) return DISALLOW_ALL;
      const { response } = res;
      if (response.status >= 300 && response.status < 400) {
        const loc = response.headers.get('location');
        await response.body?.cancel();
        if (!loc) return ALLOW_ALL;
        let next: URL;
        try {
          next = new URL(loc, target);
        } catch {
          return ALLOW_ALL;
        }
        if (next.hostname.replace(/^www\./, '') !== url.hostname.replace(/^www\./, '')) return ALLOW_ALL;
        // Same-site redirect can still resolve to an internal address: re-check it with the guard.
        if (this.guard) {
          try {
            await assertSafeUrl(next.toString(), this.guard.resolve);
          } catch {
            return DISALLOW_ALL;
          }
        }
        target = next;
        continue;
      }
      if (response.status >= 400 && response.status < 500) {
        await response.body?.cancel();
        return ALLOW_ALL;
      }
      if (response.status >= 500) {
        await response.body?.cancel();
        return DISALLOW_ALL;
      }
      try {
        return parseRobots(await readCapped(response, MAX_BODY_BYTES), PRODUCT_TOKEN);
      } catch {
        return DISALLOW_ALL;
      }
    }
    return ALLOW_ALL;
  }
}

function isTimeout(e: unknown): boolean {
  const name = (e as Error)?.name;
  return name === 'TimeoutError' || name === 'AbortError';
}

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > maxBytes) {
    await response.body?.cancel();
    throw new Error('response too large');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error('response too large');
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
