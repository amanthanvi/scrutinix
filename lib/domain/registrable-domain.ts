import { parse } from "tldts";

import { registrableDomainOf } from "@/lib/domain/link-anatomy";

/**
 * `registrableDomainOf` with tldts imported statically, for the server and
 * the lazily loaded verdict engine. Keep Node built-ins out: the history
 * backfill runs that engine in the browser.
 */
export function getRegistrableDomain(hostname: string): string {
  return registrableDomainOf(parse, hostname);
}
