import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatMessage } from "../../src/languages/format";
import { messageId, templateTree, translationProblem } from "../../src/languages/message";
import { readingRuntime, translationRuntime } from "../../src/languages/runtime";
import { defineFacts, fact, type FactDefinition } from "../../src/markdown/facts";
import { Fact, T } from "../../src/react/document";
import { Plural, UnrenderedCopy, Var, type LanguageRuntime } from "../../src/react/language";

defineFacts({ price: fact.money(9) });

const read = (children: ReactNode) => {
  const { runtime, messages, problems } = readingRuntime("en");
  runtime.children(children, "src/page.tsx:4");
  return { messages: messages(), problems: problems() };
};
const only = (children: ReactNode) => {
  const { messages, problems } = read(children);
  expect(problems).toEqual([]);
  expect(messages).toHaveLength(1);
  return messages[0]!;
};

/** Render `children` in Spanish from translations of its own English. */
const spanish = (children: ReactNode, translation?: string) => {
  const messages = translation === undefined ? {} : { [only(children).id]: translation };
  const runtime = translationRuntime({
    language: "es",
    draft: true,
    messages,
    keyLength: 64,
    path: (path) => (path === "/terms" ? "/es/terms" : path),
  });
  return renderToStaticMarkup(runtime.children(children, undefined));
};

const rich = (
  <>
    Read{" "}
    <a href="/terms" className="link">
      our <em>terms</em>
    </a>
    , <Var name="name">Ada</Var>.<br />
    From <Fact id="price" />.
  </>
);

describe("what a translator reads", () => {
  it("numbers elements in document order and names values", () => {
    expect(only(rich).source).toBe("Read <0>our <1>terms</1></0>, {name}.<2/>From {fact:price}.");
  });

  it("escapes text that looks like a placeholder", () => {
    expect(only("Use {name} or <1> and \\").source).toBe("Use \\{name\\} or \\<1> and \\\\");
  });

  it("captures every plural branch", () => {
    expect(only(<Plural name="n" value={1} one="# icon" other="# icons" />).source).toBe(
      "{n, plural, one {# icon} other {# icons}}",
    );
  });
});

describe("identity", () => {
  it("is the authored English, however it was split or passed around", () => {
    const body = "Download every size.";
    expect(only(body).id).toBe(only(["Download ", "every size", "."]).id);
    expect(only(body).id).toBe(only(<T>{body}</T>).id);
    expect(messageId([body])).toBe(only(body).id);
    expect(messageId(templateTree("Welcome, {name}!"))).toBe(
      only(["Welcome, ", <Var key="name" name="name" />, "!"]).id,
    );
  });

  it("ignores runtime values and changes with links, tags and names", () => {
    const link = (href: string) => only(<a href={href}>Terms</a>).id;
    const value = (name: string, shown: string) => only(<Var name={name}>{shown}</Var>).id;
    expect(value("name", "Ada")).toBe(value("name", "Grace"));
    expect(value("name", "Ada")).not.toBe(value("user", "Ada"));
    expect(link("/terms")).not.toBe(link("/privacy"));
    expect(only(<em>Now</em>).id).not.toBe(only(<strong>Now</strong>).id);
  });

  it("stays the same between releases, or committed translations stop matching", () => {
    expect(only(rich).id).toMatchInlineSnapshot(
      `"6f88740f23d4dded7787159e848c048dac132a74e3cbf48c85c7f51de0e767c0"`,
    );
  });
});

describe("rendering a translation", () => {
  it("moves the page's own elements and keeps their props", () => {
    expect(
      spanish(rich, "{name}, desde {fact:price}:<2/><0>lee nuestros <1>términos</1></0>."),
    ).toBe(
      'Ada, desde $9.00:<br/><a href="/es/terms" class="link">lee nuestros <em>términos</em></a>.',
    );
  });

  it("chooses the plural branch of the page's language", () => {
    const left = (value: number) => <Plural name="n" value={value} one="# icon" other="# icons" />;
    const translation = "{n, plural, one {# icono} many {# de iconos} other {# iconos}}";
    expect(spanish(left(1), translation)).toBe("1 icono");
    expect(spanish(left(2), translation)).toBe("2 iconos");
    expect(spanish(left(1_000_000), translation)).toBe("1.000.000 de iconos");
  });

  it("keeps links in the language when a message has no translation", () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(spanish(rich)).toBe(
      'Read <a href="/es/terms" class="link">our <em>terms</em></a>, Ada.<br/>From $9.00.',
    );
    expect(spanish(<a href="//cdn.example/terms">Terms</a>)).toContain('"//cdn.example/terms"');
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("shows English without a translation, and never renders translated HTML", () => {
    expect(spanish("Batch export")).toBe("Batch export");
    expect(spanish("Batch export", "<script>alert(1)</script>")).toBe(
      "&lt;script&gt;alert(1)&lt;/script&gt;",
    );
  });
});

describe("copy that cannot be a message", () => {
  it("names the component and the number that would change the message", () => {
    expect(read(<Trademark />).problems).toEqual([
      "src/page.tsx:4: T only accepts text, em, strong, a, code, br, Fact, Var and Plural; found a component",
    ]);
    expect(read([12, " icons"]).problems).toEqual([
      "src/page.tsx:4: a number in <T> changes the message; wrap it in <Var> or <Plural>",
    ]);
    expect(spanish(<Trademark />)).toBe("™");
  });

  it("rejects two values with one name, which a translation could not tell apart", () => {
    const pair = [
      <Var key="a" name="n" children="1" />,
      " of ",
      <Var key="b" name="n" children="2" />,
    ];
    expect(read(pair).problems).toEqual([
      'src/page.tsx:4: "n" names two values in one message; give each its own name',
    ]);
    expect(spanish(pair)).toBe("1 of 2");
  });
});

function Trademark() {
  return "™";
}

describe("a translation's placeholders", () => {
  it.each([
    ["Read <0>our <1>terms</1></0>.", "<0>Nuestros <1>términos</1></0>.", undefined],
    ["{a} and {b}", "{b} y {a}", undefined],
    ["Read <0>our <1>terms</1></0>.", "<0>Lee</0> <1>términos</1>.", "in <0>"],
    ["Hi, {name}", "Hola", "{name}"],
    ["Hi, {name}", "Hola, {nombre}", "{nombre}"],
    ["<0>Terms</0>", "<0>Términos", "Missing </0>"],
    ["{n, plural, other {#}}", "{n, plural, one {#}}", '"other"'],
  ])("%s → %s", (source, translation, problem) => {
    const found = translationProblem(source, translation);
    if (problem === undefined) expect(found).toBeUndefined();
    else expect(found).toContain(problem);
  });
});

describe("strings", () => {
  it("fills in values, formats numbers and chooses plurals", () => {
    expect(formatMessage("Welcome, {name}!", "en", { name: "$& {x}" })).toBe("Welcome, $& {x}!");
    expect(formatMessage("{n} icons", "es", { n: 12345.5 })).toBe("12.345,5 icons");
    expect(
      formatMessage("{n, plural, one {# icon} other {# icons}} \\{left\\}", "en", { n: 1 }),
    ).toBe("1 icon {left}");
    expect(() => formatMessage("Welcome, {name}!", "en")).toThrow("No value for {name}");
  });
});

describe("facts in another language", () => {
  // A fact keeps its format only in an app with languages.
  beforeEach(() => void vi.stubEnv("PAGEGRAPH_LANGUAGE", "en"));
  afterEach(() => void vi.unstubAllEnvs());

  const translations = (messages: Record<string, string>) =>
    translationRuntime({
      language: "es",
      draft: false,
      messages: Object.fromEntries(
        Object.entries(messages).map(([source, text]) => [messageId(templateTree(source)), text]),
      ),
      keyLength: 64,
      path: (path) => path,
    });
  const reads = (definition: FactDefinition) => {
    const { runtime, messages } = readingRuntime("en");
    expect(runtime.fact(definition)).toBe(definition.text);
    return messages().map(({ source }) => source);
  };

  it("formats what PageGraph wrote", () => {
    const monthly = fact.money(9, { per: "month" });
    expect(reads(monthly)).toEqual(["{amount} per month"]);
    expect(translations({ "{amount} per month": "{amount} al mes" }).fact(monthly)).toMatch(
      /^9,00\s.*al mes$/,
    );
    expect(translations({}).fact(monthly)).toBe("$9.00 per month");
    expect(reads(fact.number(1200))).toEqual([]);
    expect(translations({}).fact(fact.number(12_000))).toBe("12.000");
  });

  it.each([
    ["a number", { ...fact.number(1200), text: "over a thousand" }],
    ["a list", { ...fact.list(["PNG", "SVG"]), text: "over a thousand" }],
    ["text", fact.text("over a thousand")],
  ])("translates the author's own wording of %s", (_, definition) => {
    expect(reads(definition)).toEqual(["over a thousand"]);
    expect(translations({ "over a thousand": "más de mil" }).fact(definition)).toBe("más de mil");
    expect(translations({}).fact(definition)).toBe("over a thousand");
  });

  it("translates a list's items", () => {
    const list = fact.list(["sent", "received"]);
    expect(reads(list)).toEqual(["sent", "received"]);
    expect(translations({ sent: "enviados", received: "recibidos" }).fact(list)).toBe(
      "enviados y recibidos",
    );
  });
});

describe("UnrenderedCopy", () => {
  beforeEach(() => void vi.stubEnv("PAGEGRAPH_LANGUAGE", "en"));
  afterEach(() => void vi.unstubAllEnvs());

  const render = async (runtime?: LanguageRuntime) => {
    const root = createRootRoute({
      component: () => <UnrenderedCopy messages={["Copied", "Hi {name}"]} />,
    });
    const router = createRouter({
      routeTree: root,
      history: createMemoryHistory({ initialEntries: ["/"] }),
      context: { pagegraph: runtime } as never,
    });
    await router.load();
    return renderToStaticMarkup(<RouterProvider router={router} />);
  };

  it("is read by the build and never rendered", async () => {
    const reading = readingRuntime("en");
    expect(await render(reading.runtime)).not.toContain("Copied");
    expect(reading.messages()).toEqual([
      { id: messageId(["Copied"]), source: "Copied" },
      { id: messageId(templateTree("Hi {name}")), source: "Hi {name}" },
    ]);
    expect(await render()).not.toContain("Copied");
  });
});
