import { BlockList, isIP, isIPv4 } from "node:net";

/**
 * Addresses that are not on the public internet: private, loopback,
 * link-local (including the 169.254.169.254 cloud metadata service),
 * shared/CGNAT (including 100.100.100.200), multicast, reserved, and
 * documentation ranges, plus IPv6 equivalents.
 */
const BLOCKED_V4: readonly [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

const BLOCKED_V6: readonly [string, number][] = [
  ["::", 128],
  ["::1", 128],
  // IPv4-compatible (deprecated) and IPv4-mapped; checked by embedded address below too.
  ["::", 96],
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  // 6to4 embeds an IPv4 address that may be private.
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
];

const blocked = new BlockList();
for (const [net, prefix] of BLOCKED_V4) blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of BLOCKED_V6) blocked.addSubnet(net, prefix, "ipv6");

/** IPv4 address embedded in an IPv4-mapped (::ffff:a.b.c.d) or NAT64 (64:ff9b::) address. */
function embeddedV4(address: string): string | undefined {
  const lower = address.toLowerCase();
  const mapped = /^(?:::ffff:|64:ff9b::)(?:0:)?(.+)$/.exec(lower);
  if (!mapped?.[1]) return undefined;
  const tail = mapped[1];
  if (isIPv4(tail)) return tail;
  // Hex form, e.g. ::ffff:7f00:1. With one group the upper half is zero:
  // 64:ff9b::1 embeds 0.0.0.1.
  const hex = /^(?:([0-9a-f]{1,4}):)?([0-9a-f]{1,4})$/.exec(tail);
  if (!hex?.[2]) return undefined;
  const hi = hex[1] === undefined ? 0 : parseInt(hex[1], 16);
  const lo = parseInt(hex[2], 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/**
 * True when connecting to `address` must be refused unless the operator set
 * `http.allowPrivateNetwork`. Anything that is not a valid IP is refused.
 */
export function isBlockedAddress(address: string): boolean {
  try {
    const family = isIP(address);
    if (family === 4) return blocked.check(address, "ipv4");
    // Zone ids (fe80::1%eth0) only appear on link-local addresses.
    if (family !== 6 || address.includes("%")) return true;
    const v4 = embeddedV4(address);
    if (v4 !== undefined) return blocked.check(v4, "ipv4");
    return blocked.check(address, "ipv6");
  } catch {
    return true;
  }
}
