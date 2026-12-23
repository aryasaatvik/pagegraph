/** Where a page's Markdown twin is served: `/pricing` → `/pricing.md`, `/` → `/index.md`. */
export const twinPath = (path: string): string => `${path === "/" ? "/index" : path}.md`;
