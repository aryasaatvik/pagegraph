import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/reference.md")({
  server: {
    handlers: {
      GET: ({ request }) =>
        new Response(
          `# API reference\n\nEvery endpoint.${request.headers.has("cookie") ? "\n\nSigned in." : ""}\n`,
          {
            headers: { "content-type": "text/markdown", "cache-control": "public, s-maxage=3600" },
          },
        ),
    },
  },
});
