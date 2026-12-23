import handler from "@tanstack/react-start/server-entry";
import { withLanguages } from "pagegraph/tanstack-start/languages/server";

export default withLanguages(handler);
