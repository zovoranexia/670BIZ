import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { badRequest } from '../common/errors.js';

/**
 * SSRF guard for outgoing webhooks. Used when an endpoint is saved AND by the
 * delivery worker right before each request (DNS can change between the two).
 *
 * Rejects: non-http(s) schemes, URLs with embedded credentials, and any host that is
 * (or resolves to) a loopback / private / link-local / CGNAT / metadata / multicast /
 * reserved address. EVERY address returned by DNS is checked, not just the first.
 *
 * The returned `addresses` are the vetted IPs: the delivery worker should connect to one
 * of them (pinning, with the original Host/SNI) so a DNS rebind cannot swap in a private IP
 * after the check.
 */
const blocked = new BlockList();
const v4: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
];
for (const [net, prefix] of v4) blocked.addSubnet(net, prefix, 'ipv4');
const v6: [string, number][] = [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32], ['100::', 64],
  ['64:ff9b::', 96], // NAT64: embeds an arbitrary IPv4 target
  ['2002::', 16], // 6to4: embeds an arbitrary IPv4 target
];
for (const [net, prefix] of v6) blocked.addSubnet(net, prefix, 'ipv6');

/** `true` for any address a webhook must never call (private, loopback, link-local, metadata, ...). */
export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return blocked.check(ip, 'ipv4');
  if (family === 6) {
    if (blocked.check(ip, 'ipv6')) return true;
    // IPv4-mapped (::ffff:a.b.c.d / ::ffff:7f00:1): judge the embedded IPv4 address.
    const m = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/i.exec(ip);
    if (m) {
      if (m[1]) return blocked.check(m[1], 'ipv4');
      const hi = parseInt(m[2]!, 16);
      const lo = parseInt(m[3]!, 16);
      return blocked.check(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, 'ipv4');
    }
    return false;
  }
  return true; // not an IP at all: refuse
}

export interface SafeWebhookTarget {
  url: URL;
  /** Every address the hostname resolved to; all of them passed the check. */
  addresses: string[];
}

export interface PinnedResponse {
  status: number;
  /** First 500 characters of the response body. */
  body: string;
}

const RETRY_NEXT_ADDRESS = new Set(['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL']);

function postOnce(url: URL, address: string, headers: Record<string, string>, body: string, signal: AbortSignal): Promise<PinnedResponse> {
  return new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:';
    const family = isIP(address);
    const req = (secure ? httpsRequest : httpRequest)(
      {
        method: 'POST',
        hostname: url.hostname.replace(/^\[|\]$/g, ''), // Host header and TLS SNI keep the original name...
        port: url.port || (secure ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
        // ...but the socket is opened to the address that passed the check: no second DNS lookup to rebind.
        lookup: ((_host: string, opts: { all?: boolean }, cb: (err: Error | null, address: unknown, family?: number) => void) =>
          opts?.all ? cb(null, [{ address, family }]) : cb(null, address, family)) as never,
        signal,
      },
      (res) => {
        res.setEncoding('utf8');
        let text = '';
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve({ status: res.statusCode ?? 0, body: text.slice(0, 500) });
          res.destroy();
        };
        res.on('data', (chunk: string) => {
          text += chunk;
          if (text.length >= 500) finish();
        });
        res.on('end', finish);
        res.on('close', finish);
        res.on('error', finish);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * POSTs `body` to a target that passed `assertSafeWebhookUrl`, connecting ONLY to the addresses that were vetted.
 * Redirects are never followed. `fetch(url)` would resolve the name again, letting a DNS-rebinding host answer with a
 * public address for the check and an internal one (cloud metadata, localhost) for the request.
 */
export async function postToVettedTarget(target: SafeWebhookTarget, headers: Record<string, string>, body: string, timeoutMs = 10_000): Promise<PinnedResponse> {
  const signal = AbortSignal.timeout(timeoutMs); // one deadline for all attempts
  let lastError: unknown = new Error('no address to connect to');
  for (const address of target.addresses) {
    try {
      return await postOnce(target.url, address, headers, body, signal);
    } catch (e) {
      lastError = e;
      if (signal.aborted || !RETRY_NEXT_ADDRESS.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
    }
  }
  throw lastError;
}

export async function assertSafeWebhookUrl(rawUrl: string, allowPrivate: boolean, opts: { requireHttps?: boolean } = {}): Promise<SafeWebhookTarget> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw badRequest('WEBHOOK_URL_INVALID', 'Webhook URL is not a valid URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw badRequest('WEBHOOK_URL_SCHEME', 'Webhook URL must use http or https');
  if (opts.requireHttps && url.protocol !== 'https:') throw badRequest('WEBHOOK_URL_HTTPS_REQUIRED', 'Webhook URL must use https');
  if (url.username || url.password) throw badRequest('WEBHOOK_URL_CREDENTIALS', 'Webhook URL must not contain credentials');
  // WHATWG parsing already normalizes decimal/hex/octal IPv4 forms (e.g. http://2130706433/) to dotted quads.
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) throw badRequest('WEBHOOK_URL_INVALID', 'Webhook URL has no host');

  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);
    } catch {
      throw badRequest('WEBHOOK_URL_UNRESOLVABLE', 'Webhook host could not be resolved');
    }
    if (!addresses.length) throw badRequest('WEBHOOK_URL_UNRESOLVABLE', 'Webhook host could not be resolved');
  }
  if (!allowPrivate) {
    const bad = addresses.find(isPrivateAddress);
    if (bad) throw badRequest('WEBHOOK_URL_PRIVATE', 'Webhook URL points to a private, loopback or link-local address');
  }
  return { url, addresses };
}
