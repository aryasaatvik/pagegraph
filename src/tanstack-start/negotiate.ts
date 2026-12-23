/** Choosing between a page's HTML and its Markdown twin from the request's `Accept` header. */

export type PageFormat = "html" | "markdown";

interface MediaRange {
  readonly type: string;
  readonly quality: number;
}

const parseAccept = (accept: string): ReadonlyArray<MediaRange> =>
  accept.split(",").flatMap((range) => {
    const [type = "", ...parameters] = range.split(";").map((part) => part.trim().toLowerCase());
    if (type === "") return [];
    const weight = parameters.find((parameter) => /^q\s*=/.test(parameter));
    const quality = weight === undefined ? 1 : Number.parseFloat(weight.replace(/^q\s*=/, ""));
    // An unreadable weight states no preference, so the range keeps its default weight.
    return [{ type, quality: Number.isNaN(quality) ? 1 : Math.min(1, Math.max(0, quality)) }];
  });

/** The weight of the most specific range that covers `text/<subtype>`; 0 when none does. */
const qualityOf = (ranges: ReadonlyArray<MediaRange>, subtype: PageFormat): number => {
  for (const type of [`text/${subtype}`, "text/*", "*/*"]) {
    const matches = ranges.filter((range) => range.type === type);
    if (matches.length > 0) return Math.max(...matches.map((range) => range.quality));
  }
  return 0;
};

/**
 * The formats a request accepts, best first. No `Accept` header means HTML.
 *
 * Equal weights go to HTML unless the header names `text/markdown`: a browser reaches Markdown only
 * through a wildcard, while an agent that sends `text/markdown, text/html` asked for it.
 */
export function acceptedFormats(accept: string | null): ReadonlyArray<PageFormat> {
  const ranges = parseAccept(accept ?? "");
  if (ranges.length === 0) return ["html"];
  const html = qualityOf(ranges, "html");
  const markdown = qualityOf(ranges, "markdown");
  const named = ranges.some((range) => range.type === "text/markdown");
  const order: ReadonlyArray<PageFormat> =
    markdown > html || (markdown === html && named) ? ["markdown", "html"] : ["html", "markdown"];
  return order.filter((format) => (format === "html" ? html : markdown) > 0);
}

/** Tell caches the response depends on `Accept`, keeping whatever `Vary` already lists. */
export function varyOnAccept(headers: Headers): void {
  const names = (headers.get("vary") ?? "").split(",").map((name) => name.trim().toLowerCase());
  if (!names.includes("*") && !names.includes("accept")) headers.append("vary", "Accept");
}
