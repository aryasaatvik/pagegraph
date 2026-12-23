import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => {
  const page = (path: string, fields: object = {}) => ({
    path,
    kind: "page",
    source: "route",
    policy: { kind: "page" },
    markdown: "source",
    llms: "Pages",
    head: { title: `Title of ${path}`, description: `About ${path}` },
    ...fields,
  });
  return {
    graph: {
      nodes: [
        page("/"),
        page("/pricing", { policy: { kind: "page", robots: "max-image-preview:none" } }),
        page("/private", { policy: { kind: "page", robots: "noindex, follow" } }),
        page("/moved", { llms: undefined, policy: { kind: "page", redirectTo: "/pricing" } }),
        page("/lost", { llms: undefined }),
        page("/plain", { markdown: undefined, llms: undefined }),
      ],
      edges: [],
    },
    site: { origin: "https://example.com", indexable: true, robots: {} },
    markdown: { origin: "https://example.com" },
    facts: undefined,
  };
});
vi.mock("virtual:pagegraph/runtime", () => runtime);
// Captures run only in dev and while prerendering; these tests are the deployed server.
vi.stubEnv("DEV", false);

import { withMarkdown } from "../../src/tanstack-start/markdown";
import { llmsFullTxt } from "../../src/tanstack-start/server";

const origin = "https://example.com";
const html = (body: string, headers: HeadersInit = {}) =>
  new Response(body, { headers: { "content-type": "text/html; charset=utf-8", ...headers } });
const text = (body: string, headers: HeadersInit = {}) =>
  new Response(body, { headers: { "content-type": "text/markdown", ...headers } });

/** A Start app: it renders pages and refuses clients that do not take HTML, as Start does. */
const app = vi.fn(async (request: Request): Promise<Response> => {
  const { pathname } = new URL(request.url);
  const accept = request.headers.get("accept") ?? "*/*";
  if (pathname === "/pricing.md")
    return text(request.headers.has("cookie") ? "# Pricing for you" : "# Pricing", {
      "cache-control": "public, s-maxage=3600",
      "cloudflare-cdn-cache-control": "max-age=3600",
    });
  if (pathname === "/index.md") return text("# Home");
  if (pathname === "/private.md") return text("# Private");
  if (pathname === "/api") return Response.json({ method: request.method });
  if (!/text\/html|\*\/\*/.test(accept)) return Response.json({}, { status: 406 });
  if (pathname === "/moved" || pathname === "/old")
    return new Response(null, { status: 301, headers: { location: "/pricing" } });
  if (["/", "/pricing", "/private", "/lost", "/plain"].includes(pathname))
    return html(`page ${pathname}`, { vary: "Cookie", link: "</app.css>; rel=preload" });
  return new Response("missing", { status: 404, headers: { "content-type": "text/html" } });
});

const get = (
  path: string,
  accept: string | null,
  {
    server = withMarkdown({ fetch: app }),
    ...init
  }: RequestInit & {
    server?: ReturnType<typeof withMarkdown>;
  } = {},
) => {
  const headers = new Headers(init.headers);
  if (accept !== null) headers.set("accept", accept);
  return server.fetch(new Request(new URL(path, origin), { ...init, headers }));
};

beforeEach(() => {
  app.mockClear();
  runtime.site.indexable = true;
});

describe("a page with a twin", () => {
  it.each([null, "*/*", "text/html,*/*;q=0.8", "text/*"])(
    "answers %s with HTML",
    async (accept) => {
      const response = await get("/pricing", accept);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("page /pricing");
      expect(response.headers.get("vary")).toBe("Cookie, Accept");
      expect(response.headers.get("link")).toBe(
        '</app.css>; rel=preload, </pricing.md>; rel="alternate"; type="text/markdown"',
      );
    },
  );

  it("answers a client that prefers Markdown with the twin, outside shared caches", async () => {
    const response = await get("/pricing?utm_source=x", "text/markdown, text/html;q=0.9");
    expect(await response.text()).toBe("# Pricing");
    expect(Object.fromEntries(response.headers)).toEqual({
      "cache-control": "private, no-cache",
      "content-location": "/pricing.md?utm_source=x",
      "content-type": "text/markdown; charset=utf-8",
      link: '</pricing>; rel="canonical"',
      vary: "Accept",
    });
  });

  it("keeps the twin's own URL cacheable and independent of Accept", async () => {
    const response = await get("/pricing.md", "text/html");
    expect(await response.text()).toBe("# Pricing");
    expect(response.headers.get("cache-control")).toBe("public, s-maxage=3600");
    expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("max-age=3600");
    expect(response.headers.get("vary")).toBeNull();
  });

  it("passes the query on to the twin at both URLs", async () => {
    await get("/pricing?plan=team", "text/markdown");
    await get("/pricing.md?plan=team", "*/*");
    expect(app.mock.calls.map(([request]) => request.url)).toEqual([
      "https://example.com/pricing.md?plan=team",
      "https://example.com/pricing.md?plan=team",
    ]);
  });

  it("refuses a client that takes neither format", async () => {
    const response = await get("/pricing", "application/json");
    expect(response.status).toBe(406);
    expect(response.headers.get("vary")).toBe("Accept");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(app).not.toHaveBeenCalled();
  });

  it.each(["text/html", "text/markdown", "image/png"])(
    "answers HEAD like GET, without a body, for %s",
    async (accept) => {
      const full = await get("/pricing", accept);
      const head = await get("/pricing", accept, { method: "HEAD" });
      expect(head.status).toBe(full.status);
      expect(Object.fromEntries(head.headers)).toEqual(Object.fromEntries(full.headers));
      expect(await head.text()).toBe("");
    },
  );

  it("falls back to HTML when the twin is missing, and says so when HTML is refused", async () => {
    const response = await get("/lost", "text/markdown, text/html;q=0.5");
    expect(await response.text()).toBe("page /lost");
    expect(response.headers.get("vary")).toContain("Accept");
    const refused = await get("/lost", "text/markdown");
    expect(refused.status).toBe(406);
    expect(await refused.text()).toContain("available as text/html.");
    expect((await get("/lost.md", "*/*")).status).toBe(404);
  });

  it("does not take a catch-all HTML page at the twin's URL for Markdown", async () => {
    const server = withMarkdown({ fetch: async () => html("app shell") });
    const response = await get("/pricing", "text/markdown, */*;q=0.1", { server });
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  it("surfaces a failing twin instead of hiding it behind HTML", async () => {
    const server = withMarkdown({ fetch: async () => new Response("boom", { status: 500 }) });
    const response = await get("/pricing", "text/markdown, text/html;q=0.5", { server });
    expect(response.status).toBe(500);
    expect(response.headers.get("vary")).toBe("Accept");
  });

  it("keeps noindex pages and previews out of search in Markdown too", async () => {
    const robots = async (path: string) =>
      (await get(path, "text/markdown")).headers.get("x-robots-tag");
    expect(await robots("/private")).toBe("noindex");
    expect(await robots("/private.md")).toBe("noindex");
    expect(await robots("/pricing")).toBeNull();
    // As in the page's own meta tag, the head's value wins over the route's.
    const [home] = runtime.graph.nodes;
    const { head } = home!;
    home!.head = Object.assign({}, head, { robots: "noindex" });
    expect(await robots("/")).toBe("noindex");
    home!.head = head;
    runtime.site.indexable = false;
    expect(await robots("/pricing")).toBe("noindex");
  });
});

describe("everything else", () => {
  it("leaves other methods, API routes and pages without a twin to the app", async () => {
    const posted = await get("/pricing", "text/markdown", { method: "POST" });
    expect(posted.status).toBe(406);
    expect(app.mock.lastCall?.[0].method).toBe("POST");
    expect(await (await get("/api", "text/markdown")).json()).toEqual({ method: "GET" });
    const plain = await get("/plain", "text/markdown, text/html;q=0.5");
    expect(await plain.text()).toBe("page /plain");
    expect(plain.headers.get("vary")).toBe("Cookie");
    expect(plain.headers.get("link")).not.toContain("alternate");
  });

  it("keeps the app's 406 for a real page, but not for a redirect or a missing one", async () => {
    const page = await get("/plain", "text/markdown");
    expect(page.status).toBe(406);
    expect(page.headers.get("vary")).toBe("Accept");
    for (const path of ["/old", "/moved"]) {
      const moved = await get(path, "text/markdown");
      expect(moved.status).toBe(301);
      expect(moved.headers.get("location")).toBe("/pricing");
    }
    expect((await get("/nowhere", "text/markdown")).status).toBe(404);
  });

  it("passes malformed escapes through and hides capture paths", async () => {
    expect((await get("/guides/%ZZ.md", "*/*")).status).toBe(404);
    expect(app).toHaveBeenCalledOnce();
    for (const path of ["/__pagegraph/markdown.json", "/pricing.document.json"])
      expect((await get(path, "*/*")).status).toBe(404);
    expect(app).toHaveBeenCalledOnce();
  });
});

describe("static files", () => {
  const files: Record<string, () => Response> = {
    "/pricing": () => html("static pricing", { etag: '"html"' }),
    "/pricing.md": () => text("# Static pricing", { etag: '"md"' }),
    "/logo.svg": () => new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }),
  };
  const assets = {
    fetch: vi.fn(async (request: Request) => {
      const file = files[new URL(request.url).pathname]?.();
      if (file === undefined) return new Response(null, { status: 404 });
      const etag = file.headers.get("etag");
      return etag !== null && request.headers.get("if-none-match") === etag
        ? new Response(null, { status: 304, headers: { etag } })
        : file;
    }),
  };
  const server = withMarkdown({ fetch: app }, { assets });

  it("come before the app, for both formats and for other files", async () => {
    expect(await (await get("/pricing", "text/html", { server })).text()).toBe("static pricing");
    expect(await (await get("/pricing", "text/markdown", { server })).text()).toBe(
      "# Static pricing",
    );
    expect(await (await get("/logo.svg", "image/*", { server })).text()).toBe("<svg/>");
    expect(app).not.toHaveBeenCalled();
    expect(await (await get("/", "text/html", { server })).text()).toBe("page /");
  });

  it("revalidate each format against its own ETag", async () => {
    const revalidate = (accept: string, etag: string) =>
      get("/pricing", accept, { server, headers: { "if-none-match": etag } });
    for (const [accept, own, other] of [
      ["text/html", '"html"', '"md"'],
      ["text/markdown", '"md"', '"html"'],
    ] as const) {
      const fresh = await revalidate(accept, own);
      expect(fresh.status).toBe(304);
      expect(fresh.headers.get("vary")).toBe("Accept");
      expect((await revalidate(accept, other)).status).toBe(200);
    }
  });

  it("never see a write", async () => {
    assets.fetch.mockClear();
    await get("/api", "*/*", { server, method: "POST" });
    expect(assets.fetch).not.toHaveBeenCalled();
  });
});

describe("llms-full.txt", () => {
  const serve = (options?: Parameters<typeof llmsFullTxt>[0]) => {
    const server = withMarkdown({
      fetch: async (request) =>
        new URL(request.url).pathname === "/llms-full.txt"
          ? llmsFullTxt(options)({ request })
          : app(request),
    });
    return get("/llms-full.txt?plan=team", "*/*", { server, headers: { cookie: "session=1" } });
  };

  it("joins the public twins of the pages llms.txt lists, without the requester's cookies or query", async () => {
    const response = await serve({ sections: ["# More\n\nElsewhere."] });
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await response.text()).toBe(
      "# Home\n\n---\n\n# Pricing\n\n---\n\n# Private\n\n# More\n\nElsewhere.\n",
    );
    expect(app.mock.calls.map(([request]) => new URL(request.url).search)).toEqual(["", "", ""]);
  });

  it("links the pages that do not fit", async () => {
    expect(await (await serve({ maxBytes: 16 })).text()).toBe(
      "# Home\n\n---\n\n# Pricing\n\n# More pages\n\n## Pages\n\n" +
        "- [Title of /private](https://example.com/private.md): About /private\n",
    );
  });

  it("names a page whose twin is missing, and a server entry that is not wired", async () => {
    app.mockImplementationOnce(async () => new Response(null, { status: 404 }));
    await expect(serve()).rejects.toThrow("/index.md returned 404");
    await expect(
      llmsFullTxt()({ request: new Request(`${origin}/llms-full.txt`) }),
    ).rejects.toThrow("export withMarkdown(handler)");
  });
});
