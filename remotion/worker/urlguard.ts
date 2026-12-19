/**
 * Only public websites get recorded. The worker's browser runs inside the
 * operator's network, so a "website" of http://169.254.169.254/ or an internal
 * dashboard must never be loaded — not as the page, not as a redirect, not as
 * a sub-resource the page pulls in.
 *
 * Mirrors api/_lib/safe-fetch.js (the serverless side's guard) using Node's
 * own BlockList; kept as its own copy because the worker is deployed without
 * the rest of the repository.
 */

import dns from 'node:dns/promises';
import net from 'node:net';

const blocked = new net.BlockList();
for (const cidr of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
  '192.0.0.0/24', '192.0.2.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24',
  '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
]) {
  const [addr, prefix] = cidr.split('/');
  blocked.addSubnet(addr as string, Number(prefix), 'ipv4');
}
blocked.addAddress('::', 'ipv6');
blocked.addAddress('::1', 'ipv6');
blocked.addSubnet('fc00::', 7, 'ipv6');
blocked.addSubnet('fe80::', 10, 'ipv6');
blocked.addSubnet('ff00::', 8, 'ipv6');

export function isBlockedAddress(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 0) return true;
  // ::ffff:10.0.0.1 is 10.0.0.1 wearing an IPv6 coat.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return blocked.check(mapped[1] as string, 'ipv4');
  return blocked.check(ip, kind === 4 ? 'ipv4' : 'ipv6');
}

/** Is it OK to open this URL? Resolves the hostname and checks every address it answers with. */
export async function isPublicUrl(raw: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'not a valid URL' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: `${url.protocol} URLs are not allowed` };
  if (url.username || url.password) return { ok: false, reason: 'URLs with credentials are not allowed' };
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return isBlockedAddress(host) ? { ok: false, reason: 'private address' } : { ok: true };
  try {
    const answers = await dns.lookup(host, { all: true });
    if (!answers.length) return { ok: false, reason: 'does not resolve' };
    if (answers.some((a) => isBlockedAddress(a.address))) return { ok: false, reason: 'resolves to a private address' };
    return { ok: true };
  } catch {
    return { ok: false, reason: 'does not resolve' };
  }
}

/** A cached per-hostname verdict, for vetting every request a page makes without a DNS lookup each time. */
export function createHostVerdicts(): (url: string) => Promise<boolean> {
  const cache = new Map<string, Promise<boolean>>();
  return (url: string) => {
    let host = '';
    try {
      host = new URL(url).host;
    } catch {
      return Promise.resolve(false);
    }
    // data: and blob: URLs have no network destination.
    if (/^(data|blob|about):/i.test(url)) return Promise.resolve(true);
    let verdict = cache.get(host);
    if (!verdict) {
      verdict = isPublicUrl(url).then((r) => r.ok);
      cache.set(host, verdict);
    }
    return verdict;
  };
}
