import { describe, expect, test } from 'bun:test';
import { parseRobots } from '../src/lib/robots';
import { assertSafeUrl, isPublicIp } from '../src/lib/url-guard';

const TOKEN = 'monitor-precios-demo';

describe('robots.txt', () => {
  test('real El Dorado rules (/busca disallowed, /api allowed)', () => {
    const r = parseRobots('User-agent: * \n\n Disallow: /img/* \n Disallow: /busca/* \n Noindex: /buscapagina/* \n', TOKEN);
    expect(r.isAllowed('/busca?ft=arroz')).toBe(true); // "/busca/*" needs the slash
    expect(r.isAllowed('/busca/?ft=arroz')).toBe(false);
    expect(r.isAllowed('/busca/arroz')).toBe(false);
    expect(r.isAllowed('/api/catalog_system/pub/products/search?fq=x')).toBe(true);
  });
  test('wildcards, $ anchor, longest match, Allow wins ties', () => {
    const r = parseRobots('User-agent: *\nDisallow: /*?add-to-cart=\nDisallow: /mi-cuenta$\nDisallow: /wp-admin/\nAllow: /wp-admin/admin-ajax.php\nDisallow: /p\nAllow: /p\n', TOKEN);
    expect(r.isAllowed('/producto/x/?add-to-cart=5')).toBe(false);
    expect(r.isAllowed('/mi-cuenta')).toBe(false);
    expect(r.isAllowed('/mi-cuenta/pedidos')).toBe(true);
    expect(r.isAllowed('/wp-admin/admin-ajax.php')).toBe(true);
    expect(r.isAllowed('/wp-admin/x')).toBe(false);
    expect(r.isAllowed('/p')).toBe(true);
  });
  test('a group for our own agent beats *; crawl-delay read', () => {
    const txt = 'User-agent: *\nDisallow: /\n\nUser-agent: Monitor-Precios-Demo\nCrawl-delay: 5\nDisallow: /secret\n';
    const r = parseRobots(txt, TOKEN);
    expect(r.isAllowed('/product/x/1')).toBe(true);
    expect(r.isAllowed('/secret/1')).toBe(false);
    expect(r.crawlDelaySec).toBe(5);
  });
  test('consecutive user-agent lines share a group; empty Disallow allows all', () => {
    const r = parseRobots('User-agent: googlebot\nUser-agent: *\nDisallow:\n', TOKEN);
    expect(r.isAllowed('/anything')).toBe(true);
  });
  test('hostile wildcard patterns finish fast (no regex backtracking)', () => {
    const r = parseRobots('User-agent: *\nDisallow: /' + '*a'.repeat(40) + '*b\n', TOKEN);
    const start = performance.now();
    expect(r.isAllowed('/' + 'a'.repeat(3000))).toBe(true);
    expect(performance.now() - start).toBeLessThan(500);
  });
  test('Disallow: /productos blocks product paths', () => {
    expect(parseRobots('User-agent: *\nDisallow: /productos', TOKEN).isAllowed('/productos/arroz')).toBe(false);
  });
});

describe('url guard (SSRF)', () => {
  test('private, loopback, link-local, CGNAT, mapped and NAT64 addresses are not public', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
      '::1', '::', 'fc00::1', 'fd12::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '64:ff9b::a9fe:a9fe']) {
      expect(isPublicIp(ip)).toBe(false);
    }
    for (const ip of ['::127.0.0.1', '2002:7f00:1::', '2002:a9fe:a9fe::', '64:ff9b:1::a9fe:a9fe', '::ffff:0:127.0.0.1', 'fec0::1', '2001:0:4136:e378::1']) {
      expect(isPublicIp(ip)).toBe(false);
    }
    for (const ip of ['93.184.216.34', '2606:4700::1111', '::ffff:93.184.216.34']) expect(isPublicIp(ip)).toBe(true);
  });
  const resolveTo = (...ips: string[]) => async () => ips;
  test('rejects bad schemes, credentials, ports, local names and private resolutions', async () => {
    const bad = ['file:///etc/passwd', 'ftp://x.com/', 'http://user:pw@x.com/', 'https://x.com:8443/', 'http://localhost/',
      'http://[::ffff:169.254.169.254]/latest/meta-data/', 'http://169.254.169.254/latest/meta-data', 'not a url',
      'http://localhost./', 'http://metadata.internal./'];
    for (const u of bad) await expect(assertSafeUrl(u, resolveTo('93.184.216.34'))).rejects.toThrow();
    await expect(assertSafeUrl('https://evil.test/', resolveTo('93.184.216.34', '10.0.0.5'))).rejects.toThrow('non-public');
    await expect(assertSafeUrl('https://www.disco.com.uy/product/x/1', resolveTo('93.184.216.34'))).resolves.toBeInstanceOf(URL);
  });
});
