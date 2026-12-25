import { beforeEach, describe, expect, it, vi } from "vitest";

import { classifyUrlLocally } from "@/lib/server/ml/local-classifier";
import { runMlEnsembleProvider } from "@/lib/server/providers/ml-ensemble";

vi.mock("@/lib/server/ml/local-classifier", () => ({
  classifyUrlLocally: vi.fn(),
}));

const classifierMock = vi.mocked(classifyUrlLocally);

function reading(label: "benign" | "malicious", score: number) {
  return {
    label,
    score,
    reasons: ["The link pattern model's own reason."],
    model: "urlbert-tiny-v4-phishing-q8",
  };
}

describe("runMlEnsembleProvider", () => {
  beforeEach(() => {
    classifierMock.mockReset();
  });

  it("combines a phishing transformer call with risky lexical structure", async () => {
    classifierMock.mockResolvedValue(reading("malicious", 0.91));

    const result = await runMlEnsembleProvider(
      "https://xn--80akhbyknj4f.top/login/verify/update?token=%2Fabc",
    );

    expect(result.transformerModel?.label).toBe("malicious");
    expect(result.lexicalModel).toMatchObject({
      label: "risky",
      reasons: [
        "The hostname uses punycode encoding.",
        "The URL contains high-risk terms such as login, verify, update.",
        "The query string contains encoded characters.",
        "The domain uses a high-risk top-level domain (top).",
      ],
    });
    expect(result.consensusLabel).toBe("malicious");
    expect(classifierMock).toHaveBeenCalledWith(
      "https://xn--80akhbyknj4f.top/login/verify/update?token=%2Fabc",
    );
  });

  describe("structure checks", () => {
    const NOTHING = "Nothing unusual in the link's wording or structure.";
    const LITERAL_IP =
      "The URL targets a literal IP address instead of a domain.";
    const structureOf = async (url: string) => {
      classifierMock.mockResolvedValue(reading("benign", 0.99));
      return (await runMlEnsembleProvider(url)).lexicalModel;
    };

    it.each([
      [
        "https://a.b.c.example.com/",
        0.2,
        ["The hostname has an unusual number of subdomains."],
      ],
      [
        "https://user:pass@example.com/",
        0.18,
        ["The URL includes embedded credentials."],
      ],
      [
        `https://example.com/${"a".repeat(120)}`,
        0.16,
        ["The URL is unusually long."],
      ],
      [
        "https://example.com/files/tool.msi",
        0.22,
        ["The path or query references executable-style content such as .msi."],
      ],
      // The hostname alone never names a file.
      ["https://www.battle.net/", 0.08, [NOTHING]],
      ["https://www.iso.org/", 0.08, [NOTHING]],
      ["https://download.mozilla.org/", 0.08, [NOTHING]],
      // An IPv6 address counts as an IPv4 one does.
      ["https://1.1.1.1/", 0.38, [LITERAL_IP]],
      ["https://[2606:4700:4700::1111]/", 0.38, [LITERAL_IP]],
      // A trailing dot names the same host.
      ["https://a.b.example.com./", 0.08, [NOTHING]],
      [
        "https://parcel-notice.top./",
        0.2,
        ["The domain uses a high-risk top-level domain (top)."],
      ],
    ])("reads %s", async (url, score, reasons) => {
      expect(await structureOf(url)).toMatchObject({ score, reasons });
    });
  });

  it("reads a lure word in the query, which the link pattern model leaves out", async () => {
    classifierMock.mockResolvedValue(reading("benign", 0.99));

    const result = await runMlEnsembleProvider(
      "https://shop-example.com/?next=paypal-verify",
    );

    expect(result.lexicalModel.reasons).toContain(
      "The URL contains high-risk terms such as verify.",
    );
    // A brand alone in the query is not a term (tried, it gave points to
    // Amazon's own sign-in links: openid.return_to=...amazon...).
    const brandOnly = await runMlEnsembleProvider(
      "https://shop-example.com/?next=paypal",
    );
    expect(brandOnly.lexicalModel.reasons.join(" ")).not.toMatch(/high-risk/);
  });

  it("elevates IP, non-default HTTPS port, and script path over a benign transformer call", async () => {
    classifierMock.mockResolvedValue(reading("benign", 0.88));

    const result = await runMlEnsembleProvider(
      "https://15.58.86.110:38376/bin.sh",
    );

    expect(result.lexicalModel.label).toBe("malicious");
    expect(result.consensusLabel).toBe("malicious");
  });

  it("falls back to lexical heuristics with a warning when the classifier fails", async () => {
    classifierMock.mockRejectedValue(
      new Error("Local URL classifier initialization timed out after 10000ms"),
    );

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await runMlEnsembleProvider(
      "https://45.151.155.223/x86_64?download=setup",
      "scan-5678",
    );

    // The partial result shows its scan id as the reference: the log must
    // be findable by it.
    const logged = warnSpy.mock.calls.map((call) => String(call[0])).join("");
    expect(logged).toContain('"correlationId":"scan-5678"');
    warnSpy.mockRestore();
    expect(result.transformerModel).toBeNull();
    expect(result.warnings[0]).toMatch(/only the structure checks ran/);
    expect(result.warnings[0]).not.toMatch(/timed out/);
    expect(result.lexicalModel.label).toBe("malicious");
    expect(result.consensusLabel).toBe("malicious");
  });
});
