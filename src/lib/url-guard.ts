import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

/** Blocks loopback, private, link-local, CGNAT, multicast, reserved and documentation ranges. */
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 96], // unspecified, loopback and IPv4-compatible (::127.0.0.1)
  ['::ffff:0:0:0', 96], // IPv4-translated
  ['64:ff9b:1::', 48], // local-use NAT64
  ['2001::', 32], // Teredo (embeds an IPv4)
  ['2002::', 16], // 6to4 (embeds an IPv4)
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['2001:db8::', 32], ['100::', 64],
] as const) blocked.addSubnet(net, prefix, 'ipv6');

/** "::ffff:7f00:1" → 8 hextets as numbers. */
function expandIpv6(ip: string): number[] | null {
  let s = ip.toLowerCase().split('%')[0];
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const p = v4[1].split('.').map(Number);
    s = s.slice(0, -v4[1].length) + ((p[0] << 8) | p[1]).toString(16) + ':' + ((p[2] << 8) | p[3]).toString(16);
  }
  const [head, tail] = s.includes('::') ? s.split('::') : [s, null];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = tail === null ? 0 : 8 - h.length - t.length;
  if (fill < 0) return null;
  const parts = [...h, ...Array(fill).fill('0'), ...t];
  if (parts.length !== 8) return null;
  const nums = parts.map((x) => parseInt(x, 16));
  return nums.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff) ? null : nums;
}

/** IPv4 embedded in an IPv4-mapped (::ffff:0:0/96) or NAT64 (64:ff9b::/96) address. */
function embeddedIpv4(ip: string): string | null {
  const h = expandIpv6(ip);
  if (!h) return null;
  const mapped = h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff;
  const nat64 = h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0);
  if (!mapped && !nat64) return null;
  return [h[6] >> 8, h[6] & 0xff, h[7] >> 8, h[7] & 0xff].join('.');
}

export function isPublicIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !blocked.check(ip, 'ipv4');
  if (family === 6) {
    const v4 = embeddedIpv4(ip);
    if (v4) return isPublicIp(v4);
    if (!expandIpv6(ip)) return false;
    return !blocked.check(ip, 'ipv6');
  }
  return false;
}

export type Resolver = (host: string) => Promise<string[]>;
const defaultResolver: Resolver = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

/**
 * Throws if the URL must not be fetched from our server: non-http(s), credentials, odd ports,
 * or a host that is / resolves to a non-public address. Every redirect hop must be checked again.
 * Residual risk (accepted, admin-only feature): DNS rebinding between this check and fetch().
 */
export async function assertSafeUrl(raw: string, resolve: Resolver = defaultResolver): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('invalid URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('only http/https');
  if (url.username || url.password) throw new Error('credentials in URL');
  if (url.port && url.port !== '80' && url.port !== '443') throw new Error('non-standard port');
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, ''); // "localhost." is localhost
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new Error('local host name');
  }
  const addresses = isIP(host) ? [host] : await resolve(host).catch(() => {
    throw new Error('DNS lookup failed');
  });
  if (!addresses.length || !addresses.every(isPublicIp)) throw new Error('non-public address');
  return url;
}
