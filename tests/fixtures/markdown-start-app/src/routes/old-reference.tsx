import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/old-reference")({
  beforeLoad: () => {
    throw redirect({ to: "/reference", statusCode: 301 });
  },
});
