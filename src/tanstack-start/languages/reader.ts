/** Requests made to read a page's English copy, so only their routers collect messages. */

import type { LanguageRuntime } from "../../react/language";

const HEADER = "x-pagegraph-copy-reader";
const readers = new Map<string, LanguageRuntime>();

export const copyReader = (request: Request): LanguageRuntime | undefined =>
  readers.get(request.headers.get(HEADER) ?? "");

export async function readCopy<A>(
  runtime: LanguageRuntime,
  run: (headers: Record<string, string>) => Promise<A>,
): Promise<A> {
  const id = crypto.randomUUID();
  readers.set(id, runtime);
  try {
    return await run({ [HEADER]: id });
  } finally {
    readers.delete(id);
  }
}
