import { describe, expect, it } from "vitest";

import {
  decodeLocale,
  encodeLocale,
  localeGaps,
  pageMessages,
  updateLocale,
  type LocaleFile,
} from "../../src/languages/locale-file";
import { messageId } from "../../src/languages/message";

const message = (source: string) => ({ id: messageId([source]), source });
const key = (source: string) => messageId([source]).slice(0, 16);
const nav = message("Pricing");
const old = message("Old headline");
const locale: LocaleFile = {
  version: 1,
  messages: {
    [old.id]: { source: old.source, translation: "Titular", reviewed: true, pages: ["/pricing"] },
    [nav.id]: { source: nav.source, translation: "Precios", reviewed: true, pages: ["/pricing"] },
  },
};
const updated = updateLocale(locale, [
  { path: "/features", messages: [nav], problems: [] },
  { path: "/pricing", messages: [nav, message("New headline")], problems: [] },
]);

describe("a language file", () => {
  it("records where messages render, adds new ones and keeps translations no page uses", () => {
    expect(updated.messages[nav.id]).toEqual({
      source: "Pricing",
      translation: "Precios",
      reviewed: true,
      pages: ["/features", "/pricing"],
    });
    expect(updated.messages[old.id]).toMatchObject({ translation: "Titular", pages: [] });
    expect(localeGaps(updated)).toEqual([
      {
        reason: "missing",
        source: "New headline",
        pages: ["/pricing"],
        problem: "no translation",
      },
    ]);
    expect(decodeLocale(encodeLocale(updated))).toEqual(updated);
  });

  it("does not change when the same copy renders in another order", () => {
    const again = updateLocale(updated, [
      { path: "/features", messages: [nav], problems: [] },
      { path: "/pricing", messages: [message("New headline"), nav], problems: [] },
    ]);
    expect(encodeLocale(again)).toBe(encodeLocale(updated));
  });

  it("gives a page only its own usable translations", () => {
    expect(pageMessages(updated, "/features")).toEqual({ [key("Pricing")]: "Precios" });
    expect(pageMessages(updated, "/pricing")).toEqual({ [key("Pricing")]: "Precios" });
    const broken = structuredClone(updated) as {
      messages: Record<string, { translation: string }>;
    };
    broken.messages[nav.id]!.translation = "Precios {extra}";
    expect(pageMessages(broken as unknown as LocaleFile, "/pricing")).toEqual({});
    expect(localeGaps(broken as unknown as LocaleFile)).toMatchObject([
      { reason: "invalid", source: "Pricing", pages: ["/features", "/pricing"] },
      { reason: "missing" },
    ]);
  });
});
