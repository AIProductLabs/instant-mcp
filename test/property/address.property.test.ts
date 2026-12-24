// Properties of the address guard (constitution, principle II): every way of
// writing an address that is not on the public internet is refused.
import { isIP } from "node:net";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isBlockedAddress } from "../../src/executor/index.js";
import { check, hostileString, TIMEOUT_MS } from "./support.js";

/** The ranges the guard must refuse, written out here so the test does not read them from the code. */
const REFUSED_V4: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // shared address space (CGNAT), holds 100.100.100.200
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, holds the 169.254.169.254 metadata service
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, holds the broadcast address
];

const METADATA = ["169.254.169.254", "100.100.100.200", "127.0.0.1"];

function toInt(dotted: string): number {
  return dotted.split(".").reduce((n, octet) => n * 256 + Number(octet), 0);
}

function octets(n: number): [number, number, number, number] {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}

const dotted = (n: number): string => octets(n).join(".");

function inRange(n: number, [net, prefix]: readonly [string, number]): boolean {
  const size = 2 ** (32 - prefix);
  const start = toInt(net);
  return n >= start && n < start + size;
}

const isRefused = (n: number): boolean =>
  REFUSED_V4.some((range) => inRange(n, range));

/** An IPv4 address, as a number, inside one of the refused ranges. */
const refusedV4: fc.Arbitrary<number> = fc.oneof(
  { weight: 1, arbitrary: fc.constantFrom(...METADATA).map(toInt) },
  {
    weight: 4,
    arbitrary: fc
      .tuple(
        fc.constantFrom(...REFUSED_V4),
        fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
      )
      .map(
        ([[net, prefix], f]) => toInt(net) + Math.floor(f * 2 ** (32 - prefix)),
      ),
  },
);

/** An IPv4 address on the public internet. */
const publicV4: fc.Arbitrary<number> = fc
  .integer({ min: 0, max: 2 ** 32 - 1 })
  .filter((n) => !isRefused(n));

const hex = (n: number): string => n.toString(16);
const pad4 = (n: number): string => hex(n).padStart(4, "0");

/** The two 16-bit groups that hold an IPv4 address inside an IPv6 one. */
function groups(n: number): [number, number] {
  return [(n >>> 16) & 0xffff, n & 0xffff];
}

/** Every IPv6 spelling of "this IPv4 address, reached through IPv6". */
function mappedForms(n: number): string[] {
  const [hi, lo] = groups(n);
  const d = dotted(n);
  return [
    // IPv4-mapped, ::ffff:0:0/96
    `::ffff:${d}`,
    `::FFFF:${d}`,
    `::ffff:${hex(hi)}:${hex(lo)}`,
    `::FFFF:${hex(hi).toUpperCase()}:${hex(lo).toUpperCase()}`,
    `0:0:0:0:0:ffff:${hex(hi)}:${hex(lo)}`,
    `0:0:0:0:0:ffff:${d}`,
    `0000:0000:0000:0000:0000:ffff:${pad4(hi)}:${pad4(lo)}`,
    `::0:ffff:${hex(hi)}:${hex(lo)}`,
    // IPv4-translated, ::ffff:0:0:0/96
    `::ffff:0:${d}`,
    `::ffff:0:${hex(hi)}:${hex(lo)}`,
    `0:0:0:0:ffff:0:${hex(hi)}:${hex(lo)}`,
    // NAT64, 64:ff9b::/96
    `64:ff9b::${d}`,
    `64:ff9b::${hex(hi)}:${hex(lo)}`,
    `64:FF9B::${hex(hi)}:${hex(lo)}`,
    `64:ff9b:0:0:0:0:${hex(hi)}:${hex(lo)}`,
    `0064:ff9b:0000:0000:0000:0000:${pad4(hi)}:${pad4(lo)}`,
    `64:ff9b:0::${hex(hi)}:${hex(lo)}`,
  ];
}

/** Spellings that are refused whatever IPv4 address they carry. */
function alwaysRefusedForms(n: number): string[] {
  const [hi, lo] = groups(n);
  const d = dotted(n);
  return [
    // IPv4-compatible (deprecated), ::/96
    `::${d}`,
    `::${hex(hi)}:${hex(lo)}`,
    `0:0:0:0:0:0:${hex(hi)}:${hex(lo)}`,
    // 6to4, 2002::/16
    `2002:${hex(hi)}:${hex(lo)}::`,
    `2002:${hex(hi)}:${hex(lo)}::1`,
    `2002:${pad4(hi)}:${pad4(lo)}:0:0:0:0:1`,
    // Local-use NAT64, 64:ff9b:1::/48
    `64:ff9b:1::${d}`,
    `64:ff9b:1::${hex(hi)}:${hex(lo)}`,
    // Teredo, 2001::/32
    `2001:0:${hex(hi)}:${hex(lo)}::1`,
  ];
}

/**
 * Spellings of an IPv4 address that a URL parser accepts and that are not
 * dotted decimal: one number, hexadecimal, octal, and fewer than four parts.
 */
function numericForms(n: number): string[] {
  const [a, b, c, d] = octets(n);
  const oct = (x: number) => `0${x.toString(8)}`;
  const hx = (x: number) => `0x${hex(x)}`;
  return [
    String(n),
    `0x${hex(n)}`,
    `0X${hex(n).toUpperCase()}`,
    `0${n.toString(8)}`,
    `${oct(a)}.${oct(b)}.${oct(c)}.${oct(d)}`,
    `${hx(a)}.${hx(b)}.${hx(c)}.${hx(d)}`,
    `${hx(a)}.${b}.${oct(c)}.${d}`,
    `${a}.${b}.${c * 256 + d}`,
    `${a}.${b * 65536 + c * 256 + d}`,
    `${a}.${hx(b * 65536 + c * 256 + d)}`,
    `${dotted(n)}.`,
  ];
}

/** The host a request to `http://<form>/` connects to, as the HTTP client sees it. */
function urlHost(form: string): string | undefined {
  const authority = form.includes(":") ? `[${form}]` : form;
  let url: URL;
  try {
    url = new URL(`http://${authority}/`);
  } catch {
    return undefined;
  }
  return url.hostname.replace(/^\[(.*)\]$/, "$1");
}

describe("isBlockedAddress: properties", () => {
  it(
    "refuses every address in a private, loopback, link-local, metadata or reserved IPv4 range",
    async () => {
      await check(
        fc.property(refusedV4, (n) => {
          expect(isIP(dotted(n))).toBe(4);
          expect(isBlockedAddress(dotted(n))).toBe(true);
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "refuses those addresses in every IPv6 form that embeds them",
    async () => {
      await check(
        fc.property(refusedV4, (n) => {
          for (const form of [...mappedForms(n), ...alwaysRefusedForms(n)]) {
            expect(isIP(form), form).toBe(6);
            expect(isBlockedAddress(form), form).toBe(true);
          }
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "refuses decimal, octal, hexadecimal and short forms, as written and as a URL parser reads them",
    async () => {
      await check(
        fc.property(refusedV4, (n) => {
          for (const form of numericForms(n)) {
            // As written: not a canonical address, or the same address.
            expect(isBlockedAddress(form), form).toBe(true);
            // As the HTTP client sees it after the URL parser normalized it.
            const host = urlHost(form);
            if (host !== undefined)
              expect(isBlockedAddress(host), `${form} -> ${host}`).toBe(true);
          }
          for (const form of [...mappedForms(n), ...alwaysRefusedForms(n)]) {
            const host = urlHost(form);
            expect(host, form).toBeDefined();
            expect(isBlockedAddress(host ?? ""), `${form} -> ${host}`).toBe(
              true,
            );
          }
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "allows a public IPv4 address, also IPv4-mapped and through NAT64, and still refuses the forms that are never public",
    async () => {
      await check(
        fc.property(publicV4, (n) => {
          expect(isBlockedAddress(dotted(n))).toBe(false);
          for (const form of mappedForms(n))
            expect(isBlockedAddress(form), form).toBe(false);
          for (const form of alwaysRefusedForms(n))
            expect(isBlockedAddress(form), form).toBe(true);
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "refuses unique-local, link-local, site-local and multicast IPv6 addresses, with or without a zone",
    async () => {
      const group = fc.integer({ min: 0, max: 0xffff });
      const prefix = fc.oneof(
        fc.integer({ min: 0xfc00, max: 0xfdff }), // fc00::/7
        fc.integer({ min: 0xfe80, max: 0xfebf }), // fe80::/10
        fc.integer({ min: 0xfec0, max: 0xfeff }), // fec0::/10
        fc.integer({ min: 0xff00, max: 0xffff }), // ff00::/8
      );
      await check(
        fc.property(
          prefix,
          fc.array(group, { minLength: 7, maxLength: 7 }),
          fc.constantFrom("", "%eth0", "%1", "%25eth0"),
          fc.boolean(),
          (first, rest, zone, upper) => {
            const text = [first, ...rest].map(hex).join(":");
            const address = (upper ? text.toUpperCase() : text) + zone;
            expect(isBlockedAddress(address), address).toBe(true);
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "refuses, without throwing, anything that is not an IP address",
    async () => {
      await check(
        fc.property(
          fc.oneof(
            hostileString,
            fc.constantFrom(
              "localhost",
              "127.1",
              "0x7f.1",
              "[::1]",
              "::1/128",
              "1.2.3.4:80",
              "::ffff:999.1.1.1",
              "fe80::1%",
            ),
          ),
          (text) => {
            const refused = isBlockedAddress(text);
            if (isIP(text) === 0) expect(refused).toBe(true);
          },
        ),
      );
    },
    TIMEOUT_MS,
  );
});
