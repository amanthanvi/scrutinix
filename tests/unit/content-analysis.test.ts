import { describe, expect, it } from "vitest";

import { analyzePageContent } from "@/lib/domain/content-analysis";
import { pageContentFindingsSchema } from "@/lib/domain/schemas";
import { OBFUSCATION_HINTS } from "@/lib/domain/signal-severity";

const FINAL_URL = "https://landing.example/login";

describe("analyzePageContent", () => {
  it("extracts the title and collapses whitespace", () => {
    const findings = analyzePageContent(
      "<html><head><title>\n  Secure   Login\n</title></head></html>",
      FINAL_URL,
    );

    expect(findings.title).toBe("Secure Login");
  });

  it("counts a cut-off field without treating it as a complete form control", () => {
    const clipped = analyzePageContent(
      '<form action="https://other.test"><input type=password',
      FINAL_URL,
    );
    expect(clipped.passwordInputCount).toBe(1);
    expect(clipped.crossOriginPasswordFormHosts).toEqual([]);

    const frame = analyzePageContent('<iframe style="display:none"', FINAL_URL);
    expect(frame.iframeCount).toBe(1);
    expect(frame.hiddenIframeCount).toBe(0);
  });

  it("uses the first title and the first refresh tag even with an incomplete capture", () => {
    const findings = analyzePageContent(
      '<title lang="en">First</TITLE><title>Next</title>' +
        '<meta charset="UTF-8"><meta http-equiv="Refresh" content="0; url=/first">' +
        '<meta http-equiv="refresh" content="0; url=/next"><title>Partial',
      FINAL_URL,
    );
    expect(findings.title).toBe("First");
    expect(findings.metaRefreshTarget).toBe(new URL("/first", FINAL_URL).href);
    expect(analyzePageContent("<title>No end", FINAL_URL).title).toBeNull();
  });

  it("flags forms posting to a different registrable domain", () => {
    const html = `
      <form action="https://collector.evil/steal" method="post"></form>
      <form action="/local-login" method="post"></form>
      <form action="https://sub.landing.example/ok"></form>
      <form method="post"></form>
    `;

    const findings = analyzePageContent(html, FINAL_URL);

    expect(findings.crossOriginFormHosts).toEqual(["collector.evil"]);
    expect(findings.crossOriginPasswordFormHosts).toEqual([]);
  });

  it("does not associate a local password input with an unrelated cross-origin form", () => {
    const findings = analyzePageContent(
      `
        <form action="/login"><input type="password"></form>
        <form action="https://newsletter.other/subscribe"><input type="email"></form>
      `,
      FINAL_URL,
    );

    expect(findings.passwordInputCount).toBe(1);
    expect(findings.crossOriginFormHosts).toEqual(["newsletter.other"]);
    expect(findings.crossOriginPasswordFormHosts).toEqual([]);
  });

  it("checks ownership separately when forms share a destination", () => {
    const findings = analyzePageContent(
      '<form id="first" action="https://shop.other/order"></form>' +
        '<form id="second"><input type="password"></form>' +
        '<button form="second" formaction="https://shop.other/order">Buy</button>' +
        '<button form="first" formaction="https://mail.other/signup">Subscribe</button>',
      FINAL_URL,
    );
    expect(findings.crossOriginFormHosts).toEqual(["shop.other", "mail.other"]);
    expect(findings.crossOriginPasswordFormHosts).toEqual(["shop.other"]);
  });

  it("keeps the first closing boundary of each form in a partial page", () => {
    const findings = analyzePageContent(
      '<form action="https://first.other"><form action="https://second.other">' +
        '<input type=password></FORM ><form action="https://third.other">' +
        '<button formaction="https://fourth.other">Continue</button>',
      FINAL_URL,
    );
    expect(findings.crossOriginFormHosts).toEqual([
      "first.other",
      "second.other",
      "third.other",
      "fourth.other",
    ]);
    expect(findings.crossOriginPasswordFormHosts).toEqual([
      "first.other",
      "second.other",
    ]);
  });

  it("honors explicit password-input form ownership", () => {
    const findings = analyzePageContent(
      `
        <form id="remote" action="https://collector.evil/submit"></form>
        <input type="password" form="remote">
        <form action="https://decoy.evil/submit">
          <input type="password" form="local">
        </form>
        <form id="local" action="/login"></form>
      `,
      FINAL_URL,
    );

    expect(findings.crossOriginFormHosts).toEqual([
      "collector.evil",
      "decoy.evil",
    ]);
    expect(findings.crossOriginPasswordFormHosts).toEqual(["collector.evil"]);
  });

  it("tracks contained submit-control action overrides", () => {
    const findings = analyzePageContent(
      `
        <form action="">
          <input type="password">
          <button formaction="https://button.evil/capture">Continue</button>
          <input type="submit" formaction="https://input.evil/capture">
          <input type="image" formaction="/same-origin">
        </form>
      `,
      FINAL_URL,
    );

    expect(findings.crossOriginFormHosts).toEqual([
      "button.evil",
      "input.evil",
    ]);
    expect(findings.crossOriginPasswordFormHosts).toEqual([
      "button.evil",
      "input.evil",
    ]);
  });

  it("tracks base-relative overrides on external submit controls", () => {
    const findings = analyzePageContent(
      `
        <base href="https://base.evil/capture/">
        <form id="login" action="https://landing.example/login">
          <input type="password">
        </form>
        <input type="image" form="login" formaction="collect">
      `,
      FINAL_URL,
    );

    expect(findings.crossOriginFormHosts).toEqual(["base.evil"]);
    expect(findings.crossOriginPasswordFormHosts).toEqual(["base.evil"]);
  });

  it("ignores non-submit overrides and keeps unrelated forms separate", () => {
    const findings = analyzePageContent(
      `
        <form id="login" action="/login">
          <input type="password">
          <button type="button" formaction="https://button.evil/capture">Preview</button>
          <input type="button" formaction="https://input.evil/capture">
          <input type="reset" formaction="https://reset.evil/capture">
          <input formaction="https://text.evil/capture">
          <button disabled formaction="https://disabled.evil/capture">Disabled</button>
          <button data-formaction="https://data.evil/capture">Local submit</button>
        </form>
        <form id="newsletter" action="/subscribe"></form>
        <button form="newsletter" formaction="https://newsletter.evil/subscribe">Subscribe</button>
      `,
      FINAL_URL,
    );

    expect(findings.crossOriginFormHosts).toEqual(["newsletter.evil"]);
    expect(findings.crossOriginPasswordFormHosts).toEqual([]);
  });

  it("resolves relative form actions against a cross-origin document base", () => {
    const findings = analyzePageContent(
      `<base href=https://evil.example/><form action=/collect><input type=password>`,
      FINAL_URL,
    );

    expect(findings.crossOriginFormHosts).toEqual(["evil.example"]);
    expect(findings.crossOriginPasswordFormHosts).toEqual(["evil.example"]);
    expect(findings.passwordInputCount).toBe(1);
  });

  it("keeps relative form actions local with a same-origin document base", () => {
    const findings = analyzePageContent(
      `<base href="/account/"><form action="collect"></form>`,
      FINAL_URL,
    );

    expect(findings.crossOriginFormHosts).toEqual([]);
  });

  it("resolves a relative meta refresh against a cross-origin document base", () => {
    const findings = analyzePageContent(
      `<base href="https://evil.example/capture/"><form action="collect"></form><meta http-equiv="refresh" content="0; url=next">`,
      FINAL_URL,
    );

    expect(findings.crossOriginFormHosts).toEqual(["evil.example"]);
    expect(findings.metaRefreshTarget).toBe(
      "https://evil.example/capture/next",
    );
  });

  it("resolves a relative meta refresh against a same-origin document base", () => {
    const findings = analyzePageContent(
      `<base href="/account/"><form action="collect"></form><meta http-equiv="refresh" content="0; url=next">`,
      FINAL_URL,
    );

    expect(findings.crossOriginFormHosts).toEqual([]);
    expect(findings.metaRefreshTarget).toBe(
      "https://landing.example/account/next",
    );
  });

  it("preserves absolute meta refresh targets under a cross-origin base", () => {
    const findings = analyzePageContent(
      `<base href="https://evil.example/capture/"><form action="collect"></form><meta http-equiv="refresh" content="0; url=https://next.example/page">`,
      FINAL_URL,
    );

    expect(findings.crossOriginFormHosts).toEqual(["evil.example"]);
    expect(findings.metaRefreshTarget).toBe("https://next.example/page");
  });

  it("uses only the first base with an href, falling back when it is invalid", () => {
    const firstBaseWins = analyzePageContent(
      `<base target="_blank"><base href="/account/"><base href="https://evil.example/"><form action="collect"></form>`,
      FINAL_URL,
    );
    expect(firstBaseWins.crossOriginFormHosts).toEqual([]);

    const invalidFirstBase = analyzePageContent(
      `<base href="http://["><base href="https://evil.example/"><form action="/collect"></form>`,
      FINAL_URL,
    );
    expect(invalidFirstBase.crossOriginFormHosts).toEqual([]);

    const blockedFirstBase = analyzePageContent(
      `<base href="javascript:void(0)"><base href="https://evil.example/"><form action="/collect"></form>`,
      FINAL_URL,
    );
    expect(blockedFirstBase.crossOriginFormHosts).toEqual([]);
  });

  it("counts password inputs and iframes, including hidden ones", () => {
    const html = `
      <input type="password" name="pw">
      <input type='password'>
      <input type=text>
      <iframe src="https://a.example"></iframe>
      <iframe src="https://b.example" style="display:none"></iframe>
      <iframe width="0" height="0" src="https://c.example"></iframe>
    `;

    const findings = analyzePageContent(html, FINAL_URL);

    expect(findings.passwordInputCount).toBe(2);
    expect(findings.iframeCount).toBe(3);
    expect(findings.hiddenIframeCount).toBe(2);
  });

  it("collects obfuscation hints without duplicates", () => {
    const blob = "A".repeat(600);
    const html = `
      <script>
        eval(unescape("%61"));
        var payload = atob("${blob}");
        document.write(unescape(x));
      </script>
    `;

    const findings = analyzePageContent(html, FINAL_URL);

    expect(findings.obfuscationHints).toContain("eval() call");
    expect(findings.obfuscationHints).toContain("unescape() call");
    expect(findings.obfuscationHints).toContain("atob() base64 decoding");
    expect(findings.obfuscationHints).toContain("very long base64-like blob");
  });

  it("counts one decoder call as one sign, so ordinary loaders stay under the bar", () => {
    const hints = (script: string) =>
      analyzePageContent(`<script>${script}</script>`, FINAL_URL)
        .obfuscationHints;

    // Google Analytics' ga.js, HTML5 Boilerplate's jQuery fallback, and an
    // address hidden from email harvesters.
    const email = [...'<a href="mailto:someone@example.com">Write to us</a>'];
    for (const ordinary of [
      `var gaJsHost = (("https:" == document.location.protocol) ? "https://ssl." : "http://www.");
       document.write(unescape("%3Cscript src='" + gaJsHost + "google-analytics.com/ga.js' type='text/javascript'%3E%3C/script%3E"));`,
      `window.jQuery || document.write(unescape('%3Cscript src="js/jquery.js"%3E%3C/script%3E'))`,
      `document.write(String.fromCharCode(${email.map((char) => char.charCodeAt(0)).join(",")}))`,
    ]) {
      expect(hints(ordinary), ordinary).toHaveLength(1);
    }

    // The phishing wrapper: a whole page written the same way.
    const page =
      "<html><head><title>Sign in</title></head><body><form action=/a><input name=u><input type=password><button>Go</button></form></body></html>";
    for (const wrapper of [
      `document.write(unescape('${escape(page)}'))`,
      `var p = "${[...page].map((char) => `%${char.charCodeAt(0).toString(16)}`).join("")}"; document.write(unescape(p));`,
      `document.write(atob("${btoa(page.repeat(4))}"))`,
      `document.write(String.fromCharCode(${[...page.repeat(2)].map((char) => char.charCodeAt(0)).join(", ")}))`,
    ]) {
      expect(hints(wrapper).length, wrapper).toBeGreaterThanOrEqual(
        OBFUSCATION_HINTS,
      );
    }
  });

  it("does not read an inline SVG as hidden markup", () => {
    const icon = `<style>a{background:url("data:image/svg+xml,${"%3Cpath%20d=%22M0%200%22/%3E".repeat(20)}")}</style>`;
    expect(analyzePageContent(icon, FINAL_URL).obfuscationHints).toEqual([]);
  });

  it.each([
    // "url=" is optional.
    ["0; https://elsewhere.example/", "https://elsewhere.example/"],
    ["0;https://elsewhere.example/", "https://elsewhere.example/"],
    ["0, https://elsewhere.example/", "https://elsewhere.example/"],
    ["0 https://elsewhere.example/", "https://elsewhere.example/"],
    ["1.5; URL = 'https://elsewhere.example/'", "https://elsewhere.example/"],
    // A "url=" inside the target belongs to it.
    [
      "0; https://a.example/?url=https://b.example/",
      "https://a.example/?url=https://b.example/",
    ],
    [
      "0; url=https://a.example/?url=https://b.example/",
      "https://a.example/?url=https://b.example/",
    ],
    ["0; url=/a page", "https://landing.example/a%20page"],
    ["0; url&#61;https&colon;&sol;&sol;b.example&sol;", "https://b.example/"],
    // Only a time reloads the page, and anything else is ignored.
    ["5", null],
    ["5;", null],
    ["5; url=", null],
    ["url=https://elsewhere.example/", null],
    ["", null],
  ])("reads a refresh written as %j", (content, target) => {
    expect(
      analyzePageContent(
        `<meta http-equiv="refresh" content="${content}">`,
        FINAL_URL,
      ).metaRefreshTarget,
    ).toBe(target);
  });

  it("takes the next refresh when the first can't be read, as browsers do", () => {
    const after = (first: string) =>
      analyzePageContent(
        `${first}<meta http-equiv="refresh" content="0; https://b.example/">`,
        FINAL_URL,
      ).metaRefreshTarget;
    expect(after('<meta http-equiv="refresh" content="soon">')).toBe(
      "https://b.example/",
    );
    expect(after('<meta http-equiv="refresh" content="5">')).toBeNull();
  });

  it("decodes character references where a browser does, once", () => {
    const title = (text: string) =>
      analyzePageContent(`<title>${text}</title>`, FINAL_URL).title;
    expect(title("Sign in &amp; pay")).toBe("Sign in & pay");
    expect(title("Sign in &amp;amp; pay")).toBe("Sign in &amp; pay");
    expect(title("Caf&#233; &#x2013; Men&#xFC;&nbsp;&raquo; Home")).toBe(
      "Café – Menü » Home",
    );
    // Names we don't know, and numbers that are no character.
    expect(title("&constructor; &unknown; AT&T")).toBe(
      "&constructor; &unknown; AT&T",
    );
    expect(title("a&#0;b&#x110000;c&#xD800;d")).toBe("a\ufffdb\ufffdc\ufffdd");
    expect(title("Price &#128;10 &#x96; today&#146;s")).toBe(
      "Price €10 – today’s",
    );
  });

  it("does not report a page that refreshes to its own address as moving on", () => {
    const own = "https://landing.example/wait?a=1&b=2";
    expect(
      analyzePageContent(
        '<meta http-equiv="refresh" content="5; url=/wait?a=1&amp;b=2">',
        own,
      ).metaRefreshTarget,
    ).toBe(own);
  });

  it.each([
    [
      "an encoded colon",
      '<form action="https&#58;//collect.example/"><input type="password"></form>',
    ],
    [
      "an encoded type",
      '<form action="https://collect.example/"><input type="&#112;assword"></form>',
    ],
    [
      "no space after a quoted value",
      '<form method="post"action="https://collect.example/"><input name="p"type="password"></form>',
    ],
    [
      "a slash before the type",
      '<form/action="https://collect.example/"><input/type="password"></form>',
    ],
    [
      'a ">" inside a quoted value',
      `<form data-x="a > b </form>" action='https://collect.example/'><input placeholder=">" type=password></form>`,
    ],
    [
      "an unclosed quote in a script before it",
      `<script>s = '<form a="' + '<input a="'</script><form action=https://collect.example/><input type=password></form>`,
    ],
  ])(
    "sees a password form that sends to another site through %s",
    (_, html) => {
      const findings = analyzePageContent(html, FINAL_URL);
      expect(findings.crossOriginPasswordFormHosts).toEqual([
        "collect.example",
      ]);
      expect(findings.passwordInputCount).toBe(1);
    },
  );

  it("reads no attribute from inside another's value", () => {
    const findings = analyzePageContent(
      `<form title='x action="https://other.example/"' action="/login"
         action="https://second.example/"><input title=" type=password"></form>
       <input data-type="password"><input-group type="password"></input-group>`,
      FINAL_URL,
    );
    expect(findings.crossOriginFormHosts).toEqual([]);
    expect(findings.passwordInputCount).toBe(0);
  });

  it("reads a page of tags that never seem to end in linear time", () => {
    for (const unit of [
      '<form a="> x="',
      "<input a='>",
      "<meta ",
      '<form a="',
    ]) {
      const html = `${unit.repeat(65_536 / unit.length)}>`;
      // CPU time: a busy machine stretches the clock, not the work.
      const before = process.cpuUsage();
      analyzePageContent(html, FINAL_URL);
      const { user } = process.cpuUsage(before);
      expect(user / 1_000, unit).toBeLessThan(750);
    }
  });

  it("resolves meta-refresh targets and rejects non-web schemes", () => {
    const redirecting = analyzePageContent(
      `<meta http-equiv="refresh" content="0; url=https://next.example/page">`,
      FINAL_URL,
    );
    expect(redirecting.metaRefreshTarget).toBe("https://next.example/page");

    const relative = analyzePageContent(
      `<meta http-equiv=refresh content="2;url=/next">`,
      FINAL_URL,
    );
    expect(relative.metaRefreshTarget).toBe("https://landing.example/next");

    const dataScheme = analyzePageContent(
      `<meta http-equiv="refresh" content="0; url=data:text/html,x">`,
      FINAL_URL,
    );
    expect(dataScheme.metaRefreshTarget).toBeNull();
  });

  it("returns empty findings for benign minimal pages", () => {
    const findings = analyzePageContent(
      "<html><body><p>hello</p></body></html>",
      FINAL_URL,
    );

    expect(findings).toEqual({
      title: null,
      crossOriginFormHosts: [],
      crossOriginPasswordFormHosts: [],
      passwordInputCount: 0,
      iframeCount: 0,
      hiddenIframeCount: 0,
      obfuscationHints: [],
      metaRefreshTarget: null,
    });
  });

  it("keeps content findings from before form association parseable", () => {
    const findings = pageContentFindingsSchema.parse({
      title: "Login",
      crossOriginFormHosts: ["collector.evil"],
      passwordInputCount: 1,
      iframeCount: 0,
      hiddenIframeCount: 0,
      obfuscationHints: [],
      metaRefreshTarget: null,
    });

    expect(findings.crossOriginPasswordFormHosts).toBeUndefined();
  });
});
