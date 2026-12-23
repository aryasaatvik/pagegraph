import { createRouter } from "@tanstack/react-router";
import { localizeRouter } from "pagegraph/tanstack-start/languages";

import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return localizeRouter(createRouter({ routeTree, defaultPreload: "intent" }));
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
