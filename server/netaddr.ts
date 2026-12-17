// Addresses that are this machine or a network behind it (loopback, private, CGNAT/the Taskdesk network, link-local, multicast):
// a request the service makes for a person must not reach them (email.ts's mail servers, a custom speech address).
import net from 'node:net';

// Node's BlockList reads every spelling of an address (0:0:0:0:0:0:0:1 is ::1) and checks an IPv4-mapped one
// (::ffff:7f00:1, ::ffff:127.0.0.1) against the IPv4 ranges.
const INTERNAL = new net.BlockList();
const V4: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
];
for (const [a, n] of V4) INTERNAL.addSubnet(a, n, 'ipv4');
for (const [a, n] of [
  ['::', 96], // the unspecified address, ::1 and the deprecated IPv4-compatible ::a.b.c.d (::7f00:1)
  ['64:ff9b:1::', 48], // NAT64 for a local network (RFC 8215)
  ['2001::', 32], // Teredo: an IPv4 address tunnelled inside
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10], // site-local, deprecated
  ['ff00::', 8],
] as const)
  INTERNAL.addSubnet(a, n, 'ipv6');

// IPv6 prefixes with an IPv4 address inside, which a gateway or the system may reach as that IPv4 address: the
// IPv4-translated ::ffff:0:a.b.c.d (RFC 6145), the well-known NAT64 prefix 64:ff9b::a.b.c.d (RFC 6052) and 6to4
// 2002:aabb:ccdd:: (RFC 3056). Each internal IPv4 range is internal in them too.
const hex = (n: number) => n.toString(16);
for (const [a, n] of V4) {
  const [b0, b1, b2, b3] = a.split('.').map(Number);
  const hi = hex((b0 << 8) | b1);
  const lo = hex((b2 << 8) | b3);
  INTERNAL.addSubnet(`::ffff:0:${hi}:${lo}`, 96 + n, 'ipv6');
  INTERNAL.addSubnet(`64:ff9b::${hi}:${lo}`, 96 + n, 'ipv6');
  INTERNAL.addSubnet(`2002:${hi}:${lo}::`, 16 + n, 'ipv6');
}

export function internalAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return INTERNAL.check(ip, 'ipv4');
  return net.isIPv6(ip) && INTERNAL.check(ip, 'ipv6');
}
