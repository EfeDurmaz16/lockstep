/**
 * Which kind of address a host is, and a DNS lookup that refuses before the socket connects.
 *
 * classifyAddress works on literal text only. IPv6 forms that carry an IPv4 address (IPv4-mapped
 * ::ffff:a.b.c.d, IPv4-compatible ::a.b.c.d, NAT64 64:ff9b::/96 and 6to4 2002::/16) are unwrapped
 * first, so ::ffff:169.254.169.254 is a metadata address and not a public one. guardedLookup is the
 * lookup the socket itself uses: the address it checks is the address it connects to, so a second
 * DNS answer cannot move the target after the check.
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { isIP, type LookupFunction } from "node:net";

export type AddressClass = "public" | "loopback" | "private" | "link-local" | "metadata" | "unspecified" | "multicast" | "reserved";

/** Words for a refusal message: "is a metadata address". */
export const ADDRESS_CLASS_WORDS: Readonly<Record<AddressClass, string>> = {
  public: "a public address",
  loopback: "a loopback address",
  private: "a private address",
  "link-local": "a link-local address",
  metadata: "a metadata address",
  unspecified: "an unspecified address",
  multicast: "a multicast address",
  reserved: "a reserved address",
};

const METADATA_V4 = new Set(["169.254.169.254", "169.254.170.2", "100.100.100.200"]);

function v4Octets(text: string): [number, number, number, number] | undefined {
  if (isIP(text) !== 4) return undefined;
  const parts = text.split(".").map(Number);
  return parts as [number, number, number, number];
}

function classifyV4(text: string): AddressClass {
  const octets = v4Octets(text);
  if (!octets) return "reserved";
  const [a, b, c] = octets;
  if (METADATA_V4.has(text)) return "metadata";
  if (a === 0) return "unspecified";
  if (a === 127) return "loopback";
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return "private";
  if (a === 169 && b === 254) return "link-local";
  if (a >= 224 && a <= 239) return "multicast";
  if (a >= 240) return "reserved";
  if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) || (a === 198 && (b === 18 || b === 19))) return "reserved";
  return "public";
}

/** The eight 16-bit groups of an IPv6 literal (zone id dropped), or undefined when it is not one. */
function v6Groups(text: string): number[] | undefined {
  const bare = text.replace(/%.*$/, "");
  if (isIP(bare) !== 6) return undefined;
  let head = bare;
  let tail: number[] = [];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(bare)?.[1];
  if (v4) {
    const octets = v4Octets(v4);
    if (!octets) return undefined;
    tail = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
    head = bare.slice(0, -v4.length);
    if (head.endsWith(":") && !head.endsWith("::")) head = head.slice(0, -1);
  }
  const hexGroups = (part: string): number[] => (part ? part.split(":").map((group) => Number.parseInt(group, 16)) : []);
  const cut = head.indexOf("::");
  let groups: number[];
  if (cut >= 0) {
    const left = hexGroups(head.slice(0, cut));
    const right = hexGroups(head.slice(cut + 2));
    const fill = 8 - left.length - right.length - tail.length;
    groups = [...left, ...new Array<number>(Math.max(0, fill)).fill(0), ...right, ...tail];
  } else {
    groups = [...hexGroups(head), ...tail];
  }
  return groups.length === 8 && groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : undefined;
}

function v4FromGroups(high: number, low: number): string {
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

/**
 * The IPv4 address an IPv6 literal carries: IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96, but not
 * :: and ::1), NAT64 (64:ff9b::/96) or 6to4 (2002::/16). Undefined for plain IPv6 and for IPv4 text.
 */
export function embeddedIPv4(address: string): string | undefined {
  const groups = v6Groups(address.replace(/^\[|\]$/g, ""));
  if (!groups) return undefined;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [number, number, number, number, number, number, number, number];
  const zeroTo = (end: number): boolean => groups.slice(0, end).every((group) => group === 0);
  if (zeroTo(5) && g5 === 0xffff) return v4FromGroups(g6, g7);
  if (zeroTo(6) && (g6 !== 0 || g7 > 1)) return v4FromGroups(g6, g7);
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return v4FromGroups(g6, g7);
  if (g0 === 0x2002) return v4FromGroups(g1, g2);
  return undefined;
}

/** Literal IPv4 or IPv6 text (brackets allowed). Text that is not an IP literal is "reserved", so a caller fails closed. */
export function classifyAddress(address: string): AddressClass {
  const bare = address.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(bare) === 4) return classifyV4(bare);
  const groups = v6Groups(bare);
  if (!groups) return "reserved";
  const inner = embeddedIPv4(bare);
  if (inner) return classifyV4(inner);
  const [g0, g1] = groups as [number, number];
  if (groups.every((group) => group === 0)) return "unspecified";
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return "loopback";
  if (g0 === 0xfd00 && g1 === 0x0ec2 && groups.slice(2, 7).every((group) => group === 0) && groups[7] === 0x254) return "metadata";
  if ((g0 & 0xfe00) === 0xfc00) return "private";
  if ((g0 & 0xffc0) === 0xfe80) return "link-local";
  if ((g0 & 0xffc0) === 0xfec0) return "private";
  if ((g0 & 0xff00) === 0xff00) return "multicast";
  if (g0 === 0x2001 && g1 === 0x0db8) return "reserved";
  if (g0 === 0x2001 && g1 === 0) return "reserved";
  if ((g0 & 0xe000) !== 0x2000) return "reserved";
  return "public";
}

/** The text a refusal shows for one address. */
export function describeAddress(address: string, cls: AddressClass): string {
  return `${address} is ${ADDRESS_CLASS_WORDS[cls]}, not a public host`;
}

/** Raised by guardedLookup. net.ts turns it into its own NetRefused with code "address". */
export class AddressRefused extends Error {
  readonly host: string;
  readonly address: string;
  readonly cls: AddressClass;
  constructor(host: string, address: string, cls: AddressClass) {
    super(`refused: ${host} resolves to ${address}, ${ADDRESS_CLASS_WORDS[cls]}, not a public host`);
    this.name = "AddressRefused";
    this.host = host;
    this.address = address;
    this.cls = cls;
  }
}

export interface GuardedLookupOptions {
  /** Test seam: the resolver behind the guard. Default node:dns lookup. Never reachable from argv or env. */
  lookup?: LookupFunction;
  /** Test seam: the classifier. Default classifyAddress. Never reachable from argv or env. */
  classify?: (address: string, host: string) => AddressClass;
}

/**
 * A `lookup` function for node:net that resolves the name, classifies every address and fails with
 * AddressRefused when any address is not allowed by `allow`. The socket connects to the checked
 * address, so a second DNS answer cannot change the target.
 */
export function guardedLookup(allow: (cls: AddressClass, host: string) => boolean, options: GuardedLookupOptions = {}): LookupFunction {
  const resolve: LookupFunction = options.lookup ?? (dnsLookup as unknown as LookupFunction);
  const classify = options.classify ?? ((address: string) => classifyAddress(address));
  return (hostname, lookupOptions, callback) => {
    resolve(hostname, { ...lookupOptions, all: true }, (error, found) => {
      if (error) {
        callback(error, lookupOptions.all ? [] : "", undefined);
        return;
      }
      const list: LookupAddress[] = Array.isArray(found) ? found : [{ address: found, family: isIP(found) || 4 }];
      if (!list.length) {
        const empty: NodeJS.ErrnoException = new Error(`no address for ${hostname}`);
        empty.code = "ENOTFOUND";
        callback(empty, lookupOptions.all ? [] : "", undefined);
        return;
      }
      for (const entry of list) {
        const cls = classify(entry.address, hostname);
        if (!allow(cls, hostname)) {
          callback(new AddressRefused(hostname, entry.address, cls), lookupOptions.all ? [] : "", undefined);
          return;
        }
      }
      if (lookupOptions.all) callback(null, list);
      else callback(null, list[0]!.address, list[0]!.family);
    });
  };
}
