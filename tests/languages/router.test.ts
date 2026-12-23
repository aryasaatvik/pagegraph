import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bindLanguage } from "../../src/languages/router";
import { matchLanguage } from "../../src/react/language";

const spanishRouter = (basepath?: string) => {
  const root = createRootRoute();
  const paths = ["/pricing", "/features", "/about"] as const;
  const router = createRouter({
    routeTree: root.addChildren(
      paths.map((path) => createRoute({ getParentRoute: () => root, path })),
    ),
    history: createMemoryHistory({ initialEntries: [`${basepath ?? ""}/es/pricing`] }),
    ...(basepath === undefined ? {} : { basepath }),
  });
  const page = async () => ({ default: {} });
  bindLanguage(
    router,
    { language: "es", draft: true, messages: {} },
    { "/pricing": page, "/features": page },
  );
  const { path } = matchLanguage(router.options)!;
  return { router, path };
};
const link = (router: ReturnType<typeof spanishRouter>["router"], to: string) => {
  const { publicHref, external } = router.buildLocation({ to } as never);
  return { publicHref, external };
};

afterEach(() => void vi.unstubAllEnvs());

describe("a router serving Spanish", () => {
  it.each([undefined, "/shop"])("keeps translated links in the language under base %s", (base) => {
    vi.stubEnv("TSS_ROUTER_BASEPATH", base ?? "");
    const { router, path } = spanishRouter(base);
    const at = base ?? "";
    expect(router.latestLocation.pathname).toBe("/pricing");
    expect(link(router, "/features")).toEqual({
      publicHref: `${at}/es/features`,
      external: false,
    });
    expect(link(router, "/about")).toEqual({ publicHref: `${at}/about`, external: true });
    expect(path(`${at}/features?plan=pro#top`)).toBe(`${at}/es/features?plan=pro#top`);
    expect(path(`${at}/about`)).toBe(`${at}/about`);
  });
});
