import type { AnyRouter } from "@tanstack/react-router";
import { languages } from "virtual:pagegraph/browser-languages";

import { bindLanguage, type LanguagePacket } from "./router";

/** Runs before hydration, so the first render already has the page's language and translations. */
export async function startLanguage(router: AnyRouter, packet: LanguagePacket): Promise<void> {
  const pages = await languages[packet.language]?.();
  if (pages !== undefined) bindLanguage(router, packet, pages.default);
}
