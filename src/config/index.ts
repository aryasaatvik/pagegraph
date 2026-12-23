/**
 * `pagegraph/config` — the `pagegraph` CLI's configuration surface.
 *
 * The CLI is a set of pure views over one graph, and the app's Vite config is what
 * builds that graph. The app points at it once in a `pagegraph.config.ts` at its
 * root, which the CLI discovers from the working directory:
 *
 * ```ts
 * // pagegraph.config.ts
 * import { defineSeoConfig } from "pagegraph/config";
 * import { tanstackStartGraph } from "pagegraph/tanstack-start";
 *
 * export default defineSeoConfig({
 *   loadGraph: tanstackStartGraph({ root: import.meta.dirname }),
 * });
 * ```
 *
 * Nothing here imports Effect or Vite: a config file is the app's file, and the
 * app may not be an Effect app.
 */

export type {
  GraphLoaderEnvironment,
  LoadedSeoGraph,
  SeoGraphLoader,
  SiteRuntime,
} from "./graph-loader";

export { loadPageHeads } from "./page-heads";

import type { CoverageRule, OgImagePolicy } from "../core/checks";
import type { ContentPolicy } from "../core/content";
import type { FreshnessPolicy } from "../core/freshness";
import type { SeoGraphLoader } from "./graph-loader";

export interface SeoWorkflowAgentConfig {
  /** Project-owned agent preset directory, relative to the project root. */
  readonly presetDirectory: string;
  /** Default `provider/model` used by agentic workflows. */
  readonly defaultModel: string;
  /** Per-workflow `provider/model` overrides. */
  readonly models?: Readonly<Record<string, string>> | undefined;
  /** Per-run deadline in milliseconds; defaults to 180000. */
  readonly timeoutMs?: number | undefined;
}

export interface SeoWorkflowContextConfig {
  /** Durable project context included in every workflow prompt. */
  readonly files?: ReadonlyArray<string> | undefined;
  /** Additional context files keyed by workflow id. */
  readonly byWorkflow?: Readonly<Record<string, ReadonlyArray<string>>> | undefined;
}

export interface SeoWorkflowConfig {
  readonly agent: SeoWorkflowAgentConfig;
  readonly context?: SeoWorkflowContextConfig | undefined;
  /** Read root, relative to the config directory; defaults to its Git top level, or the config directory outside Git. Writes remain within the config directory. */
  readonly repositoryRoot?: string | undefined;
  /** Ignored run-artifact directory, relative to the project root. */
  readonly runsDirectory?: string | undefined;
}

export interface OpenRouterConfig {
  readonly referer?: string | undefined;
  readonly title?: string | undefined;
}

export interface SeoCliConfig {
  /** App attribution for OpenRouter decision and agent requests. */
  readonly openrouter?: OpenRouterConfig | undefined;
  /** OG image checks: defaults to structural errors and assets in public/. */
  readonly ogImage?: OgImagePolicy | undefined;
  /**
   * Last-mile robots.txt override, forwarded to `renderRobots` as `transform`.
   * Runs for indexable and preview hosts.
   */
  readonly transform?: ((robots: string) => string) | undefined;
  /**
   * Contextual-link coverage policy for `pagegraph check`: every sitemap-eligible
   * page matching a rule's `path` glob needs at least `minInbound` incoming
   * `related` edges. A `--require-inbound` flag overrides this per invocation.
   */
  readonly coverage?: ReadonlyArray<CoverageRule> | undefined;
  /**
   * Rendered content policy for `pagegraph check --site`: word-count floors per
   * path glob. The heading, structured-data, robots, and canonical rules need no
   * configuration.
   */
  readonly content?: ContentPolicy | undefined;
  /**
   * Freshness policy: sitemap-eligible pages whose declared `modifiedAt` (or an
   * instance's `publishedAt`) is older than `maxAgeDays` are editorial
   * `stale-page` findings in `pagegraph check` and the refresh queue in
   * `pagegraph stale`.
   */
  readonly freshness?: FreshnessPolicy | undefined;
  /** Agentic workflow host, context, and artifact settings. */
  readonly workflows?: SeoWorkflowConfig | undefined;
  /** How the CLI gets the graph. `tanstackStartGraph` from `pagegraph/tanstack-start` evaluates the app. */
  readonly loadGraph: SeoGraphLoader;
}

/** Identity — it exists for the type inference and the editor completions. */
export const defineSeoConfig = (config: SeoCliConfig): SeoCliConfig => config;
