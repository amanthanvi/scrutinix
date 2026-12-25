import type {
  MLSignalData,
  PageContentFindings,
  RedirectData,
  SignalPayloadMap,
  SignalResults,
  SSLData,
  ThreatFeedsData,
  VirusTotalData,
  WhoisData,
} from "@/lib/domain/schemas";
import type { SignalName } from "@/lib/domain/types";
import { cleanSignals } from "@/tests/fixtures/lure-signals";

export type Edit = (signals: SignalResults) => void;

/** Finishes one check as its clean fixture did, with `data` on top. */
const patch =
  <K extends SignalName>(name: K, data: Partial<SignalPayloadMap[K]>): Edit =>
  (signals) => {
    const clean = cleanSignals()[name];
    signals[name] = {
      ...clean,
      data: { ...clean.data, ...data },
    } as SignalResults[K];
  };

/** No engine has an opinion unless `data` gives it one. */
export const vt = (data: Partial<VirusTotalData>) =>
  patch("virusTotal", { harmless: 0, undetected: 0, ...data });

export const gsb = (...threatTypes: string[]) =>
  patch("googleSafeBrowsing", {
    matches: threatTypes.map((threatType) => ({
      threatType,
      platformType: "ANY_PLATFORM",
      threatEntryType: "URL",
    })),
  });

type FeedMatch = ThreatFeedsData["matches"][number];

export const feed = (
  ...matches: (Partial<FeedMatch> & Pick<FeedMatch, "feed">)[]
) =>
  patch("threatFeeds", {
    matches: matches.map((match) => ({
      matchedUrl: "https://bad.example/",
      detail: "lists this link",
      confidence: "medium",
      ...match,
    })),
  });

export const ml = (
  consensusLabel: MLSignalData["consensusLabel"],
  consensusScore: number,
  data: Partial<MLSignalData> = {},
) =>
  patch("mlEnsemble", {
    lexicalModel: {
      label: consensusLabel,
      score: consensusScore,
      reasons: [],
      model: "lexical-heuristic",
    },
    consensusLabel,
    consensusScore,
    ...data,
  });

export const ssl = (data: Partial<SSLData>) => patch("ssl", data);

/** The probe got no certificate. */
export const noCertificate = (data: Partial<SSLData> = {}) =>
  ssl({ available: false, validationState: "unavailable", ...data });

export const whois = (ageDays: number, data: Partial<WhoisData> = {}) =>
  patch("whois", { ageDays, ...data });

export const dns = (anomaly: string) => patch("dns", { anomalies: [anomaly] });

export const redirect = (data: Partial<RedirectData>) =>
  patch("redirectChain", { finalUrl: "https://site.com/", ...data });

export const page = (content: Partial<PageContentFindings>) =>
  redirect({
    content: {
      title: null,
      crossOriginFormHosts: [],
      passwordInputCount: 0,
      iframeCount: 0,
      hiddenIframeCount: 0,
      obfuscationHints: [],
      metaRefreshTarget: null,
      ...content,
    },
  });
