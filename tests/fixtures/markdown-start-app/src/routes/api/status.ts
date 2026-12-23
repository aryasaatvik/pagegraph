import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/status")({
  server: { handlers: { GET: () => Response.json({ ok: true }) } },
});
