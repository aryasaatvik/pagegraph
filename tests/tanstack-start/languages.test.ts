import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SeoGraph, SeoNode } from "../../src/core/graph";

vi.mock("virtual:pagegraph/languages", () => ({
  defaultLanguage: "en",
  languages: {
    es: { "/pricing": async () => ({ default: {} }), "/café": async () => ({ default: {} }) },
    de: { "/pricing": async () => ({ default: {} }), "/café": async () => ({ default: {} }) },
  },
  drafts: ["es"],
  alternates: { "/pricing": { en: "en_US", de: "de_DE" } },
  twins: ["/de/café.md"],
}));

import {
  languagePages,
  resolveLanguages,
  type LanguagesOptions,
} from "../../src/tanstack-start/languages/config";
import { withLanguages } from "../../src/tanstack-start/languages/server";

const pages = ["/pricing"];

describe("pagegraph({ languages })", () => {
  it.each([
    [{ default: "en", es: { status: "public", pages } }, 'use "draft" or "live"'],
    [{ default: "en" }, "needs a language besides the default"],
    [{ default: "en", "es-mx": { status: "draft", pages } }, 'write "es-MX"'],
    [{ default: "en", spanish_: { status: "draft", pages } }, "is not a language tag"],
    [{ default: "en", es: "draft" }, 'needs { status: "draft" | "live", pages: [...] }'],
  ])("rejects %j", (options, message) => {
    expect(() => resolveLanguages(options as unknown as LanguagesOptions)).toThrow(message);
  });

  it("serves concrete graph pages and rejects a pattern that matches none", () => {
    const node = (path: string, policy = {}): [string, SeoNode] => [
      path,
      { path, kind: "page", source: "route", policy: { kind: "page", ...policy } },
    ];
    const graph: SeoGraph = {
      nodes: new Map([
        node("/tools/a"),
        node("/tools/b"),
        node("/tools/$slug"),
        node("/tools/old", { redirectTo: "/tools/a" }),
        node("/about"),
      ]),
      edges: [],
    };
    const match = (...patterns: Array<string>) =>
      languagePages(graph, "es", { status: "draft", pages: patterns });
    expect(match("/tools/*")).toEqual(["/tools/a", "/tools/b"]);
    expect(() => match("/about", "/missing")).toThrow('"/missing" in "es" matches no page');
  });
});

describe("withLanguages", () => {
  const app = vi.fn(async (request: Request) => new Response(new URL(request.url).pathname));
  const request = (path: string) =>
    withLanguages({ fetch: app }).fetch(new Request(`https://example.com${path}`));
  beforeEach(() => {
    vi.stubEnv("PAGEGRAPH_LANGUAGE", "en");
    app.mockClear();
  });

  it.each(["/es/pricing", "/es/pricing/", "/es/caf%C3%A9"])(
    "serves %s as a draft",
    async (path) => {
      const response = await request(path);
      expect(await response.text()).toBe(path);
      expect(response.headers.get("x-robots-tag")).toBe("noindex");
    },
  );

  it.each(["/de/pricing", "/de/caf%C3%A9", "/de/caf%C3%A9.md"])(
    "serves %s as a published page",
    async (path) => {
      const response = await request(path);
      expect(await response.text()).toBe(path);
      expect(response.headers.has("x-robots-tag")).toBe(false);
    },
  );

  it.each(["/pricing", "/espresso", "/ES/pricing"])("leaves %s to the app", async (path) => {
    const response = await request(path);
    expect(await response.text()).toBe(path);
    expect(response.headers.has("x-robots-tag")).toBe(false);
  });

  it.each([
    ["/es", "/"],
    ["/es/about?plan=pro", "/about?plan=pro"],
    ["/es/pricing.md", "/pricing.md"],
    ["/es/caf%C3%A9.md", "/caf%C3%A9.md"],
    ["/de/pricing.md", "/pricing.md"],
    ["/de/members/a%20b?token=x&token=y%2F", "/members/a%20b?token=x&token=y%2F"],
    ["/de/API/Status", "/API/Status"],
    ["/es//evil.example/x", "/evil.example/x"],
    ["/es/%5Cevil.example", "/%5Cevil.example"],
  ])("sends untranslated %s to %s before the app sees it", async (path, location) => {
    const response = await request(path);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(location);
    expect(app).not.toHaveBeenCalled();
  });

  it("refuses to prerender a draft whose head allows indexing", async () => {
    vi.stubEnv("TSS_PRERENDERING", "true");
    const html = (head: string) => async () =>
      new Response(`<head>${head}</head>`, { headers: { "content-type": "text/html" } });
    const render = (head: string) =>
      withLanguages({ fetch: html(head) }).fetch(new Request("https://example.com/es/pricing"));
    try {
      expect((await render('<meta name="robots" content="noindex"/>')).status).toBe(200);
      const open = await render('<meta name="robots" content="index, follow"/>');
      expect(open.status).toBe(500);
      expect(await open.text()).toContain("/es/pricing is a draft but its head allows indexing");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
