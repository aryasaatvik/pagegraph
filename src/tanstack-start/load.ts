/**
 * Evaluate an app's graph outside a running dev server — for a build, the
 * CLI (`pagegraph.config.ts`), and build-time head loading — through the same
 * `pagegraph` environment the dev server uses.
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { decodeFacts, type Facts } from "../markdown/facts";

import {
  createRunnableDevEnvironment,
  loadConfigFromFile,
  mergeConfig,
  resolveConfig,
  type InlineConfig,
  type Plugin,
  type ResolvedConfig,
} from "vite";

import type { LoadedSeoGraph, SeoGraphLoader } from "../config/graph-loader";
import { withCleanStdout } from "./clean-stdout";
import { evaluateGraph, planGraph, type AppGraph } from "./graph";
import type { PagegraphPluginApi } from "./plugin";

const GRAPH_ENVIRONMENT = "pagegraph";

const DEV_JSX = "virtual:pagegraph/jsx-dev-runtime";

/**
 * Plugins resolve under `serve`, so one that compiles JSX itself (Fumadocs MDX) emits `jsxDEV`.
 * React's production files leave `jsxDEV` undefined, and a heading that holds code calls it as the
 * module loads.
 */
const devJsxInProduction: Plugin = {
  name: "pagegraph:dev-jsx-in-production",
  resolveId: (id) => (id === DEV_JSX ? `\0${DEV_JSX}` : null),
  load: (id) =>
    id === `\0${DEV_JSX}`
      ? `import { Fragment, jsx, jsxs } from "react/jsx-runtime";
export { Fragment };
export const jsxDEV = (type, props, key, isStatic) => (isStatic ? jsxs : jsx)(type, props, key);`
      : null,
};

export interface EvaluateAppGraphOptions {
  /** Directory used to find the Vite config and as its default root. */
  readonly root: string;
  /**
   * Vite command the config file is told. Graph evaluation defaults to `serve`. Plugins resolve
   * under `serve` either way, because loading a graph never builds the app.
   */
  readonly command?: "serve" | "build" | undefined;
  /** The app's Vite config file. Defaults to Vite's lookup from `root`. */
  readonly configFile?: string | undefined;
  /**
   * Vite mode the config is evaluated in. Origins and other build constants come
   * from it, so the CLI defaults to `production` to describe the deployed site.
   */
  readonly mode?: string | undefined;
}

/**
 * Resolve the app's config to evaluate its graph, not to build it. The config file sees `command`,
 * so origins and constants match the deployed site. Its plugins always resolve under `serve`: under
 * `build` a plugin may clear its output or write to it (Cloudflare's does so in `configResolved`),
 * and build plugins expect a bundler where the graph runs in a dev environment.
 */
const resolveApp = async (
  options: EvaluateAppGraphOptions,
  command: "serve" | "build",
  mode: string | undefined,
): Promise<{ readonly config: ResolvedConfig; readonly api: PagegraphPluginApi }> => {
  const configFile =
    options.configFile ??
    ["js", "mjs", "ts", "cjs", "mts", "cts"]
      .map((extension) => resolve(options.root, `vite.config.${extension}`))
      .find(existsSync);
  // Vite defaults NODE_ENV from the command when it loads a config file itself.
  process.env["NODE_ENV"] ||= command === "build" ? "production" : "development";
  const loaded =
    configFile === undefined
      ? null
      : await loadConfigFromFile(
          { command, mode: mode ?? "development", isSsrBuild: false, isPreview: false },
          configFile,
          options.root,
          "error",
        );
  const config = await resolveConfig(
    mergeConfig(loaded?.config ?? {}, {
      configFile: false,
      // The authored root wins over the directory the config was found in.
      root: loaded?.config.root ?? options.root,
      logLevel: "error",
      ...(mode === undefined ? {} : { mode }),
      // Outside a dev server only the graph environment starts, and Vite otherwise runs
      // `buildStart` for the client alone. Vite's own CSS plugin sets up its state there, and
      // content plugins generate their sources.
      server: { perEnvironmentStartEndDuringDev: true },
      ...(process.env["NODE_ENV"] === "production"
        ? {
            plugins: [devJsxInProduction],
            // An alias, because Vite loads `react` outside its plugins otherwise.
            resolve: { alias: [{ find: /^react\/jsx-dev-runtime$/, replacement: DEV_JSX }] },
          }
        : {}),
    } satisfies InlineConfig),
    "serve",
  );
  return { config, api: pluginApi(config.plugins, configFile) };
};

const pluginApi = (
  plugins: ReadonlyArray<Plugin>,
  configFile: string | undefined,
): PagegraphPluginApi => {
  const plugin = plugins.find((candidate) => candidate.name === "pagegraph") as
    | (Plugin & { api?: PagegraphPluginApi })
    | undefined;
  if (plugin?.api === undefined) {
    throw new Error(
      `${configFile ?? "The Vite config"} does not register pagegraph() from "pagegraph/tanstack-start".`,
    );
  }
  return plugin.api;
};

/** Resolve settings, artifact root and facts together without route discovery. */
export async function loadPagegraphSettings(
  options: EvaluateAppGraphOptions,
): Promise<NonNullable<LoadedSeoGraph["pagegraph"]>> {
  const command = options.command ?? "build";
  return withCleanStdout(async () => {
    const { config, api } = await resolveApp(options, command, options.mode ?? "production");
    const settings = api.options;
    let facts: Facts = {};
    if (settings.facts !== undefined) {
      const environment = createRunnableDevEnvironment(GRAPH_ENVIRONMENT, config, { hot: false });
      await environment.init();
      try {
        await environment.pluginContainer.buildStart({});
        const module = await environment.runner.import(resolve(config.root, settings.facts));
        facts = decodeFacts(module["facts"]);
      } finally {
        await environment.close();
      }
    }
    return {
      root: config.root,
      options: settings,
      facts,
      environment: `${command}-${config.mode}`,
    };
  });
}

/**
 * Resolve the app's Vite config, evaluate the graph in its `pagegraph`
 * environment, and release it. The command defaults to `serve`; callers can
 * have the config file see `build` to match the deployed site.
 */
export async function evaluateAppGraph(
  options: EvaluateAppGraphOptions,
): Promise<AppGraph & { readonly pagegraph: NonNullable<LoadedSeoGraph["pagegraph"]> }> {
  const command = options.command ?? "serve";
  const { config, api } = await resolveApp(options, command, options.mode);
  const environment = createRunnableDevEnvironment(GRAPH_ENVIRONMENT, config, { hot: false });
  await environment.init();
  try {
    // Content plugins (Fumadocs, MDX) generate their virtual sources at buildStart.
    await environment.pluginContainer.buildStart({});
    const app = await evaluateGraph(environment.runner, await planGraph(config.root, api.options));
    return {
      ...app,
      pagegraph: {
        root: config.root,
        options: api.options,
        facts: app.facts ?? {},
        environment: `${command}-${config.mode}`,
      },
    };
  } finally {
    await environment.close();
  }
}

/**
 * A `pagegraph.config.ts` graph loader for a TanStack Start app. It uses the
 * built site's identity by default; pass `command: "serve"` for a dev host.
 *
 * ```ts
 * export default defineSeoConfig({
 *   loadGraph: tanstackStartGraph({ root: import.meta.dirname }),
 * });
 * ```
 */
export const tanstackStartGraph =
  (options: EvaluateAppGraphOptions): SeoGraphLoader =>
  async (environment): Promise<LoadedSeoGraph> => {
    const { graph, site, pagegraph } = await withCleanStdout(() =>
      evaluateAppGraph({
        ...options,
        command: environment?.command ?? options.command ?? "build",
        mode: environment?.mode ?? options.mode ?? "production",
      }),
    );
    return { graph, site, pagegraph, dispose: async () => {} };
  };
