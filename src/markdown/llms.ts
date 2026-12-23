import type { PageDocument } from "./document";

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
/** Grouped links to each page's Markdown twin; root-relative when `site` is omitted. */
export function llmsMarkdown(pages: ReadonlyArray<LlmsPage>, site?: string): string {
  const twin = (path: string): string => {
    const file = `${path === "/" ? "/index" : path}.md`;
    return site === undefined ? file : new URL(file, site).href;
  };
  const groups = new Map<string, Array<LlmsPage>>();
  for (const page of [...pages].sort((a, b) => a.document.path.localeCompare(b.document.path))) {
    const group = page.llms ?? llmsSection(page.document.path);
    const entries = groups.get(group) ?? [];
    entries.push(page);
    groups.set(group, entries);
  }
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([group, entries]) =>
        `## ${group}\n\n${entries.map(({ document }) => `- [${document.title.replaceAll("]", "\\]")}](${twin(document.path)}): ${document.description.replace(/\s+/g, " ")}`).join("\n")}\n`,
    )
    .join("\n");
}
