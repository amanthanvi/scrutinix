/**
 * The lazy chunk `hooks/use-link-anatomy.ts` loads: tldts' `parse` and the
 * code that needs it. Eager client code imports only types from here.
 */
export { parse } from "tldts";
export {
  compareExpectedSite,
  expectedAddress,
} from "@/lib/domain/expected-site";
export {
  registrableDomainOf,
  splitLinkAnatomy,
} from "@/lib/domain/link-anatomy";
