/** Drive the built languages example in Chrome: hydration, navigation and changing language. */

import path from "node:path";

import puppeteer, { type Page } from "puppeteer-core";

const expectText = async (page: Page, selector: string, expected: string): Promise<void> => {
  await page
    .waitForFunction(
      (query, text) => document.querySelector(query)?.textContent?.includes(text),
      { timeout: 10_000 },
      selector,
      expected,
    )
    .catch(async () => {
      const actual = await page.$eval("body", (body) => body.textContent).catch(() => "nothing");
      throw new Error(`Expected ${selector} at ${page.url()} to show "${expected}"; got ${actual}`);
    });
};

const expectPage = async (page: Page, pathname: string, language: string, title: string) => {
  await page.waitForFunction(
    (path, lang, text) =>
      location.pathname === path &&
      document.documentElement.lang === lang &&
      document.title === text,
    { timeout: 10_000 },
    pathname,
    language,
    title,
  );
};

/** The router hydrated once a click changes state instead of loading a document. */
const hydrated = (page: Page): Promise<unknown> =>
  page.waitForFunction(() =>
    Object.keys(document.querySelector("nav") ?? {}).some((key) => key.startsWith("__reactFiber")),
  );

const serve = async (
  directory: string,
  mode: "preview" | "dev",
): Promise<{ origin: string; stop: () => Promise<void> }> => {
  const child = Bun.spawn(
    [
      "node",
      path.join(directory, "node_modules/vite/bin/vite.js"),
      mode,
      "--port",
      "0",
      "--host",
      "127.0.0.1",
    ],
    {
      cwd: directory,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, NO_COLOR: "1" },
    },
  );
  const stop = async () => {
    child.kill();
    await child.exited;
  };
  let output = "";
  const started = Promise.withResolvers<string>();
  // Keep reading after startup: a closed pipe would end the server.
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      output += decoder.decode(chunk, { stream: true });
      const origin = /(http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
      if (origin !== undefined) started.resolve(origin);
    }
  };
  void Promise.all([read(child.stdout), read(child.stderr)]).then(() =>
    started.reject(new Error(`vite ${mode} stopped\n${output}`)),
  );
  return { origin: await started.promise, stop };
};

type Status = "live" | "draft";

/** Two languages rendering at once must not share a dictionary. */
const checkConcurrentRequests = async (origin: string, status: Status): Promise<void> => {
  const pages = await Promise.all(
    Array.from({ length: 60 }, async (_, index) => {
      const spanish = index % 2 === 1;
      const response = await fetch(`${origin}${spanish ? "/es" : ""}/pricing`);
      return { spanish, response, html: await response.text() };
    }),
  );
  for (const { spanish, response, html } of pages) {
    const body = html.replace(/<script[\s\S]*?<\/script>/g, "");
    const [present, absent] = spanish
      ? ["Exportación por lotes", "Batch export"]
      : ["Batch export", "Exportación por lotes"];
    if (!body.includes(present) || body.includes(absent))
      throw new Error(`A ${spanish ? "Spanish" : "English"} response mixed languages`);
    if (!spanish && html.includes("Exportación"))
      throw new Error("An English response carries Spanish translations");
    const isDraft = spanish && status === "draft";
    if ((response.headers.get("x-robots-tag") === "noindex") !== isDraft)
      throw new Error("Only a draft may answer noindex");
    if (html.includes('hrefLang="x-default"') !== (status === "live"))
      throw new Error(
        `A ${status} language must ${status === "live" ? "" : "not "}have alternates`,
      );
  }
};

export const checkBrowser = async (
  directory: string,
  mode: "preview" | "dev",
  status: Status,
): Promise<void> => {
  const server = await serve(directory, mode);
  const browser = await puppeteer.launch({
    channel: "chrome",
    args: [
      "--no-sandbox",
      // Back must also work when the browser has to load the page again.
      ...(mode === "preview" ? ["--disable-features=BackForwardCache"] : []),
    ],
  });
  try {
    const { origin } = server;
    const page = await browser.newPage();
    const problems: Array<string> = [];
    page.on("pageerror", (error) => problems.push(String(error)));
    page.on("console", (message) => {
      // The example's image is missing, and Vite's dev socket closes on Back.
      if (/Failed to load|WebSocket connection/.test(message.text())) return;
      if (["error", "warn"].includes(message.type()))
        problems.push(`${message.type()}: ${message.text()}`);
    });
    const requests: Array<string> = [];
    // Hold every script back, so HTML streams and paints long before it hydrates.
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      requests.push(request.url());
      setTimeout(
        () => void request.continue(),
        mode === "preview" && request.resourceType() === "script" ? 200 : 0,
      );
    });
    // A Spanish page must never show the English of a message it has.
    await page.evaluateOnNewDocument(() => {
      const watch = () => {
        if (
          location.pathname.startsWith("/es/") &&
          document.body?.innerText.includes("Batch export")
        )
          console.error("The Spanish page showed English");
      };
      new MutationObserver(watch).observe(document, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    });
    const mark = () => page.evaluate(() => void Object.assign(window, { sameDocument: true }));
    const isSameDocument = () => page.evaluate(() => "sameDocument" in window);
    const expectDocument = async (same: boolean, action: string) => {
      if ((await isSameDocument()) !== same)
        throw new Error(`${action} ${same ? "reloaded the document" : "kept the document"}`);
    };

    await page.goto(`${origin}/pricing`);
    await hydrated(page);
    await expectText(page, "#review", "“It paid for itself in a week,” says Ada.");
    await expectText(page, "#plural", "You have 12 icons left.");
    if (mode === "preview" && requests.some((url) => /\/(browser|es)-[^/]*\.js/.test(url)))
      throw new Error("The English page loaded translation code");

    await page.click('nav a[hreflang="es"]');
    await expectPage(page, "/es/pricing", "es", "Precios");
    await hydrated(page);
    const alternates = await page.$$eval("link[hreflang]", (links) =>
      links.map((link) => `${link.getAttribute("hreflang")} ${new URL(link.href).pathname}`),
    );
    const published = ["en /pricing", "es /es/pricing", "x-default /pricing"];
    if (alternates.join() !== (status === "live" ? published : []).join())
      throw new Error(`The ${status} page's head links to ${alternates.join() || "nothing"}`);
    await expectText(page, "#review", "Ada dice: «Se amortizó en una semana».");
    await expectText(page, "#rich", "Conócenos mejor o lee nuestra lista completa de funciones.");
    await expectText(
      page,
      "#fact",
      "Con 1200 créditos incluidos, Starter cuesta 9,00\u00a0US$ al mes.",
    );
    await expectText(page, "#money", "Los créditos adicionales cuestan 1234,50\u00a0US$.");
    await expectText(page, "#plural", "Te quedan 12 iconos.");
    await expectText(page, "li", "Exportación por lotes");

    // The other plan's copy was not in the first render.
    await mark();
    await page.click("[role=tab]:nth-child(2)");
    await expectText(page, "#plan", "Dos meses gratis si pagas un año.");

    await page.click('nav a[href="/es/features"]');
    await expectPage(page, "/es/features", "es", "3 formatos de exportación");
    await expectText(page, "h1", "Todas las funciones");
    await expectText(page, "nav", "Precios");
    await expectDocument(true, "Navigating in Spanish");
    const isNoindex = (await page.$('meta[name="robots"][content="noindex"]')) !== null;
    if (isNoindex !== (status === "draft"))
      throw new Error(`A ${status} page has the wrong robots after navigation`);

    await page.goBack();
    await expectPage(page, "/es/pricing", "es", "Precios");
    await expectText(page, "h1", "Precios sencillos");
    await expectDocument(true, "Going back in Spanish");

    await page.click('nav a[href="/about"]');
    await expectPage(page, "/about", "en", "About");
    await expectDocument(false, "Following a link to an English page");
    await page.goBack();
    await expectPage(page, "/es/pricing", "es", "Precios");
    await expectText(page, "h1", "Precios sencillos");

    await hydrated(page);
    await page.click('nav a[hreflang="en"]');
    await expectPage(page, "/pricing", "en", "Pricing");
    await expectText(page, "h1", "Simple pricing");
    await page.goBack();
    await expectPage(page, "/es/pricing", "es", "Precios");

    if (problems.length > 0)
      throw new Error(`The browser reported problems in ${mode}:\n${problems.join("\n")}`);
    await checkConcurrentRequests(origin, status);
    const sitemap = await fetch(`${origin}/sitemap.xml`).then((response) => response.text());
    const listsSpanish = sitemap.includes("<loc>https://example.com/es/pricing</loc>");
    if (
      !sitemap.includes("<loc>https://example.com/pricing</loc>") ||
      listsSpanish !== (status === "live") ||
      listsSpanish !== sitemap.includes("/es")
    )
      throw new Error(`The sitemap must list Spanish pages only once they are live:\n${sitemap}`);
  } finally {
    await browser.close();
    await server.stop();
  }
};
