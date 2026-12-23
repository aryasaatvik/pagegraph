import { createFileRoute } from "@tanstack/react-router";
import { llmsFullTxt } from "pagegraph/tanstack-start/server";

export const Route = createFileRoute("/llms-full.txt")({
  server: { handlers: { GET: llmsFullTxt() } },
});
