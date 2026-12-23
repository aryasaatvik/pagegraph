import handler from "@tanstack/react-start/server-entry";
import { withLanguages } from "pagegraph/tanstack-start/languages/server";

export default { fetch: withLanguages((request: Request) => handler.fetch(request)) };
