import { pageHeads, type PageHead, type PageHeadsOptions } from "../core/page-heads";
import type { SeoGraphLoader } from "./graph-loader";

/** Acquire, extract and release a graph on both success and metadata failure. */
export async function loadPageHeads(
  loader: SeoGraphLoader,
  options: PageHeadsOptions = {},
): Promise<Array<PageHead>> {
  const loaded = await loader();
  try {
    return pageHeads(loaded.graph, options);
  } finally {
    await loaded.dispose();
  }
}
