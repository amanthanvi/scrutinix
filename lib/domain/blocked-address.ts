/**
 * Endings no public site can have: this computer (RFC 6761), the local
 * network (RFC 6762, RFC 8375) and ICANN's ending for private use.
 */
const PRIVATE_ENDINGS = [".localhost", ".local", ".home.arpa", ".internal"];

/**
 * The DNS signal's note when it dropped private or reserved addresses. The
 * Summary reads it to say a name points only to private addresses rather
 * than nowhere.
 */
export const PRIVATE_ADDRESSES_OMITTED =
  "Private or reserved addresses were omitted from the DNS result.";

const IPV4_BLOCKED_SUBNETS = [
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
] as const;

const IPV6_BLOCKED_SUBNETS = [
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["100:0:0:1::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
  ["5f00::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const;

/**
 * The /96 ranges that carry an IPv4 address in their last four bytes:
 * mapped, compatible (which holds "::" and "::1" too) and NAT64. That
 * address decides.
 */
const IPV4_IN_IPV6 = ["::ffff:0:0", "::", "64:ff9b::"];

/**
 * True for localhost, names under a private ending (app.localhost,
 * printer.local), and reserved / private / multicast IP literals.
 */
export function isBlockedHostname(hostname: string) {
  const normalized = normalizeHostname(hostname);

  // With a dot in front, so an ending's own name (localhost) counts too.
  if (PRIVATE_ENDINGS.some((ending) => `.${normalized}`.endsWith(ending))) {
    return true;
  }

  return isBlockedNetworkAddress(normalized);
}

export function isBlockedNetworkAddress(address: string) {
  const normalized = normalizeHostname(address);
  const ipv6 = normalized.includes(":") ? parseIpv6Bytes(normalized) : null;
  const ipv4 =
    ipv6 &&
    IPV4_IN_IPV6.some((range) => inSubnet(ipv6, parseIpv6Bytes(range), 96))
      ? ipv6.slice(12)
      : parseIpv4Bytes(normalized);

  if (ipv4) {
    return IPV4_BLOCKED_SUBNETS.some(([range, prefix]) =>
      inSubnet(ipv4, parseIpv4Bytes(range), prefix),
    );
  }

  return (
    ipv6 !== null &&
    IPV6_BLOCKED_SUBNETS.some(([range, prefix]) =>
      inSubnet(ipv6, parseIpv6Bytes(range), prefix),
    )
  );
}

function inSubnet(bytes: number[], range: number[] | null, prefix: number) {
  return bytes.every((byte, index) => {
    const unused = 8 - Math.min(8, Math.max(0, prefix - index * 8));
    return byte >> unused === (range?.[index] ?? 0) >> unused;
  });
}

function parseIpv4Bytes(address: string) {
  const bytes = address.split(".").map((part) => Number(part));
  return bytes.length === 4 &&
    bytes.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
    ? bytes
    : null;
}

function normalizeHostname(hostname: string) {
  let trimmed = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    trimmed = trimmed.slice(1, -1);
  }

  // Strip IPv6 zone IDs (`fe80::1%eth0` / `fe80::1%25eth0`) before parsing.
  const zoneIndex = trimmed.indexOf("%");
  if (zoneIndex !== -1) {
    trimmed = trimmed.slice(0, zoneIndex);
  }

  return trimmed;
}

/** The 16 bytes of an IPv6 address, or null when it does not parse. */
export function parseIpv6Bytes(address: string) {
  const hextets = parseIpv6Hextets(address);
  if (!hextets) {
    return null;
  }

  return hextets.flatMap((hextet) => [hextet >> 8, hextet & 0xff]);
}

function parseIpv6Hextets(address: string) {
  const normalized = address.toLowerCase();
  const doubleColonParts = normalized.split("::");
  if (doubleColonParts.length > 2) {
    return null;
  }

  const left = parseIpv6Side(doubleColonParts[0] ?? "");
  const right = parseIpv6Side(doubleColonParts[1] ?? "");
  if (!left || !right) {
    return null;
  }

  if (doubleColonParts.length === 1) {
    return left.length === 8 ? left : null;
  }

  const zeroFill = 8 - left.length - right.length;
  if (zeroFill < 1) {
    return null;
  }

  return [...left, ...Array.from({ length: zeroFill }, () => 0), ...right];
}

function parseIpv6Side(side: string) {
  if (side === "") {
    return [];
  }

  const parts = side.split(":");
  const hextets: number[] = [];

  for (const part of parts) {
    if (part.includes(".")) {
      const ipv4 = parseIpv4Bytes(part);
      if (!ipv4) {
        return null;
      }
      const [a, b, c, d] = ipv4 as [number, number, number, number];
      hextets.push((a << 8) + b, (c << 8) + d);
      continue;
    }

    if (!/^[\da-f]{1,4}$/.test(part)) {
      return null;
    }

    hextets.push(Number.parseInt(part, 16));
  }

  return hextets;
}
