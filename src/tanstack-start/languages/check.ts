/** Report translations that are not ready, from the committed files, without a build. */

import type { Violation } from "../../core/checks";
import type { SeoGraph } from "../../core/graph";
import { localeGaps, type LocaleGap } from "../../languages/locale-file";
import { joinLanguage } from "../../languages/paths";
import { languagePages, type Languages } from "./config";
import { localePath, readLocale } from "./translations";

const FIX = {
  missing: "Run pagegraph translate, or fill in the translation.",
  stale: "Run pagegraph translate, or translate the new English.",
  invalid: "Keep every placeholder of the English, such as <0>…</0> and {name}.",
  unreviewed: "Run pagegraph translate review, or copy the approved translation into reviewed.",
} satisfies Record<LocaleGap["reason"], string>;

/**
 * Gaps in each language's file, as of the last build that updated it. They are structural on a live
 * page and editorial on a draft, whose unreviewed translations count as one finding.
 */
export async function checkTranslations(
  graph: SeoGraph,
  { translated }: Languages,
  root: string,
): Promise<ReadonlyArray<Violation>> {
  const violations: Array<Violation> = [];
  for (const [language, options] of translated) {
    const served = new Set(languagePages(graph, language, options));
    const file = localePath(language);
    const gaps = localeGaps(await readLocale(root, language)).flatMap((gap) => {
      const [first, ...others] = gap.pages.filter((page) => served.has(page));
      return first === undefined ? [] : [{ ...gap, first, others }];
    });
    const isLive = options.status === "live";
    for (const { reason, source, problem, first, others } of gaps) {
      if (reason === "unreviewed" && !isLive) continue;
      violations.push({
        rule: `translation-${reason}`,
        severity: isLive ? "structural" : "editorial",
        path: joinLanguage(language, first),
        message: `${JSON.stringify(source)}: ${problem}${others.length === 0 ? "" : ` (also on ${others.map((page) => joinLanguage(language, page)).join(", ")})`}.`,
        fix: `${FIX[reason]} The file is ${file}.`,
      });
    }
    const unreviewed = gaps.filter(({ reason }) => reason === "unreviewed").length;
    if (unreviewed > 0 && !isLive)
      violations.push({
        rule: "translation-unreviewed",
        severity: "editorial",
        message: `${unreviewed} "${language}" translation(s) are not reviewed. They block publishing.`,
        fix: `${FIX.unreviewed} The file is ${file}.`,
      });
  }
  return violations;
}
