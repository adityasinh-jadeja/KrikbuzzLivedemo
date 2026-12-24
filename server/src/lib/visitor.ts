import net from 'node:net';
import type { Request } from 'express';

/**
 * One key per visitor, for rate limits. The live site sits behind Cloudflare, which writes the
 * visitor's address into CF-Connecting-IP. X-Forwarded-For is no use here: a visitor can fake its start.
 */
export function visitorKey(req: Pick<Request, 'ip' | 'header'>): string {
  const seen = req.header('cf-connecting-ip')?.trim() ?? '';
  const ip = (net.isIP(seen) ? seen : (req.ip ?? 'unknown')).replace(/^::ffff:(?=\d+\.)/i, '');
  if (!net.isIPv6(ip)) return ip;
  // A home or phone gets a whole IPv6 network (/64), so the last half says nothing.
  const [head, tail] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':');
}
