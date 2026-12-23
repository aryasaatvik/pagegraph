/** The contract between the `pagegraph` CLI and whatever produces its graph. */

import type { SeoGraph } from "../core/graph";
import type { RobotsConfig } from "../core/projections";
import type { Facts } from "../markdown/facts";
import type { PagegraphOptions } from "../tanstack-start/graph";

/** Identity and robots policy produced by the graph's host. */
export interface SiteRuntime {
  readonly origin: string;
  readonly indexable: boolean;
  readonly robots: Pick<
    RobotsConfig,
    "disallow" | "contentSignal" | "directives" | "crawlWhenNotIndexable"
  >;
}

/** A graph, plus the release of whatever producing it acquired. */
export interface LoadedSeoGraph {
  readonly graph: SeoGraph;
  /** The site's identity and policy belong to the graph-producing host. */
  readonly site: SiteRuntime;
  /** Settings and artifacts from the same resolved app that produced the graph. */
  readonly pagegraph?:
    | {
        readonly root: string;
        readonly options: PagegraphOptions;
        readonly facts: Facts;
        /** The Vite command and mode the app was resolved with, such as `build-production`. */
        readonly environment: string;
      }
    | undefined;
  /** Called once the command is done with the graph, on success or failure. */
  readonly dispose: () => Promise<void>;
}

/** Per-invocation evaluation settings. */
export interface GraphLoaderEnvironment {
  readonly command?: "serve" | "build" | undefined;
  readonly mode?: string | undefined;
}

/**
 * Produces the SEO graph for the `pagegraph` CLI. A plain promise on purpose: a
 * config file must be writable without Effect, which the CLI keeps behind its `bin`.
 */
export type SeoGraphLoader = (environment?: GraphLoaderEnvironment) => Promise<LoadedSeoGraph>;
