import type { PageDocument } from "./document";
import { twinPath } from "./twin";

export interface LlmsPage {
  document: Pick<PageDocument, "path" | "title" | "description">;
  llms?: string;
}
export function llmsSection(path: string): string {
  const segment = path.split("/").find(Boolean);
  return segment === undefined
    ? "Pages"
    : segment.replaceAll("-", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}
/** Pages by group label, both in the order llms.txt and llms-full.txt list them. */
export function llmsGroups(
  pages: ReadonlyArray<LlmsPage>,
): ReadonlyArray<readonly [group: string, pages: ReadonlyArray<LlmsPage>]> {
  const groups = new Map<string, Array<LlmsPage>>();
  for (const page of [...pages].sort((a, b) => a.document.path.localeCompare(b.document.path))) {
    const group = page.llms ?? llmsSection(page.document.path);
    const entries = groups.get(group) ?? [];
    entries.push(page);
    groups.set(group, entries);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}
/** Grouped links to each page's Markdown twin; root-relative when `site` is omitted. */
export function llmsMarkdown(pages: ReadonlyArray<LlmsPage>, site?: string): string {
  const twin = (path: string): string =>
    site === undefined ? twinPath(path) : new URL(twinPath(path), site).href;
  return llmsGroups(pages)
    .map(
      ([group, entries]) =>
        `## ${group}\n\n${entries.map(({ document }) => `- [${document.title.replaceAll("]", "\\]")}](${twin(document.path)}): ${document.description.replace(/\s+/g, " ")}`).join("\n")}\n`,
    )
    .join("\n");
}
