import { BlockList, isIP } from "node:net";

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
  // Local-use NAT64 (RFC 8215): translated inside one network, never public.
  ["64:ff9b:1::", 48],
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

/**
 * The eight 16-bit groups of an IPv6 address that `isIP` accepted, whatever
 * its spelling: compressed or not, any letter case, leading zeros, and a
 * dotted IPv4 tail.
 */
function groupsOf(address: string): number[] {
  const parse = (text: string): number[] =>
    text === ""
      ? []
      : text.split(":").flatMap((part) => {
          if (!part.includes(".")) return [parseInt(part, 16)];
          const [a = 0, b = 0, c = 0, d = 0] = part.split(".").map(Number);
          return [a * 256 + b, c * 256 + d];
        });
  // At most one "::", which stands for the groups that are all zero.
  const [head = "", tail] = address.split("::");
  const left = parse(head);
  if (tail === undefined) return left;
  const right = parse(tail);
  const zeros = Math.max(0, 8 - left.length - right.length);
  return [...left, ...new Array<number>(zeros).fill(0), ...right];
}

/**
 * IPv4 address embedded in an IPv4-mapped (::ffff:a.b.c.d), IPv4-translated
 * (::ffff:0:a.b.c.d) or NAT64 (64:ff9b::a.b.c.d) address. The groups are
 * compared, not the text, so 64:ff9b:0:0:0:0:7f00:1 is read like
 * 64:ff9b::7f00:1.
 */
function embeddedV4(address: string): string | undefined {
  const [g0, g1, g2, g3, g4, g5, hi = 0, lo = 0] = groupsOf(address);
  const mapped =
    g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff;
  const translated =
    g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0;
  const nat64 =
    g0 === 0x64 &&
    g1 === 0xff9b &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0;
  if (!mapped && !translated && !nat64) return undefined;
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
