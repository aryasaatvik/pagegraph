import handler from "@tanstack/react-start/server-entry";
import { env } from "cloudflare:workers";
import { withMarkdown } from "pagegraph/tanstack-start/markdown";

declare module "@tanstack/react-start" {
  interface Register {
    server: { requestContext: { fixtureHost: string } };
  }
}

const server = withMarkdown(handler, { assets: env.ASSETS });

export default {
  fetch: (request: Request) => server.fetch(request, { context: { fixtureHost: "forwarded" } }),
};
