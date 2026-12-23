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
  isCSSRequest,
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

const cliEnvironmentOverride = (command: "serve" | "build") =>
  command === "build" ? { [GRAPH_ENVIRONMENT]: { isBundled: false } } : undefined;

export interface EvaluateAppGraphOptions {
  /** Directory used to find the Vite config and as its default root. */
  readonly root: string;
  /** Vite command to evaluate. Graph evaluation defaults to `serve`. */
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
 * Resolve asset imports to root-relative URLs. A `build` evaluation runs build plugins in a dev
 * environment, where Vite's asset plugin reads `ModuleInfo.isEntry`, which that environment throws
 * on. Merged after the app's plugins, so an app's own `pre` asset loader still wins.
 */
const assetUrls = (): Plugin => {
  let isAsset: ResolvedConfig["assetsInclude"];
  let root: string;
  return {
    name: "pagegraph:asset-urls",
    enforce: "pre",
    apply: "build",
    configResolved(config) {
      isAsset = config.assetsInclude;
      root = config.root;
    },
    load: {
      filter: { id: { exclude: [/^\0/, /[?&]raw\b/] } },
      handler(id) {
        const [file = id] = id.split("?");
        if (!isAsset(file) && (!/[?&]url\b/.test(id) || isCSSRequest(file))) return;
        const url = file.startsWith(`${root}/`) ? file.slice(root.length) : file;
        return `export default ${JSON.stringify(url)};`;
      },
    },
  };
};

/** Locate the config without overriding its authored root with an inline root. */
const appConfig = (options: EvaluateAppGraphOptions): InlineConfig => ({
  configFile:
    options.configFile ??
    ["js", "mjs", "ts", "cjs", "mts", "cts"]
      .map((extension) => resolve(options.root, `vite.config.${extension}`))
      .find(existsSync) ??
    false,
  logLevel: "error",
  // Outside a dev server only the graph environment starts, and Vite otherwise runs `buildStart`
  // for the client alone. Vite's own CSS plugin sets up its state there, and content plugins
  // generate their sources.
  server: { perEnvironmentStartEndDuringDev: true },
  plugins: [
    {
      name: "pagegraph:loader-root",
      enforce: "pre",
      config(config) {
        config.root ??= options.root;
      },
    },
    assetUrls(),
  ],
});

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
    const config = await resolveConfig(
      {
        ...appConfig(options),
        mode: options.mode ?? "production",
        environments: cliEnvironmentOverride(command),
      },
      command,
    );
    const settings = pluginApi(config.plugins, config.configFile).options;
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
 * request `build` to match the deployed site configuration.
 */
export async function evaluateAppGraph(
  options: EvaluateAppGraphOptions,
): Promise<AppGraph & { readonly pagegraph: NonNullable<LoadedSeoGraph["pagegraph"]> }> {
  const command = options.command ?? "serve";
  const config = await resolveConfig(
    {
      ...appConfig(options),
      mode: options.mode,
      environments: cliEnvironmentOverride(command),
    },
    command,
  );
  const api = pluginApi(config.plugins, config.configFile);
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
