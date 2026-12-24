import { describe, expect, it } from "vitest";

import {
  decodeLocale,
  emptyLocale,
  encodeLocale,
  localeGaps,
  pageMessages,
  pruneLocale,
  updateLocale,
  type LocaleFile,
} from "../../src/languages/locale-file";
import { messageId, templateTree } from "../../src/languages/message";

const message = (source: string) => ({ id: messageId([source]), source });
const key = (source: string) => messageId([source]).slice(0, 16);
const nav = message("Pricing");
const old = message("Icons for every app");
const locale: LocaleFile = {
  version: 1,
  messages: {
    [old.id]: {
      source: old.source,
      translation: "Titular",
      reviewed: "Titular",
      pages: ["/pricing"],
    },
    [nav.id]: {
      source: nav.source,
      translation: "Precios",
      reviewed: "Precios",
      pages: ["/pricing"],
    },
  },
};
const updated = updateLocale(locale, [
  { path: "/features", messages: [nav], problems: [] },
  { path: "/pricing", messages: [nav, message("Get started today")], problems: [] },
]);

describe("a language file", () => {
  it("records where messages render, adds new ones and keeps translations no page uses", () => {
    expect(updated.messages[nav.id]).toEqual({
      source: "Pricing",
      translation: "Precios",
      reviewed: "Precios",
      pages: ["/features", "/pricing"],
    });
    expect(updated.messages[old.id]).toMatchObject({ translation: "Titular", pages: [] });
    expect(localeGaps(updated)).toEqual([
      {
        reason: "missing",
        source: "Get started today",
        pages: ["/pricing"],
        problem: "no translation",
      },
    ]);
    expect(decodeLocale(encodeLocale(updated))).toEqual(updated);
  });

  it("does not change when the same copy renders in another order", () => {
    const again = updateLocale(updated, [
      { path: "/features", messages: [nav], problems: [] },
      { path: "/pricing", messages: [message("Get started today"), nav], problems: [] },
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

/** A file as builds left it: `now` is on /pricing, `before` no longer is. */
const revised = (
  now: Record<string, string>,
  before: Record<string, string>,
  reviewed: Record<string, string> = {},
): LocaleFile => ({
  version: 1,
  messages: Object.fromEntries(
    [
      ...Object.entries(before).map((entry) => [...entry, []] as const),
      ...Object.entries(now).map((entry) => [...entry, ["/pricing"]] as const),
    ].map(([source, translation, pages]) => [
      messageId([source]),
      { source, translation, reviewed: reviewed[source] ?? "", pages },
    ]),
  ),
});
const gaps = (...args: Parameters<typeof revised>) =>
  localeGaps(revised(...args)).map(({ reason, problem }) => [reason, problem]);

describe("changed English", () => {
  it("names the earlier wording when it is clear", () => {
    expect(
      gaps({ "Cancel any time.": "" }, { "Cancel at any time.": "Cancela cuando quieras." }),
    ).toEqual([
      ["stale", 'English changed since this was translated; it was "Cancel at any time."'],
    ]);
    expect(gaps({ "Starter is $12.": "" }, { "Starter is $9.": "Starter cuesta 9 $." })).toEqual([
      ["stale", expect.stringContaining('"Starter is $9."')],
    ]);
  });

  it.each([
    ["different copy", { "Read the guide": "" }, { "Cancel at any time.": "Cancela." }],
    ["a wording never translated", { "Cancel any time.": "" }, { "Cancel at any time.": "" }],
    [
      "a wording that became another message",
      { "Cancel at any time!": "¡Cancela!", "Cancel it any other time": "" },
      { "Cancel at any time.": "Cancela." },
    ],
  ])("calls %s missing", (_name, now, before) => {
    expect(gaps(now, before).map(([reason]) => reason)).toContain("missing");
    expect(gaps(now, before).map(([reason]) => reason)).not.toContain("stale");
  });

  it("prefers the newest of equal wordings", () => {
    const [gap] = localeGaps(
      revised(
        { "Plans from $12 a month": "" },
        { "Plans from $5 a month": "viejo", "Plans from $9 a month": "nuevo" },
      ),
    );
    expect(gap?.previous?.translation).toBe("nuevo");
  });

  it("is pruned only after the new English is translated", () => {
    const before = { "Cancel at any time.": "Cancela.", "Old headline": "Titular" };
    const waiting = pruneLocale(revised({ "Cancel any time.": "" }, before));
    expect(waiting.removed.map(({ source }) => source)).toEqual(["Old headline"]);
    expect(waiting.kept).toBe(1);
    const done = pruneLocale(revised({ "Cancel any time.": "Cancela." }, before));
    expect(done).toMatchObject({ kept: 0, removed: [{}, {}] });
    expect(Object.values(done.locale.messages)).toHaveLength(1);
  });
});

describe("review", () => {
  it("covers one exact translation", () => {
    const now = { Buy: "Comprar" };
    expect(gaps(now, {})).toEqual([["unreviewed", "translation not reviewed"]]);
    expect(gaps(now, {}, { Buy: "Comprar" })).toEqual([]);
    expect(gaps({ Buy: "Compra ya" }, {}, { Buy: "Comprar" })).toEqual([
      ["unreviewed", "translation changed since it was reviewed"],
    ]);
  });

  it("cannot approve a translation that is missing or invalid", () => {
    expect(gaps({ Buy: "" }, {}, { Buy: "" })[0]?.[0]).toBe("missing");
    expect(gaps({ Buy: "{x}" }, {}, { Buy: "{x}" })[0]?.[0]).toBe("invalid");
  });
});

describe("messages that need no translator", () => {
  const recorded = (source: string, glossary = {}, before = emptyLocale) => {
    const id = messageId(templateTree(source));
    const page = { path: "/a", problems: [], messages: [{ id, source }] };
    return updateLocale(before, [page], glossary).messages[id];
  };

  it.each(["512×512", "1024x1024", "{amount} / {count}", "•"])("approves %s as it is", (source) => {
    expect(recorded(source)).toMatchObject({ translation: source, reviewed: source });
  });

  it.each(["$2", "50%", "1,234.5", "12/24", "16 px", "Pro", "{n, plural, one {#} other {#}}"])(
    "leaves %s to a translator",
    (source) => expect(recorded(source)).toMatchObject({ translation: "", reviewed: "" }),
  );

  it("approves a glossary term, and only the whole term", () => {
    const glossary = { Starter: "Starter", Export: "Exportar" };
    expect(recorded("Export", glossary)).toMatchObject({
      translation: "Exportar",
      reviewed: "Exportar",
    });
    expect(recorded("Export icons", glossary)?.translation).toBe("");
  });

  it("keeps a translation someone chose", () => {
    const id = messageId(["Export"]);
    const written = { source: "Export", translation: "Descargar", reviewed: "", pages: ["/a"] };
    const before = { version: 1, messages: { [id]: written } } as const;
    expect(recorded("Export", { Export: "Exportar" }, before)).toEqual(written);
  });
});

it("writes a page list on one line only when it fits", () => {
  const list = (pages: Array<string>) =>
    encodeLocale({
      version: 1,
      messages: { a: { source: "A", translation: "", reviewed: "", pages } },
    });
  expect(list(["/a", "/b"])).toContain('      "pages": ["/a", "/b"]\n');
  const bracketed = list(["/docs/[draft]", "/a]"]);
  expect(bracketed).toContain('      "pages": ["/docs/[draft]", "/a]"]\n');
  const long = Array.from({ length: 12 }, (_, index) => `/a-longer-path/${index}`);
  expect(list(long)).toContain('      "pages": [\n        "/a-longer-path/0",\n');
  expect(decodeLocale(list(long)).messages["a"]?.pages).toEqual(long);
});
