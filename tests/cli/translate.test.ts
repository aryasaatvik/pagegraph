import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  decodeLocale,
  encodeLocale,
  updateLocale,
  emptyLocale,
  type LocaleMessage,
} from "../../src/languages/locale-file";
import { messageId, messageSource, type MessageNode } from "../../src/languages/message";

const repository = resolve(import.meta.dirname, "../..");
const bin = join(repository, "src/cli/bin.ts");
const fake = join(repository, "tests/fixtures/openrouter/fake.ts");
let root: string;

const pricing = [
  "Pricing",
  "What plans cost.",
  "Buy",
  [{ tag: "strong", children: ["Save"] }, " today"],
  ["Starter costs ", { fact: "starter" }, "."],
] satisfies ReadonlyArray<string | ReadonlyArray<MessageNode>>;
const about = ["About us", "Buy"];

type Copy = Record<string, ReadonlyArray<string | ReadonlyArray<MessageNode>>>;
/** Record copy as a build does. */
const build = (copy: Copy): void => {
  const pages = Object.entries(copy).map(([path, texts]) => ({
    path,
    problems: [],
    messages: texts.map((text) => {
      const tree = typeof text === "string" ? [text] : text;
      return { id: messageId(tree), source: messageSource(tree) };
    }),
  }));
  let before = emptyLocale;
  try {
    before = decodeLocale(readFileSync(file(), "utf8"));
  } catch {
    // The first build.
  }
  mkdirSync(join(root, "pagegraph/locales"), { recursive: true });
  writeFileSync(file(), encodeLocale(updateLocale(before, pages)));
};
const file = () => join(root, "pagegraph/locales/es.json");
const messages = (): Record<string, LocaleMessage> =>
  Object.fromEntries(
    Object.values(decodeLocale(readFileSync(file(), "utf8")).messages).map((message) => [
      message.source,
      message,
    ]),
  );
const change = (source: string, fields: Partial<LocaleMessage>): void => {
  const locale = decodeLocale(readFileSync(file(), "utf8"));
  const entries = Object.entries(locale.messages).map(([id, message]) => [
    id,
    message.source === source ? { ...message, ...fields } : message,
  ]);
  writeFileSync(file(), encodeLocale({ ...locale, messages: Object.fromEntries(entries) }));
};

const configure = (status: "draft" | "live", translate = ""): void =>
  writeFileSync(
    join(root, "vite.config.ts"),
    `import { pagegraph } from ${JSON.stringify(join(repository, "src/tanstack-start/plugin.ts"))};
export default { plugins: [pagegraph({
  origin: "https://example.com",
  facts: "src/facts.ts",
  languages: { default: "en", es: { status: ${JSON.stringify(status)}, pages: ["/pricing", "/about"], ${translate} } },
})] };
`,
  );

const script = (value: object): void =>
  writeFileSync(join(root, "fake/script.json"), JSON.stringify(value));
const forgetCalls = (): void => rmSync(join(root, "fake/calls.jsonl"), { force: true });
interface Call {
  readonly authorization: string;
  readonly system: string;
  readonly user: {
    readonly page: { readonly path: string; readonly title: string };
    readonly facts?: Record<string, string>;
    readonly copy: ReadonlyArray<{
      readonly id?: string;
      readonly source: string;
      readonly translation?: string;
      readonly previous?: object;
      readonly rejected?: { readonly problem: string };
    }>;
  };
  readonly settings: Record<string, unknown>;
}
const calls = (): ReadonlyArray<Call> => {
  try {
    return readFileSync(join(root, "fake/calls.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Call);
  } catch {
    return [];
  }
};
const asked = (): ReadonlyArray<string> =>
  calls().flatMap(({ user }) =>
    user.copy.flatMap(({ id, source }) => (id === undefined ? [] : [source])),
  );

const run = (args: ReadonlyArray<string>, key: string | null = "test-key") => {
  const { OPENROUTER_API_KEY: _router, TYPESAFE_API_KEY: _typesafe, ...env } = process.env;
  const result = spawnSync("bun", ["--preload", fake, bin, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...env,
      OPENROUTER_FAKE: join(root, "fake"),
      ...(key === null ? {} : { OPENROUTER_API_KEY: key }),
    },
  });
  return {
    ...result,
    json: () => JSON.parse(result.stdout) as Record<string, unknown>,
  };
};

beforeEach(() => {
  // Inside the repository, so the routes resolve the router.
  root = mkdtempSync(join(repository, "tests/fixtures/.tmp-translate-"));
  mkdirSync(join(root, "src/routes"), { recursive: true });
  mkdirSync(join(root, "fake"));
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  writeFileSync(
    join(root, "src/routes/__root.ts"),
    'import { createRootRoute } from "@tanstack/react-router";\nexport const Route = createRootRoute();\n',
  );
  const route = (path: string, title: string, description: string) =>
    `import { createFileRoute } from "@tanstack/react-router";
export const Route = createFileRoute(${JSON.stringify(path)})({ staticData: { seo: { kind: "page", head: ${JSON.stringify({ title, description })} } } });
`;
  writeFileSync(
    join(root, "src/routes/pricing.ts"),
    route("/pricing", "Pricing", "What plans cost."),
  );
  writeFileSync(join(root, "src/routes/about.ts"), route("/about", "About us", "Who we are."));
  writeFileSync(
    join(root, "src/facts.ts"),
    'export const facts = { starter: { kind: "money", value: 9, text: "$9.00" } };\n',
  );
  configure("draft");
  script({});
  build({ "/pricing": pricing, "/about": about });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("pagegraph translate", { timeout: 60_000 }, () => {
  it("fills every page with unreviewed translations, with the page as context", () => {
    configure(
      "draft",
      'translate: { style: "Use tú.", glossary: { Starter: "Starter", plan: "plan" } }',
    );
    const result = run(["translate", "--json"]);
    expect(result.stderr).not.toContain("✗");
    expect(result.status).toBe(0);
    expect(result.json()).toMatchObject({
      dryRun: false,
      stopped: null,
      usage: { calls: 2, inputTokens: 2000, outputTokens: 400, cost: 0.008, unreported: 0 },
      languages: [
        { language: "es", translated: 6, reused: 0, rejected: [], untranslated: 0, unreviewed: 6 },
      ],
    });
    expect(messages()["<0>Save</0> today"]).toMatchObject({
      translation: "[<0>Save</0> today]",
      reviewed: "",
    });
    const call = calls().find(({ user }) => user.page.path === "/pricing");
    expect(call?.user).toMatchObject({
      page: { title: "Pricing", description: "What plans cost." },
      facts: { starter: "$9.00" },
    });
    expect(call?.system).toMatch(/into Spanish \(es\)[\s\S]*one, many, other[\s\S]*Use tú\./);
    expect(call?.system).toContain("- Starter → Starter");
    expect(call?.settings).toMatchObject({
      model: "anthropic/claude-sonnet-5.6",
      reasoning: { effort: "low" },
      provider: { max_price: { prompt: "2", completion: "10" } },
      response_format: { json_schema: { strict: true } },
    });
    expect(call?.authorization).toBe("Bearer test-key");
    expect(result.stdout + result.stderr).not.toContain("test-key");
    // Shared copy is paid for once.
    expect(asked().filter((source) => source === "Buy")).toHaveLength(1);

    forgetCalls();
    expect(run(["translate"]).stdout).toContain("0 translated");
    expect(calls()).toEqual([]);
  });

  it("estimates without a key, and sends and writes nothing", () => {
    const before = readFileSync(file(), "utf8");
    const result = run(["translate", "--dry-run", "--json", "--page", "/about"], null);
    expect(result.status).toBe(0);
    expect(result.json()).toMatchObject({
      dryRun: true,
      languages: [{ messages: 2, words: 3, calls: 1, revisions: 0 }],
    });
    expect(result.json()["estimatedCost"]).toBeGreaterThan(0);
    expect(calls()).toEqual([]);
    expect(readFileSync(file(), "utf8")).toBe(before);
    script({ offline: true });
    expect(run(["translate", "--dry-run"], null).stdout).toContain("cost: unknown");
    expect(run(["translate"], null).stderr).toContain("Set OPENROUTER_API_KEY");
  });

  it("selects a page, a language and a model", () => {
    expect(run(["translate", "--page", "/about", "--model", "example/plain"]).status).toBe(0);
    expect(calls()).toHaveLength(1);
    expect(calls()[0]?.settings).toMatchObject({ model: "example/plain" });
    expect(calls()[0]?.settings).not.toHaveProperty("reasoning");
    expect(messages()["Pricing"]?.translation).toBe("");
    expect(run(["translate", "--language", "fr"]).stderr).toContain('"fr" is not a translated');
    expect(run(["translate", "--page", "/es/about"]).stderr).toContain("matches no translated");
    expect(run(["translate", "--model", "example/none"]).stderr).toContain("has no model");
  });

  it("continues after the process is killed, without asking twice", () => {
    script({ faults: { "2": "kill" } });
    expect(run(["translate", "--max-cost", "1"]).signal).toBe("SIGKILL");
    const saved = Object.values(messages()).filter(({ translation }) => translation !== "");
    expect(saved.map(({ source }) => source).sort()).toEqual(["About us", "Buy"]);
    forgetCalls();
    script({});
    expect(run(["translate"]).status).toBe(0);
    expect(asked()).toEqual([
      "Pricing",
      "What plans cost.",
      "<0>Save</0> today",
      "Starter costs {fact:starter}.",
    ]);
  });

  it("sends a rejected translation back with the reason, then leaves it for a person", () => {
    script({
      answers: {
        "<0>Save</0> today": ["Ahorra hoy", "<0>Ahorra</0> hoy"],
        "Starter costs {fact:starter}.": ["Starter cuesta 9 $."],
        Buy: ["  "],
      },
    });
    const result = run(["translate", "--page", "/pricing", "--json"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("2 message(s) could not be translated");
    expect(result.json()).toMatchObject({
      usage: { calls: 3 },
      languages: [
        {
          translated: 3,
          rejected: [
            { source: "Buy", problem: "the reply left it out" },
            { page: "/pricing", problem: "expected placeholders {fact:starter}, found none" },
          ],
        },
      ],
    });
    expect(messages()["<0>Save</0> today"]?.translation).toBe("<0>Ahorra</0> hoy");
    expect(messages()["Starter costs {fact:starter}."]?.translation).toBe("");
    const retry = calls()[1]?.user.copy.filter(({ id }) => id !== undefined);
    expect(retry?.map(({ source }) => source)).toEqual([
      "Buy",
      "<0>Save</0> today",
      "Starter costs {fact:starter}.",
    ]);
    expect(retry?.[1]?.rejected).toEqual({
      translation: "Ahorra hoy",
      problem: "expected placeholders <0>, found none",
    });
  });

  it("keeps the spaces that separate a message from its neighbours", () => {
    build({ "/pricing": ["Read ", " or ask"], "/about": about });
    script({ answers: { "Read ": ["Lee"], " or ask": ["  o pregunta "] } });
    expect(run(["translate", "--page", "/pricing"]).status).toBe(0);
    expect(messages()["Read "]?.translation).toBe("Lee ");
    expect(messages()[" or ask"]?.translation).toBe(" o pregunta");
  });

  it("wants every plural branch the language has", () => {
    const source = "{n, plural, one {# icon} other {# icons}}";
    const partial = "{n, plural, one {# icono} other {# iconos}}";
    const full = "{n, plural, one {# icono} many {# de iconos} other {# iconos}}";
    build({
      "/pricing": [[{ plural: "n", branches: { one: "# icon", other: "# icons" } }]],
      "/about": about,
    });
    script({ answers: { [source]: [partial, full] } });
    expect(run(["translate", "--page", "/pricing"]).status).toBe(0);
    expect(messages()[source]?.translation).toBe(full);
    expect(calls()[1]?.user.copy[0]?.rejected?.problem).toBe("{n, plural} has no branch for many");
  });

  it("asks again after an unreadable reply and counts what it may have cost", () => {
    script({ faults: { "1": "cut" } });
    const result = run(["translate", "--page", "/about", "--json"]);
    expect(result.status).toBe(0);
    expect(result.json()).toMatchObject({ usage: { calls: 2, unreported: 1 } });
    expect((result.json()["usage"] as { cost: number }).cost).toBeGreaterThan(0.04);
  });

  it("stops before the call that could pass the spend limit", () => {
    // The first call's bound fits. What it reports leaves too little for the second.
    script({ cost: 0.05 });
    const result = run(["translate", "--max-cost", "0.06", "--json"]);
    expect(result.status).toBe(1);
    expect(calls()).toHaveLength(1);
    expect(result.json()).toMatchObject({
      usage: { calls: 1, cost: 0.05 },
      stopped: "The next call could pass the $0.06 limit.",
      languages: [{ translated: 2, untranslated: 4 }],
    });
    forgetCalls();
    expect(run(["translate", "--max-cost", "0.001"]).status).toBe(1);
    expect(calls()).toEqual([]);
    expect(run(["translate", "--max-cost", "1", "--model", "example/router"]).stderr).toContain(
      "--max-cost needs the price",
    );
    expect(run(["translate", "--max-cost", "0"]).stderr).toContain("must be a positive number");
  });

  it("holds the limit when the provider reports no cost", () => {
    script({ cost: null });
    const result = run(["translate", "--max-cost", "0.06", "--json"]);
    expect(calls()).toHaveLength(1);
    expect(result.json()).toMatchObject({ usage: { calls: 1, unreported: 1 } });
  });

  it("holds one limit across languages", () => {
    const config = join(root, "vite.config.ts");
    const fr = 'default: "en", fr: { status: "draft", pages: ["/about"] },';
    writeFileSync(config, readFileSync(config, "utf8").replace('default: "en",', fr));
    writeFileSync(join(root, "pagegraph/locales/fr.json"), readFileSync(file(), "utf8"));
    script({ cost: 0.05 });
    const result = run(["translate", "--page", "/about", "--max-cost", "0.06", "--json"]);
    expect(calls()).toHaveLength(1);
    expect(result.json()).toMatchObject({
      stopped: "The next call could pass the $0.06 limit.",
      languages: [
        { language: "fr", translated: 2 },
        { language: "es", translated: 0 },
      ],
    });
  });

  it("counts what the account's own provider key is charged", () => {
    script({ cost: 0, upstreamCost: 0.05 });
    const result = run(["translate", "--max-cost", "0.06", "--json"]);
    expect(calls()).toHaveLength(1);
    expect(result.json()).toMatchObject({ usage: { cost: 0.05, unreported: 0 } });
  });

  it.each([401, 402] as const)("stops at once when the provider answers %s", (status) => {
    script({ faults: { "1": status } });
    const result = run(["translate", "--max-cost", "1", "--json"]);
    expect(result.status).toBe(1);
    expect(calls()).toHaveLength(1);
    expect(result.json()).toMatchObject({ usage: { calls: 0, cost: 0 } });
    expect(result.stderr).toContain("Stopped early");
    expect(result.stdout + result.stderr).not.toContain("test-key");
  });

  it("retries a provider that is briefly down", () => {
    script({ faults: { "1": 500 } });
    expect(run(["translate", "--page", "/about"]).status).toBe(0);
    expect(calls()).toHaveLength(2);
  });

  it("revises changed English from its earlier translation, and copies one that still fits", () => {
    run(["translate"]);
    for (const { source, translation } of Object.values(messages()))
      change(source, { reviewed: translation });
    forgetCalls();
    const link = [{ tag: "a", href: "/buy", children: ["Save"] }, " today"];
    build({ "/pricing": [...pricing.slice(0, 1), "What our plans cost.", link], "/about": about });
    const dry = run(["translate", "--dry-run", "--json"], null).json();
    expect(dry).toMatchObject({ languages: [{ messages: 1, revisions: 1, reused: 1 }] });
    expect(run(["translate"]).status).toBe(0);
    expect(asked()).toEqual(["What our plans cost."]);
    expect(calls()[0]?.user.copy.find(({ id }) => id !== undefined)?.previous).toEqual({
      source: "What plans cost.",
      translation: "[What plans cost.]",
    });
    // Neither inherits the approval.
    expect(messages()["What our plans cost."]?.reviewed).toBe("");
    const same = Object.values(decodeLocale(readFileSync(file(), "utf8")).messages).filter(
      ({ source, pages }) => source === "<0>Save</0> today" && pages.length > 0,
    );
    expect(same).toMatchObject([{ translation: "[<0>Save</0> today]", reviewed: "" }]);
  });

  it("replaces unreviewed translations only when asked, never reviewed ones, and once", () => {
    change("Pricing", { translation: "Precios", reviewed: "Precios" });
    change("Buy", { translation: "Compra" });
    run(["translate"]);
    expect(messages()["Buy"]?.translation).toBe("Compra");
    forgetCalls();
    script({ faults: { "2": "kill" } });
    expect(run(["translate", "--replace-unreviewed", "--max-cost", "1"]).signal).toBe("SIGKILL");
    expect(messages()["Buy"]?.translation).toBe("[Buy]");
    expect(messages()["Pricing"]?.translation).toBe("Precios");
    forgetCalls();
    script({});
    expect(run(["translate", "--replace-unreviewed"]).status).toBe(0);
    expect(asked()).not.toContain("Buy");
    expect(asked()).toHaveLength(3);
    forgetCalls();
    // A new run starts over.
    run(["translate", "--replace-unreviewed"]);
    expect(asked()).toHaveLength(5);
  });
});

describe("an unfinished --replace-unreviewed", { timeout: 60_000 }, () => {
  it("asks only for what was rejected or not reached", () => {
    run(["translate"]);
    forgetCalls();
    script({ answers: { "About us": ["{oops}"] } });
    expect(run(["translate", "--replace-unreviewed"]).status).toBe(1);
    // A finished run on another page leaves the rest of the progress alone.
    forgetCalls();
    script({});
    change("Pricing", { translation: "Tarifas" });
    expect(run(["translate", "--replace-unreviewed", "--page", "/pricing"]).status).toBe(0);
    expect(asked()).toEqual(["Pricing"]);
    forgetCalls();
    expect(run(["translate", "--replace-unreviewed", "--page", "/about"]).status).toBe(0);
    expect(asked()).toContain("About us");
  });
});

describe("pagegraph translate review", { timeout: 60_000 }, () => {
  it("approves exactly what it listed", () => {
    run(["translate"]);
    const listing = run(["translate", "review", "--page", "/about"], null);
    expect(listing.stdout).toContain("es /about\n  About us\n  [About us]");
    const code = /--approve (\w+)/.exec(listing.stdout)?.[1] ?? "";
    change("About us", { translation: "Quiénes somos" });
    const late = run(["translate", "review", "--page", "/about", "--approve", code], null);
    expect(late.status).toBe(1);
    expect(late.stderr).toContain("List them again");

    const again = run(["translate", "review", "--page", "/about", "--json"], null).json();
    const approve = ["translate", "review", "--page", "/about", "--approve", String(again["code"])];
    expect(run(approve, null).stdout).toContain("Approved 2 translation(s)");
    expect(messages()["About us"]?.reviewed).toBe("Quiénes somos");
    expect(messages()["Pricing"]?.reviewed).toBe("");

    change("About us", { translation: "Sobre nosotros" });
    expect(run(["translate", "review", "--page", "/about"], null).stdout).toContain(
      "  Sobre nosotros\n  approved: Quiénes somos",
    );
  });
});

describe("pagegraph translate review --meaning", { timeout: 60_000 }, () => {
  const decisions = (): number => {
    try {
      return readFileSync(join(root, "fake/decisions.jsonl"), "utf8").trim().split("\n").length;
    } catch {
      return 0;
    }
  };

  it("marks likely differences once, then replays them without a key", () => {
    script({ changedMeaning: ["[Pricing]"] });
    run(["translate"]);
    const review = ["translate", "review", "--page", "/pricing", "--meaning"];
    expect(run(review, null).stderr).toContain("set OPENROUTER_API_KEY");
    const first = run(review);
    expect(first.stdout).toContain("  Pricing\n  [Pricing]\n  may differ in amount: 0.93");
    expect(first.stdout).toContain("1 may not mean what the English says.");
    expect(decisions()).toBe(5);
    const replayed = run([...review, "--json"], null).json()["translations"];
    expect(replayed).toHaveLength(5);
    expect(replayed).toContainEqual(
      expect.objectContaining({ source: "Pricing", meaning: { amount: 0.93 } }),
    );
    expect(replayed).toContainEqual(expect.objectContaining({ source: "Buy", meaning: {} }));

    // Only a new translation is asked about, and the answer it replaced can go.
    change("Pricing", { translation: "Precios" });
    expect(run(review).stdout).not.toContain("may differ");
    expect(decisions()).toBe(6);
    expect(run(["translate", "prune"], null).stdout).toContain("Removed 1 unused meaning answer");
    expect(run(review, null).status).toBe(0);
  });

  it("reports what it spent, and stops before passing the limit", () => {
    run(["translate"]);
    const review = ["translate", "review", "--page", "/pricing", "--meaning"];
    expect(run([...review, "--max-cost", "1"], null).stderr).toContain("OPENROUTER_API_KEY");
    // Each answer costs 1,100 tokens at $0.021 a million; each question may cost a little more.
    const stopped = run([...review, "--max-cost", "0.00012"]);
    expect(stopped.status).toBe(1);
    expect(stopped.stderr).toContain("could pass the $0.00012 limit");
    const answered = decisions();
    expect(answered).toBeGreaterThan(0);
    expect(answered).toBeLessThan(5);
    const finished = run(review);
    expect(finished.stdout).toContain(`${5 - answered} call(s) · `);
    expect(finished.stdout).toContain("Commit .pagegraph/decisions/meaning");
    expect(decisions()).toBe(5);
    const replayed = run([...review, "--json", "--max-cost", "0.01"], null).json();
    expect(replayed["usage"]).toMatchObject({ calls: 0, cost: 0 });
    expect(run(["translate", "review", "--max-cost", "1"]).stderr).toContain("Add --meaning");
  });
});

describe("pagegraph translate prune", { timeout: 60_000 }, () => {
  it("removes unused messages, but not the wording changed English needs", () => {
    run(["translate"]);
    build({ "/pricing": ["Pricing", "What our plans cost."], "/about": about });
    const dry = run(["translate", "prune", "--dry-run", "--json"], null);
    expect(dry.json()).toMatchObject({ languages: [{ removed: [{}, {}], kept: 1 }] });
    expect(Object.keys(messages())).toContain("<0>Save</0> today");
    expect(run(["translate", "prune"], null).stdout).toContain("Removed 2 unused");
    expect(Object.keys(messages()).sort()).toEqual([
      "About us",
      "Buy",
      "Pricing",
      "What our plans cost.",
      "What plans cost.",
    ]);
    run(["translate"]);
    expect(run(["translate", "prune"], null).stdout).toContain("Removed 1 unused");
  });

  it("refuses while the file does not know every page", () => {
    build({ "/pricing": pricing });
    const result = run(["translate", "prune"], null);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("has no copy for /about");
  });
});

describe("pagegraph check", { timeout: 60_000 }, () => {
  it("reports the build's gaps from the file: errors when live, advice for a draft", () => {
    writeFileSync(
      join(root, "pagegraph.config.mjs"),
      `import { tanstackStartGraph } from ${JSON.stringify(join(repository, "src/tanstack-start/load.ts"))};
export default { loadGraph: tanstackStartGraph({ root: import.meta.dirname }), ogImage: { severity: "off" } };
`,
    );
    run(["translate"]);
    change("Pricing", { reviewed: "[Pricing]" });
    change("Buy", { translation: "{oops}" });
    build({ "/pricing": ["Pricing", "What our plans cost.", "Buy"], "/about": about });
    const gaps = () =>
      (
        run(["check", "--json"], null).json()["violations"] as ReadonlyArray<{
          readonly rule: string;
          readonly severity: string;
          readonly path?: string;
          readonly message: string;
        }>
      )
        .filter(({ rule }) => rule.startsWith("translation-"))
        .map(({ rule, severity, path }) => [rule, severity, path]);
    const found = (severity: string, unreviewed: string | undefined) => [
      ["translation-invalid", severity, "/es/pricing"],
      ["translation-stale", severity, "/es/pricing"],
      ["translation-unreviewed", severity, unreviewed],
    ];
    expect(gaps().sort()).toEqual(found("editorial", undefined));
    configure("live");
    expect(gaps().sort()).toEqual(found("structural", "/es/about"));
    expect(run(["check"], null).status).toBe(1);
  });
});
