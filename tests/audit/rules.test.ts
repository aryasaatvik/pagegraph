import { describe, expect, it } from "vitest";

import { evaluateRules, pageRules } from "../../src/audit/rules";
import { extractDocumentSignals } from "../../src/audit/scanners/http";
import type { AuditOptions } from "../../src/audit/model";
import type { ScannerInput, ScannerObservation } from "../../src/audit/scanner";

const input = (options: AuditOptions = {}): ScannerInput => ({
  target: { url: "https://example.test/docs" },
  options,
});

const observation = (evidence: unknown): ScannerObservation => ({ evidence });

describe("SEO audit page rules", () => {
  it("evaluates title, description, canonical, and status as pure findings", () => {
    const findings = evaluateRules(
      pageRules,
      observation({
        status: 200,
        title: "Docs",
        description: "Short",
      }),
      input({
        policy: {
          titleMinLength: 10,
          descriptionMinLength: 10,
          requireCanonical: true,
        },
      }),
    );

    expect(findings).toEqual([
      expect.objectContaining({ rule: "title-length", severity: "editorial" }),
      expect.objectContaining({
        rule: "description-length",
        severity: "editorial",
      }),
      expect.objectContaining({
        rule: "missing-canonical",
        severity: "structural",
      }),
    ]);
    expect(findings.every((finding) => finding.target === "https://example.test/docs")).toBe(true);
  });

  it("reports an HTTP failure without treating it as editorial copy feedback", () => {
    const findings = evaluateRules(
      pageRules,
      observation({
        status: 404,
        title: "Not found page",
        description: "A sufficiently long description for this fixture page.",
        canonical: "https://example.test/docs",
      }),
      input(),
    );

    expect(findings).toEqual([
      expect.objectContaining({
        rule: "http-status",
        severity: "structural",
        observed: 404,
      }),
    ]);
  });

  it("uses page evidence from a probe collection and validates the self-canonical", () => {
    const findings = evaluateRules(
      pageRules,
      observation([
        { kind: "page-head", status: 200 },
        {
          kind: "page-html",
          status: 200,
          finalUrl: "https://example.test/docs",
          document: {
            title: "A descriptive documentation page title",
            description: "A concise description that is long enough for the configured policy.",
            canonicalUrl: "https://example.test/other",
          },
        },
      ]),
      input(),
    );

    expect(findings).toEqual([
      expect.objectContaining({
        rule: "canonical-mismatch",
        severity: "structural",
      }),
    ]);
  });

  it("reports a page it never received as that, without judging the page's metadata", () => {
    const failures = (page: unknown) =>
      evaluateRules(
        pageRules,
        observation([{ kind: "page-head", status: 200 }, page, { kind: "robots", status: 200 }]),
        input(),
      ).map(({ rule, severity, observed }) => ({ rule, severity, observed }));
    const document = extractDocumentSignals(
      "<!doctype html><title>Oops</title><body><p>Error</p></body>",
      "text/html",
      new URL("https://example.test/docs"),
    );

    expect(failures({ kind: "page-html", status: null, error: "socket hang up" })).toEqual([
      { rule: "fetch-failed", severity: "structural", observed: "socket hang up" },
    ]);
    expect(failures({ kind: "page-html", status: 403, error: null, document })).toEqual([
      { rule: "fetch-blocked", severity: "structural", observed: 403 },
    ]);
    expect(failures({ kind: "page-html", status: 500, error: null, document })).toEqual([
      { rule: "http-status", severity: "structural", observed: 500 },
    ]);
  });

  it("measures and compares text with its HTML entities decoded", () => {
    const title =
      "Teams &amp; roles: who can&#x27;t invite others &mdash; Example &quot;Docs&quot;";
    const document = extractDocumentSignals(
      `<!doctype html><html><head><title>${title}</title><meta name="description" content="${"&#39;".repeat(60)}"><link rel="canonical" href="https://example.test/docs?a=1&amp;b=2"></head><body><main><h1>Teams &amp; roles</h1></main></body></html>`,
      "text/html",
      new URL("https://example.test/docs"),
    );
    expect(document.title).toBe('Teams & roles: who can\'t invite others — Example "Docs"');
    expect(document.description).toBe("'".repeat(60));

    const finalUrl = "https://example.test/docs?a=1&b=2";
    expect(
      evaluateRules(
        pageRules,
        observation([{ kind: "page-html", status: 200, finalUrl, document }]),
        input(),
      ),
    ).toEqual([]);
  });

  it("accepts nested document/head evidence and honors policy opt-outs", () => {
    const findings = evaluateRules(
      pageRules,
      observation({
        status: 200,
        document: {
          title: "A descriptive documentation page title",
          description: "A concise description that is long enough for the configured policy.",
          canonical: "https://example.test/docs",
        },
      }),
      input({
        policy: {
          titleMinLength: 10,
          descriptionMinLength: 10,
          requireCanonical: false,
        },
      }),
    );

    expect(findings).toEqual([]);
  });

  it("does not mutate evidence or input options", () => {
    const options: AuditOptions = {
      policy: { titleMinLength: 10, descriptionMinLength: 10 },
    };
    const evidence = { title: "Docs", description: "Short" };
    const beforeOptions = structuredClone(options);
    const beforeEvidence = structuredClone(evidence);

    evaluateRules(pageRules, observation(evidence), input(options));

    expect(options).toEqual(beforeOptions);
    expect(evidence).toEqual(beforeEvidence);
  });

  it("reports the rendered document's content findings through the http evidence", () => {
    const html =
      '<!doctype html><html><head><title>Docs home | Example</title><meta name="description" content="A concise description that is long enough for the configured policy."><link rel="canonical" href="https://example.test/docs"></head><body><main><h2>Docs</h2><h4>Start</h4><p>Four words of copy.</p></main></body></html>';
    const document = extractDocumentSignals(
      html,
      "text/html",
      new URL("https://example.test/docs"),
    );
    expect(document.wordCount).toBe(6);
    expect(document.content?.outline.map((heading) => heading.level)).toEqual([2, 4]);

    const findings = evaluateRules(
      pageRules,
      observation([
        { kind: "page-html", status: 200, finalUrl: "https://example.test/docs", document },
      ]),
      input(),
    );
    expect(findings.map((finding) => [finding.scanner, finding.rule, finding.severity])).toEqual([
      ["rules", "missing-h1", "structural"],
      ["rules", "heading-level-skip", "editorial"],
    ]);

    // A truncated body could hide the H1 past the cutoff, so it gets no content verdict.
    const truncated = extractDocumentSignals(
      html,
      "text/html",
      new URL("https://example.test/docs"),
      true,
    );
    expect(truncated.content).toBeNull();
  });
});
