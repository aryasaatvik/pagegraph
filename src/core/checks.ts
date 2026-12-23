/**
 * The SEO check engine: a set of rules run against the derived {@link SeoGraph}.
 * Pure — no I/O, no `clientEnv`, no React. The CLI's `pagegraph check` command and the
 * vitest suite both call {@link checkGraph}; nothing else derives correctness.
 *
 * Two severities, mapped to the CLI's exit contract:
 *  - `structural` — a declaration is internally broken (a link points nowhere, a
 *    card would render empty, a page contradicts its own robots/sitemap intent).
 *    Any structural violation fails `pagegraph check` (exit 1); these must not ship.
 *  - `editorial` — a quality smell (duplicate or mis-sized titles/descriptions).
 *    Reported as warnings; `pagegraph check` still exits 0 when only these are present.
 *
 * The graph only knows what declarations and frontmatter carry, so the rules are
 * scoped to that: a collection instance and a route that declares a `head` have a
 * title and description here, while a route that composes its head at request time
 * has neither. Rules are data-driven and listed once in {@link CHECK_RULES}.
 */

import type { SitemapPolicy } from "./declare";
import { freshnessReport, type FreshnessPolicy } from "./freshness";
import type { SeoGraph, SeoNode } from "./graph";
import { liveTranslations, pageVersions } from "./languages";
import type { LinkEdge } from "./links";
import { isNoindex, isSitemapEligible, pageRobots, parseDeclaredDate } from "./projections";
import { decidingRule, parseWildcardRules } from "./robots-rules";

export type Severity = "structural" | "editorial";

/** OG image requirements use the same severity and exit contract as other checks. */
export interface OgImagePolicy {
  /** Defaults to structural (error); editorial warns, off disables image checks. */
  readonly severity?: Severity | "off" | undefined;
  /** Static asset directory, relative to the CLI config directory; defaults to public. */
  readonly publicDirectory?: string | undefined;
}

export interface Violation {
  severity: Severity;
  rule: string;
  path?: string | undefined;
  message: string;
  fix?: string | undefined;
}

/**
 * A contextual-link coverage rule: every sitemap-eligible page matching the
 * `path` glob must have at least `minInbound` incoming contextual links. Unlike
 * the static rules, these come from project policy (a CLI flag or
 * `pagegraph.config.ts`), because "which pages are money pages" is app knowledge.
 *
 * The same rule shape is evaluated twice: `checkCoverage` counts declared
 * `related` edges, and `checkRenderedCoverage` counts the contextual anchors a
 * crawl actually served. The target universe is always the declared graph's
 * sitemap-eligible pages — the rendered pass only swaps the edge source.
 */
export interface CoverageRule {
  /** Path glob: `*` matches within a segment, `**` matches across segments. */
  readonly path: string;
  /** Minimum incoming contextual links the matched page needs. */
  readonly minInbound: number;
}

/** A single finding before its rule's `severity`/`rule` name are attached. */
interface RawViolation {
  path?: string | undefined;
  message: string;
  fix?: string | undefined;
}

interface CheckRule {
  readonly name: string;
  readonly severity: Severity;
  readonly evaluate: (graph: SeoGraph) => ReadonlyArray<RawViolation>;
}

/** A positive sitemap policy — the author asked for this page to be indexed. */
const hasPositiveSitemap = (sitemap: SitemapPolicy | false | undefined): sitemap is SitemapPolicy =>
  sitemap !== undefined && sitemap !== false;

/** Content and manifest instances must carry a title; a route may compute its own. */
const isInstance = (node: SeoNode): boolean => node.source !== "route";

/** One page's search result as declared: its full title, after any template, and description. */
interface SearchListing {
  readonly path: string;
  /** Pages in different languages may share a title. */
  readonly language: string | undefined;
  readonly title: string | undefined;
  readonly description: string | undefined;
}

/**
 * Every page whose title and description the graph knows, with its live translations. A route is
 * left out when search never shows its declared head: a redirect, a noindex page, or a `$param`
 * template.
 */
const searchListings = (graph: SeoGraph): ReadonlyArray<SearchListing> =>
  [...graph.nodes.values()]
    .filter(
      (node) =>
        isInstance(node) ||
        (node.policy.redirectTo === undefined && !isNoindex(node) && !node.path.includes("$")),
    )
    .flatMap((node) => [
      {
        path: node.path,
        language: graph.languages?.default,
        title: (node.head?.title ?? node.instance?.title)?.trim() || undefined,
        description: (node.head?.description ?? node.instance?.description)?.trim() || undefined,
      },
      ...liveTranslations(graph, node.path).map(({ path, language, title, description }) => ({
        path,
        language,
        title: title?.trim() || undefined,
        description: description?.trim() || undefined,
      })),
    ]);

/** Groups of two or more pages in one language that share the same title or description. */
const sharedListings = (
  graph: SeoGraph,
  field: "title" | "description",
): ReadonlyArray<readonly [value: string, listings: ReadonlyArray<SearchListing>]> => {
  const groups = new Map<string, Array<SearchListing>>();
  for (const listing of searchListings(graph)) {
    if (listing[field] === undefined) continue;
    const key = `${listing.language}\u0000${listing[field]}`;
    const group = groups.get(key);
    if (group) group.push(listing);
    else groups.set(key, [listing]);
  }
  return [...groups.values()]
    .filter((listings) => listings.length > 1)
    .map((listings) => [listings[0]?.[field] ?? "", listings]);
};

const lengthFindings = (
  graph: SeoGraph,
  field: "title" | "description",
  { min, max }: { readonly min: number; readonly max: number },
): ReadonlyArray<RawViolation> => {
  const label = field === "title" ? "Title" : "Description";
  return searchListings(graph).flatMap(({ path, [field]: value }) => {
    if (value === undefined || (value.length >= min && value.length <= max)) return [];
    return value.length > max
      ? [
          {
            path,
            message: `${label} is ${value.length} chars (max ${max}); it will be truncated in results.`,
            fix: `Trim the ${field} to ${max} characters or fewer.`,
          },
        ]
      : [
          {
            path,
            message: `${label} is ${value.length} chars (min ${min}); it reads as thin.`,
            fix: `Expand the ${field} to at least ${min} characters.`,
          },
        ];
  });
};

/**
 * Every check, in one place. `checkGraph` runs them in order and stamps each
 * finding with its rule name and severity, so the output is grouped by rule and
 * deterministic (nodes iterate in graph insertion order, edges in array order).
 */
const CHECK_RULES: ReadonlyArray<CheckRule> = [
  {
    name: "path-owner-collision",
    severity: "structural",
    evaluate: (graph) =>
      (graph.collisions ?? []).map((collision) => ({
        path: collision.path,
        message: `Canonical path "${collision.path}" is owned by multiple sources: ${collision.sources.join(", ")}.`,
        fix: "Give every concrete page one canonical path and one graph owner.",
      })),
  },
  {
    name: "canonical-path-collision",
    severity: "structural",
    evaluate: (graph) => {
      const groups = new Map<string, Array<string>>();
      for (const path of graph.nodes.keys()) {
        const canonical = path.toLowerCase().replace(/\/$/, "") || "/";
        const paths = groups.get(canonical);
        if (paths) paths.push(path);
        else groups.set(canonical, [path]);
      }
      return [...groups.values()]
        .filter((paths) => paths.length > 1)
        .flatMap((paths) =>
          paths.map((path) => ({
            path,
            message: `Canonical path collides with ${paths.filter((candidate) => candidate !== path).join(", ")}.`,
            fix: "Use one lowercase, trailing-slash-normalized canonical path.",
          })),
        );
    },
  },
  {
    name: "self-edge",
    severity: "structural",
    evaluate: (graph) =>
      graph.edges
        .filter((edge) => edge.from === edge.to)
        .map((edge) => ({
          path: edge.from,
          message: `${edge.type} edge points back to its own source node.`,
          fix: "Remove the self-reference from the canonical manifest or route declaration.",
        })),
  },
  {
    name: "duplicate-edge",
    severity: "structural",
    evaluate: (graph) => {
      const seen = new Set<string>();
      const duplicates: Array<RawViolation> = [];
      for (const edge of graph.edges) {
        const key = `${edge.from}\u0000${edge.to}\u0000${edge.type}`;
        if (seen.has(key)) {
          duplicates.push({
            path: edge.from,
            message: `Duplicate ${edge.type} edge from "${edge.from}" to "${edge.to}".`,
            fix: "Declare each graph relationship exactly once.",
          });
        } else {
          seen.add(key);
        }
      }
      return duplicates;
    },
  },
  {
    // A `related` or `redirect` edge points at a path with no node — the target
    // route/page was renamed or deleted and the declaration wasn't updated.
    name: "dead-edge",
    severity: "structural",
    evaluate: (graph) =>
      graph.edges
        .filter((edge) => edge.type !== "crumb-parent" && !graph.nodes.has(edge.to))
        .map((edge) => ({
          path: edge.from,
          message: `${edge.type} edge from "${edge.from}" points at "${edge.to}", which is not a node in the graph.`,
          fix: `Update the ${edge.type === "redirect" ? "redirectTo" : "related"} target on the "${edge.from}" route, or restore "${edge.to}".`,
        })),
  },
  {
    // A content instance with no usable title can't render a legible <title> or card.
    name: "instance-missing-title",
    severity: "structural",
    evaluate: (graph) =>
      [...graph.nodes.values()]
        .filter((node) => isInstance(node) && !node.instance?.title.trim())
        .map((node) => ({
          path: node.path,
          message: `Content page "${node.path}" has no title.`,
          fix: "Add a `title` to the page frontmatter.",
        })),
  },
  {
    // The declaration asks for the page to be in the sitemap yet also marks it
    // noindex — contradictory intent. The projection resolves it (noindex wins,
    // excluded), but the declaration should say one thing.
    name: "sitemap-noindex-contradiction",
    severity: "structural",
    evaluate: (graph) =>
      [...graph.nodes.values()]
        .filter((node) => hasPositiveSitemap(node.policy.sitemap) && isNoindex(node))
        .map((node) => ({
          path: node.path,
          message: `"${node.path}" declares a sitemap policy but its robots value is "${pageRobots(node)}".`,
          fix: "Drop the sitemap policy (or set `sitemap: false`) on a noindex page, or remove the noindex robots value.",
        })),
  },
  {
    // Robots declarations are house-convention lowercase, so the declared value
    // compares equal wherever it is read or rendered.
    name: "robots-not-lowercase",
    severity: "structural",
    evaluate: (graph) =>
      [...graph.nodes.values()]
        .filter(
          (node) =>
            node.policy.robots !== undefined &&
            node.policy.robots !== node.policy.robots.toLowerCase(),
        )
        .map((node) => ({
          path: node.path,
          message: `"${node.path}" declares robots "${node.policy.robots}" — robots values must be lowercase.`,
          fix: 'Lowercase the robots declaration (e.g. "noindex, follow").',
        })),
  },
  {
    // A `related` card for a route target renders from that route's `link`
    // metadata; without it the card has no title/description and renders empty.
    // (Content-instance targets render from their frontmatter, so they're exempt.)
    name: "related-target-missing-link",
    severity: "structural",
    evaluate: (graph) => {
      const linklessTargets = new Set<string>();
      for (const edge of graph.edges) {
        if (edge.type !== "related") continue;
        const target = graph.nodes.get(edge.to);
        if (target && target.source === "route" && target.policy.link === undefined) {
          linklessTargets.add(edge.to);
        }
      }
      return [...linklessTargets].map((path) => ({
        path,
        message: `Route "${path}" is a related-link target but declares no link metadata; its card would render empty.`,
        fix: `Add \`link: { title, description }\` to the "${path}" route's staticData.seo.`,
      }));
    },
  },
  {
    // A redirect/alias node should never advertise itself in the sitemap.
    name: "redirect-in-sitemap",
    severity: "structural",
    evaluate: (graph) =>
      [...graph.nodes.values()]
        .filter(
          (node) => node.policy.redirectTo !== undefined && hasPositiveSitemap(node.policy.sitemap),
        )
        .map((node) => ({
          path: node.path,
          message: `Redirect "${node.path}" (→ "${node.policy.redirectTo}") also declares a sitemap policy.`,
          fix: "Remove the sitemap policy from the redirect route; only its target belongs in the sitemap.",
        })),
  },
  {
    // Every declared date feeds the sitemap's `<lastmod>`, and the sitemap
    // projection refuses a date it cannot parse. Catch it here, at the
    // declaration, instead of as a failed sitemap request.
    name: "invalid-date",
    severity: "structural",
    evaluate: (graph) =>
      [...graph.nodes.values()].flatMap((node) => {
        const dates: Array<[string, string | undefined]> = node.instance
          ? [
              ["publishedAt", node.instance.publishedAt],
              ["modifiedAt", node.instance.modifiedAt],
            ]
          : [["modifiedAt", node.policy.modifiedAt]];
        return dates.flatMap(([field, value]) =>
          value !== undefined && parseDeclaredDate(value) === undefined
            ? [
                {
                  path: node.path,
                  message: `${field} "${value}" is not an ISO 8601 date on a real calendar day.`,
                  fix: `Write ${field} as an ISO 8601 date, e.g. "2026-09-29".`,
                },
              ]
            : [],
        );
      }),
  },
  {
    // `languages` owns these URLs. A page declared at one is never served, and one at a draft's
    // URL would publish it.
    name: "declared-translation",
    severity: "structural",
    evaluate: (graph) =>
      (graph.languages?.translations ?? []).flatMap(({ path, source, language, status }) => {
        const node = graph.nodes.get(path);
        if (node === undefined) return [];
        const leak =
          status === "draft" && isSitemapEligible(node)
            ? " and puts that draft in the sitemap"
            : "";
        return [
          {
            path,
            message: `"${path}" is the "${language}" version of "${source}", but a ${node.source} page also declares it${leak}.`,
            fix: `Remove the ${node.source} page, or take "${source}" out of the "${language}" pages.`,
          },
        ];
      }),
  },
  {
    name: "duplicate-title",
    severity: "editorial",
    evaluate: (graph) =>
      sharedListings(graph, "title").flatMap(([title, listings]) =>
        listings.map(({ path }) => ({
          path,
          message: `Title "${title}" is shared by ${listings.length} pages.`,
          fix: "Give each page a distinct title.",
        })),
      ),
  },
  {
    name: "duplicate-description",
    severity: "editorial",
    evaluate: (graph) =>
      sharedListings(graph, "description").flatMap(([, listings]) =>
        listings.map(({ path }) => ({
          path,
          message: `Description is shared by ${listings.length} pages.`,
          fix: "Write a distinct meta description for each page.",
        })),
      ),
  },
  {
    // The same limits `pagegraph audit` applies to a served page.
    name: "title-length",
    severity: "editorial",
    evaluate: (graph) => lengthFindings(graph, "title", { min: 10, max: 70 }),
  },
  {
    name: "description-length",
    severity: "editorial",
    evaluate: (graph) => lengthFindings(graph, "description", { min: 50, max: 160 }),
  },
];

/**
 * Options for {@link checkGraph}. Freshness needs a clock, and the engine stays
 * pure, so a freshness policy is only accepted together with the `now` it is
 * judged against.
 */
export type CheckGraphOptions = {
  readonly coverage?: ReadonlyArray<CoverageRule> | undefined;
  readonly ogImage?: OgImagePolicy | undefined;
} & (
  | { readonly freshness: FreshnessPolicy; readonly now: Date }
  | { readonly freshness?: undefined; readonly now?: undefined }
);

/**
 * Run every static rule against the graph, then any caller-supplied
 * {@link CoverageRule}s and freshness policy, and return the flat list of
 * violations. With no options the result is exactly the static rule set.
 */
export function checkGraph(graph: SeoGraph, options: CheckGraphOptions = {}): Array<Violation> {
  const violations: Array<Violation> = CHECK_RULES.flatMap((rule) =>
    rule.evaluate(graph).map((raw): Violation => ({
      severity: rule.severity,
      rule: rule.name,
      path: raw.path,
      message: raw.message,
      fix: raw.fix,
    })),
  );
  const imageSeverity = options.ogImage?.severity ?? "structural";
  if (imageSeverity !== "off") {
    for (const node of graph.nodes.values()) {
      if (!isSitemapEligible(node) || node.head?.image?.url.trim()) continue;
      violations.push({
        rule: "missing-og-image",
        severity: imageSeverity,
        path: node.path,
        message: `Sitemap page "${node.path}" has no resolved OG image.`,
        fix: "Declare staticData.seo.head.image (or a collection image), or supply an ogImage resolver to pagegraph().",
      });
    }
  }
  const coverage = options.coverage;
  if (coverage !== undefined && coverage.length > 0) {
    violations.push(...checkCoverage(graph, coverage));
  }
  if (options.freshness !== undefined) {
    violations.push(...checkFreshness(graph, options.freshness, options.now));
  }
  return violations;
}

/**
 * One editorial `stale-page` violation per sitemap-eligible page whose last
 * declared change is older than the policy allows. Undated pages are not
 * violations: see {@link freshnessReport} for the full picture.
 */
export function checkFreshness(
  graph: SeoGraph,
  policy: FreshnessPolicy,
  now: Date,
): Array<Violation> {
  return freshnessReport(graph, policy, now).stale.map((entry) => ({
    severity: "editorial",
    rule: "stale-page",
    path: entry.path,
    message: `Last changed ${entry.lastModified.slice(0, 10)}, ${entry.ageDays} days ago (limit ${policy.maxAgeDays}).`,
    fix: "Review the page; when its content changes, update its modifiedAt.",
  }));
}

/** Escape a glob for `RegExp`, then expand `**`, `*`, and `?` to path-aware forms. */
export const globToRegExp = (glob: string): RegExp => {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const source = escaped
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    // oxlint-disable-next-line eslint/no-control-regex -- Replace the internal glob placeholder.
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${source}$`);
};

/**
 * The minimal view a coverage rule needs: which paths exist (for the glob), which
 * of them are sitemap-eligible (the enforced set), and how many contextual links
 * each receives. Declared and rendered coverage differ only in how this surface
 * is built, so the rule engine itself stays single-sourced.
 */
interface CoverageSurface {
  readonly paths: ReadonlyArray<string>;
  readonly eligiblePaths: ReadonlyArray<string>;
  readonly inbound: (path: string) => number;
}

/**
 * Enforce contextual-link coverage rules over an explicit surface.
 *
 * A rule that matches no sitemap-eligible page is itself a violation: a typo or
 * a rule aimed at a noindex page would otherwise pass silently forever.
 */
const checkCoverageRules = (
  surface: CoverageSurface,
  rules: ReadonlyArray<CoverageRule>,
): Array<Violation> => {
  const violations: Array<Violation> = [];
  for (const rule of rules) {
    const matcher = globToRegExp(rule.path);
    const matched = surface.paths.filter((path) => matcher.test(path));
    const eligible = surface.eligiblePaths.filter((path) => matcher.test(path));

    if (eligible.length === 0) {
      violations.push({
        severity: "structural",
        rule: "coverage-rule-unmatched",
        message:
          matched.length === 0
            ? `Coverage rule "${rule.path}" matches no page in the graph.`
            : `Coverage rule "${rule.path}" matches only pages that are not sitemap-eligible.`,
        fix: "Point the rule at a sitemap-eligible path, or drop it.",
      });
      continue;
    }

    for (const path of eligible) {
      const inbound = surface.inbound(path);
      if (inbound >= rule.minInbound) continue;
      violations.push({
        severity: "structural",
        rule: "inbound-link-coverage",
        path,
        message: `"${path}" has ${inbound} incoming contextual link(s); the coverage rule requires ${rule.minInbound}.`,
        fix: `Add ${rule.minInbound - inbound} contextual link(s) pointing at "${path}".`,
      });
    }
  }
  return violations;
};

/** The sitemap-eligible path set of a declared graph, in graph insertion order. */
const eligiblePathsOf = (graph: SeoGraph): ReadonlyArray<string> =>
  [...graph.nodes.values()].filter(isSitemapEligible).map((node) => node.path);

/**
 * Enforce contextual-link coverage against the *declared* graph: only `related`
 * edges count — breadcrumb ancestry is navigation, not context.
 */
export function checkCoverage(
  graph: SeoGraph,
  rules: ReadonlyArray<CoverageRule>,
): Array<Violation> {
  return checkCoverageRules(
    {
      paths: [...graph.nodes.keys()],
      eligiblePaths: eligiblePathsOf(graph),
      inbound: (path) =>
        graph.edges.filter((edge) => edge.type === "related" && edge.to === path).length,
    },
    rules,
  );
}

/**
 * Enforce contextual-link coverage against the *rendered* graph: only same-origin
 * body-region anchors count. Nav, header, and footer anchors are site chrome, so
 * a page linked solely from them has no contextual inbound link — the same
 * distinction the declared pass draws by counting `related` edges alone.
 *
 * The target universe is the declared graph's sitemap-eligible pages: the globs
 * in `pagegraph.config.ts` are written against declared paths, and the crawl is what
 * supplies the served edges. Pass the crawl's `internalEdges` (each edge carries
 * its `region`).
 */
export function checkRenderedCoverage(
  graph: SeoGraph,
  renderedEdges: ReadonlyArray<LinkEdge>,
  rules: ReadonlyArray<CoverageRule>,
): Array<Violation> {
  const inbound = new Map<string, number>();
  for (const edge of renderedEdges) {
    if (edge.region !== "body") continue;
    inbound.set(edge.to, (inbound.get(edge.to) ?? 0) + 1);
  }
  return checkCoverageRules(
    {
      paths: [...graph.nodes.keys()],
      eligiblePaths: eligiblePathsOf(graph),
      inbound: (path) => inbound.get(path) ?? 0,
    },
    rules,
  );
}

/**
 * One structural `robots-blocks-sitemap-url` violation per URL the rendered
 * robots.txt disallows for `User-agent: *` although the site publishes it: every
 * sitemap-eligible page, `/sitemap.xml` itself, and `/llms.txt` when the graph
 * declares markdown or llms pages. robots.txt rules are prefix matches, so a
 * `Disallow: /s` meant for one route also blocks `/solutions`.
 *
 * `robotsTxt` is the file the site serves; a disallow-all preview host is
 * deliberately closed, so callers run this only for an indexable host.
 */
export function checkRobotsAccess(graph: SeoGraph, robotsTxt: string): Array<Violation> {
  const rules = parseWildcardRules(robotsTxt);
  const urls = [
    ...[...graph.nodes.values()]
      .filter(isSitemapEligible)
      .flatMap(({ path }) => [path, ...pageVersions(graph, path).map((version) => version.path)]),
    "/sitemap.xml",
    ...([...graph.nodes.values()].some(
      (node) =>
        !node.path.includes("$") && (node.markdown === "rendered" || node.llms !== undefined),
    )
      ? ["/llms.txt"]
      : []),
  ];
  const violations: Array<Violation> = [];
  for (const path of new Set(urls)) {
    const rule = decidingRule(rules, path);
    if (rule?.type !== "disallow") continue;
    violations.push({
      severity: "structural",
      rule: "robots-blocks-sitemap-url",
      path,
      message: `robots.txt "Disallow: ${rule.pattern}" blocks "${path}", which the site publishes.`,
      fix: `Narrow the Disallow rule so it stops short of "${path}" (a prefix such as "${rule.pattern}" matches every path that starts with it; end it with "/" to cover only a directory), or add a longer Allow rule.`,
    });
  }
  return violations;
}

/** Structural violations fail `pagegraph check`; editorial-only stays green. */
export const hasStructuralViolations = (violations: ReadonlyArray<Violation>): boolean =>
  violations.some((violation) => violation.severity === "structural");
