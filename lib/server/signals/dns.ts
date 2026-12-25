import {
  reverse,
  resolve4,
  resolve6,
  resolveCname,
  resolveMx,
  resolveNs,
  resolveTxt,
} from "node:dns/promises";
import { isIP } from "node:net";

import {
  isBlockedNetworkAddress,
  PRIVATE_ADDRESSES_OMITTED,
} from "@/lib/domain/blocked-address";
import { formatList } from "@/lib/domain/copy";
import type { DNSData } from "@/lib/domain/types";
import { bareHostname } from "@/lib/domain/url";
import { withTimeout } from "@/lib/server/http";
import { lookupHostingNetwork } from "@/lib/server/providers/team-cymru";

/**
 * Public addresses of one family (IPv4 or IPv6) at which a hostname's
 * address records count as unusual. Per family: a dual-stack name doubles
 * its count without being unusual (youtu.be answers 4 A and 4 AAAA).
 */
export const MANY_ADDRESS_RECORDS = 6;

/**
 * `signal` cancels the hosting-network lookup (the only lookup here that
 * reaches a third party); the record lookups use their own timeouts.
 */
export async function runDnsSignal(
  url: string,
  signal?: AbortSignal,
): Promise<DNSData> {
  const hostname = bareHostname(url);

  if (isIP(hostname)) {
    const { publicAddresses, blockedCount } = partitionAddresses([hostname]);
    const [reverseLookup, hosting] = await Promise.all([
      Promise.allSettled([withTimeout(reverse(hostname), 5_000, "PTR lookup")]),
      lookupHostingNetwork(publicAddresses, signal),
    ]);
    const reverseHostnames =
      reverseLookup[0].status === "fulfilled" ? reverseLookup[0].value : [];
    const reverseUnanswered = gotNoAnswer(reverseLookup[0]);

    const observations = [
      "DNS zone records do not apply to literal IP targets.",
      ...(reverseHostnames.length > 0
        ? [`Reverse DNS returned ${reverseHostnames.join(", ")}.`]
        : reverseUnanswered
          ? []
          : ["No reverse DNS hostnames were returned for the IP address."]),
    ];

    if (blockedCount > 0) {
      observations.push(PRIVATE_ADDRESSES_OMITTED);
    }

    return {
      subjectType: "ip",
      addresses: publicAddresses,
      cnames: [],
      mx: [],
      txt: [],
      nameservers: [],
      reverseHostnames,
      anomalies: [],
      observations,
      ...(reverseUnanswered ? { unanswered: ["PTR"] } : {}),
      ...(hosting ? { hosting } : {}),
    };
  }

  const ipv4 = withTimeout(resolve4(hostname), 5_000, "A record lookup");
  const addressLookup = Promise.allSettled([
    ipv4,
    withTimeout(resolve6(hostname), 5_000, "AAAA record lookup"),
  ]).then(([ipv4Addresses, ipv6Addresses]) => {
    const addressList = unique([
      ...(ipv4Addresses.status === "fulfilled" ? ipv4Addresses.value : []),
      ...(ipv6Addresses.status === "fulfilled" ? ipv6Addresses.value : []),
    ]);
    return {
      addressList,
      ...partitionAddresses(addressList),
      lookups: [ipv4Addresses, ipv6Addresses] as const,
    };
  });

  // Team Cymru always prefers a public IPv4 address. Only wait for AAAA
  // when A gave us none. The DNS result itself still includes both.
  const hostingLookup = ipv4
    .catch(() => [])
    .then(async (addresses) => {
      const { publicAddresses } = partitionAddresses(addresses);
      return lookupHostingNetwork(
        publicAddresses.length
          ? publicAddresses
          : (await addressLookup).publicAddresses,
        signal,
      );
    });

  const [
    { addressList, publicAddresses, blockedCount, lookups },
    hosting,
    [cnames, mxRecords, nameservers, txtRecords],
  ] = await Promise.all([
    addressLookup,
    hostingLookup,
    Promise.allSettled([
      withTimeout(resolveCname(hostname), 5_000, "CNAME lookup"),
      withTimeout(resolveMx(hostname), 5_000, "MX lookup"),
      withTimeout(resolveNs(hostname), 5_000, "NS lookup"),
      withTimeout(resolveTxt(hostname), 5_000, "TXT lookup"),
    ]),
  ]);

  const cnameList = cnames.status === "fulfilled" ? cnames.value : [];
  const mxList =
    mxRecords.status === "fulfilled"
      ? mxRecords.value.map((entry) => entry.exchange).filter(Boolean)
      : [];
  const nameserverList =
    nameservers.status === "fulfilled" ? nameservers.value : [];
  const txtList =
    txtRecords.status === "fulfilled"
      ? txtRecords.value.map((record) => record.join("")).filter(Boolean)
      : [];

  // An empty list is an answer only when the lookup answered.
  const unanswered = Object.entries({
    A: lookups[0],
    AAAA: lookups[1],
    CNAME: cnames,
    MX: mxRecords,
    NS: nameservers,
    TXT: txtRecords,
  }).flatMap(([type, lookup]) => (gotNoAnswer(lookup) ? [type] : []));
  // Lost coverage only when we never learned the name's address, which the
  // checks need. The other records are evidence only, never scored, and
  // AAAA alone often times out behind a working site.
  const addressUnanswered =
    addressList.length === 0
      ? unanswered.filter((type) => type === "A" || type === "AAAA")
      : [];

  const anomalies: string[] = [];
  const observations: string[] = [];

  if (hostname.includes("xn--")) {
    anomalies.push("The hostname uses punycode encoding.");
  }

  const ipv4Count = publicAddresses.filter((ip) => isIP(ip) === 4).length;
  if (
    Math.max(ipv4Count, publicAddresses.length - ipv4Count) >=
    MANY_ADDRESS_RECORDS
  ) {
    anomalies.push(
      "The hostname resolves to an unusually high number of address records.",
    );
  }

  if (
    addressList.length === 0 &&
    (cnameList.length === 0 || addressUnanswered.length > 0)
  ) {
    observations.push(describeMissingAddresses(lookups));
  }

  if (blockedCount > 0) {
    observations.push(PRIVATE_ADDRESSES_OMITTED);
  }

  return {
    subjectType: "hostname",
    addresses: publicAddresses,
    cnames: cnameList,
    mx: mxList,
    txt: txtList,
    nameservers: nameserverList,
    reverseHostnames: [],
    anomalies,
    observations,
    ...(unanswered.length > 0 ? { unanswered } : {}),
    ...(addressUnanswered.length > 0
      ? {
          warnings: [
            `The DNS lookup for ${formatList(addressUnanswered)} records got no answer.`,
          ],
        }
      : {}),
    ...(hosting ? { hosting } : {}),
  };
}

/** Resolver answers that mean there is no such record, not a failed lookup. */
const NO_RECORD_CODES = new Set(["ENODATA", "ENOTFOUND"]);

/** The lookup failed or timed out (SERVFAIL, a refused query): nothing learned. */
function gotNoAnswer(lookup: PromiseSettledResult<unknown>): boolean {
  return (
    lookup.status === "rejected" &&
    !NO_RECORD_CODES.has(errorCodeOf(lookup.reason))
  );
}

/**
 * Why a name has no address, from the A and AAAA lookups: NXDOMAIN (the
 * name doesn't exist), NODATA (it exists without address records), or a
 * lookup that got no answer, which says nothing about the name.
 */
function describeMissingAddresses(
  lookups: readonly PromiseSettledResult<string[]>[],
): string {
  if (
    lookups.some(
      (lookup) =>
        lookup.status === "rejected" &&
        errorCodeOf(lookup.reason) === "ENOTFOUND",
    )
  ) {
    return "The hostname doesn't exist in DNS.";
  }
  if (!lookups.some(gotNoAnswer)) {
    return "No A, AAAA, or CNAME records were returned for the hostname.";
  }
  return "The DNS lookup failed or timed out, so we couldn't find the hostname's addresses.";
}

function errorCodeOf(reason: unknown): string {
  return reason instanceof Error &&
    "code" in reason &&
    typeof reason.code === "string"
    ? reason.code
    : "UNKNOWN";
}

function partitionAddresses(addresses: string[]) {
  const publicAddresses: string[] = [];
  let blockedCount = 0;

  for (const address of addresses) {
    if (isBlockedNetworkAddress(address)) {
      blockedCount += 1;
      continue;
    }

    publicAddresses.push(address);
  }

  return { publicAddresses, blockedCount };
}

function unique(values: string[]) {
  return [...new Set(values.filter(Boolean))];
}
