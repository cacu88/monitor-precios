import { describe, expect, test } from 'bun:test';
import { PoliteClient, type FetchLike } from '../src/lib/polite-client';

type Route = { status: number; body?: string; headers?: Record<string, string> };

/** Fake network: url → response. Records every request. Fake clock: sleep advances time. */
function setup(routes: Record<string, Route | (() => Route)>, opts: { guard?: boolean } = {}) {
  const calls: string[] = [];
  let clock = 1_000_000;
  const slept: number[] = [];
  const fetch: FetchLike = async (url) => {
    calls.push(url);
    const r = routes[url];
    if (!r) return new Response('nope', { status: 404 });
    const route = typeof r === 'function' ? r() : r;
    return new Response(route.body ?? '', { status: route.status, headers: route.headers });
  };
  const client = new PoliteClient({
    fetch,
    minDelayMs: 2000,
    now: () => clock,
    sleep: async (ms) => { slept.push(ms); clock += ms; },
    guard: opts.guard ? { resolve: async (h) => (h.endsWith('.evil') ? ['10.0.0.1'] : ['93.184.216.34']) } : false,
  });
  return { client, calls, slept };
}

const OK_ROBOTS = { status: 200, body: 'User-agent: *\nDisallow: /checkout\n' };

describe('PoliteClient', () => {
  test('fetches robots once per origin and waits between requests to the same host', async () => {
    const { client, calls, slept } = setup({
      'https://a.uy/robots.txt': OK_ROBOTS,
      'https://a.uy/p/1': { status: 200, body: 'one' },
      'https://a.uy/p/2': { status: 200, body: 'two' },
    });
    expect(await client.get('https://a.uy/p/1')).toMatchObject({ ok: true, body: 'one' });
    expect(await client.get('https://a.uy/p/2')).toMatchObject({ ok: true, body: 'two' });
    expect(calls).toEqual(['https://a.uy/robots.txt', 'https://a.uy/p/1', 'https://a.uy/p/2']);
    expect(slept).toEqual([2000, 2000]);
  });
  test('concurrent callers queue up per host (shared admin client)', async () => {
    const times: number[] = [];
    const fetch: FetchLike = async (url) => {
      if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
      times.push(performance.now());
      return new Response('ok', { status: 200 });
    };
    const client = new PoliteClient({ fetch, minDelayMs: 40 });
    await Promise.all([1, 2, 3].map((i) => client.get(`https://a.uy/p/${i}`)));
    expect(times).toHaveLength(3);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(35);
  });
  test('robots disallow → no request to the page', async () => {
    const { client, calls } = setup({ 'https://a.uy/robots.txt': OK_ROBOTS });
    expect(await client.get('https://a.uy/checkout/x')).toEqual({ ok: false, error: 'robots' });
    expect(calls).toEqual(['https://a.uy/robots.txt']);
  });
  test('robots 404 → allowed; robots 500 → disallow all', async () => {
    const a = setup({ 'https://a.uy/p': { status: 200, body: 'x' } });
    expect((await a.client.get('https://a.uy/p')).ok).toBe(true);
    const b = setup({ 'https://b.uy/robots.txt': { status: 503 } });
    expect(await b.client.get('https://b.uy/p')).toEqual({ ok: false, error: 'robots' });
  });
  test('crawl-delay over 30 s skips the host; under it is honored', async () => {
    const slow = setup({ 'https://a.uy/robots.txt': { status: 200, body: 'User-agent: *\nCrawl-delay: 3600\n' } });
    expect(await slow.client.get('https://a.uy/p')).toMatchObject({ ok: false, error: 'robots' });
    const polite = setup({
      'https://a.uy/robots.txt': { status: 200, body: 'User-agent: *\nCrawl-delay: 5\n' },
      'https://a.uy/p': { status: 200, body: 'x' },
    });
    await polite.client.get('https://a.uy/p');
    expect(polite.slept.at(-1)).toBe(5000);
  });
  test('redirects are followed by hand and robots of the new host checked before requesting it', async () => {
    const { client, calls } = setup({
      'https://a.uy/robots.txt': OK_ROBOTS,
      'https://a.uy/old': { status: 301, headers: { location: 'https://b.uy/prohibido/x' } },
      'https://b.uy/robots.txt': { status: 200, body: 'User-agent: *\nDisallow: /prohibido\n' },
    });
    expect(await client.get('https://a.uy/old')).toEqual({ ok: false, error: 'robots' });
    expect(calls).not.toContain('https://b.uy/prohibido/x');
  });
  test('403/429 → blocked, and the host is not contacted again in this run', async () => {
    const { client, calls } = setup({
      'https://a.uy/robots.txt': OK_ROBOTS,
      'https://a.uy/p/1': { status: 429 },
      'https://a.uy/p/2': { status: 200, body: 'x' },
    });
    expect(await client.get('https://a.uy/p/1')).toMatchObject({ ok: false, error: 'blocked' });
    expect(await client.get('https://a.uy/p/2')).toMatchObject({ ok: false, error: 'blocked' });
    expect(calls).not.toContain('https://a.uy/p/2');
  });
  test('200 challenge page → blocked (never parsed as a product)', async () => {
    const { client } = setup({
      'https://a.uy/robots.txt': OK_ROBOTS,
      'https://a.uy/p': { status: 200, body: '<title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/cf-chl-x"></script>' },
    });
    expect(await client.get('https://a.uy/p')).toMatchObject({ ok: false, error: 'blocked' });
  });
  test('404 → not_found; 500 → http; 206 (VTEX) → ok', async () => {
    const { client } = setup({
      'https://a.uy/robots.txt': OK_ROBOTS,
      'https://a.uy/500': { status: 500 },
      'https://a.uy/206': { status: 206, body: '[]' },
    });
    expect(await client.get('https://a.uy/missing')).toMatchObject({ ok: false, error: 'not_found' });
    expect(await client.get('https://a.uy/500')).toMatchObject({ ok: false, error: 'http' });
    expect(await client.get('https://a.uy/206')).toMatchObject({ ok: true, body: '[]' });
  });
  test('too many redirects', async () => {
    const routes: Record<string, Route> = { 'https://a.uy/robots.txt': OK_ROBOTS };
    for (let i = 0; i < 8; i++) routes[`https://a.uy/r${i}`] = { status: 302, headers: { location: `/r${i + 1}` } };
    const { client } = setup(routes);
    expect(await client.get('https://a.uy/r0')).toMatchObject({ ok: false, error: 'http', detail: 'too many redirects' });
  });
  test('with guard: redirect to an internal address is rejected before connecting', async () => {
    const { client, calls } = setup({
      'https://a.uy/robots.txt': OK_ROBOTS,
      'https://a.uy/p': { status: 302, headers: { location: 'http://[::ffff:169.254.169.254]/latest/meta-data/' } },
    }, { guard: true });
    expect(await client.get('https://a.uy/p')).toMatchObject({ ok: false, error: 'unsafe_url' });
    expect(calls.some((c) => c.includes('169.254') || c.includes('a9fe'))).toBe(false);
    expect(await client.get('https://x.evil/')).toMatchObject({ ok: false, error: 'unsafe_url' });
  });
  test('with guard: same-site redirect of robots.txt to an internal address is not followed', async () => {
    const calls: string[] = [];
    const client = new PoliteClient({
      minDelayMs: 0,
      guard: { resolve: async (h) => (h === 'www.evil.uy' ? ['169.254.169.254'] : ['93.184.216.34']) },
      fetch: async (url) => {
        calls.push(url);
        if (url === 'https://evil.uy/robots.txt') return new Response('', { status: 302, headers: { location: 'http://www.evil.uy/r' } });
        return new Response('x', { status: 200 });
      },
    });
    expect(await client.get('https://evil.uy/p')).toEqual({ ok: false, error: 'robots' });
    expect(calls).toEqual(['https://evil.uy/robots.txt']);
  });
  test('JSON product named "Access Denied" is not a challenge page', async () => {
    const { client } = setup({
      'https://a.uy/robots.txt': OK_ROBOTS,
      'https://a.uy/wp-json/p/1': { status: 200, body: '{"id":1,"name":"Libro Access Denied"}', headers: { 'content-type': 'application/json' } },
    });
    expect(await client.get('https://a.uy/wp-json/p/1')).toMatchObject({ ok: true });
    expect(client.isBlocked('a.uy')).toBe(false);
  });
  test('invalid Location header → http error, not a crash', async () => {
    const { client } = setup({
      'https://a.uy/robots.txt': OK_ROBOTS,
      'https://a.uy/p': { status: 302, headers: { location: 'http://[bad' } },
    });
    expect(await client.get('https://a.uy/p')).toMatchObject({ ok: false, error: 'http' });
  });
  test('oversized body is refused', async () => {
    const { client } = setup({
      'https://a.uy/robots.txt': OK_ROBOTS,
      'https://a.uy/big': { status: 200, body: 'x'.repeat(3_000_001) },
    });
    expect(await client.get('https://a.uy/big')).toMatchObject({ ok: false, error: 'network', detail: 'response too large' });
  });
});
