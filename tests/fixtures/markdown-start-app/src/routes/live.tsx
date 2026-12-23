import { createFileRoute } from "@tanstack/react-router";

/** An HTML page without a twin, rendered per request. */
export const Route = createFileRoute("/live")({ component: () => <h1>Live</h1> });
