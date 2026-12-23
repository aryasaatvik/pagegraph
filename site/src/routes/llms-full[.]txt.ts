import { createFileRoute } from "@tanstack/react-router";
import { llmsFullTxt } from "pagegraph/tanstack-start/server";

/** The Markdown twin of every page llms.txt lists, in one file. */
export const Route = createFileRoute("/llms-full.txt")({
  server: { handlers: { GET: llmsFullTxt() } },
});
