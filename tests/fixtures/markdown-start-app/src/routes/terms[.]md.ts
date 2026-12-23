import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/terms.md")({
  server: {
    handlers: {
      GET: () =>
        new Response("# Terms of service\n\nWhat you agree to.\n", {
          headers: { "content-type": "text/markdown" },
        }),
    },
  },
});
