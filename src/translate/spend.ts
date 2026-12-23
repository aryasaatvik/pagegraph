/** What translating costs: an estimate beforehand, a bound for each call, and what was used. */

import type { TranslationPrompt } from "./prompt";

/** US dollars per token. */
export interface ModelPrice {
  readonly input: number;
  readonly output: number;
}

export interface CallUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** US dollars, when the provider says. */
  readonly cost: number | undefined;
}

export interface Usage {
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cost: number;
  /** Calls whose cost the provider never reported. `cost` counts the most each could have cost. */
  readonly unreported: number;
}

/** Bytes the reply schema and message framing add to a request. */
const REQUEST_OVERHEAD = 1000;
/** Typical reasoning and JSON framing per call, at low effort. */
const TYPICAL_OVERHEAD = 600;

/** The most a call can cost: no tokenizer makes more tokens than there are bytes. */
export const costBound = (prompt: TranslationPrompt, price: ModelPrice): number =>
  (Buffer.byteLength(prompt.system + prompt.user) + REQUEST_OVERHEAD) * price.input +
  prompt.maxTokens * price.output;

/** Likely tokens, at about four characters of English or three of its translation per token. */
export function estimateTokens(
  prompts: ReadonlyArray<TranslationPrompt>,
  sourceCharacters: number,
): { readonly inputTokens: number; readonly outputTokens: number } {
  const input = prompts.reduce((total, { system, user }) => total + system.length + user.length, 0);
  return {
    inputTokens: Math.ceil(input / 4) + prompts.length * 250,
    outputTokens: Math.ceil((sourceCharacters * 1.25) / 3) + prompts.length * TYPICAL_OVERHEAD,
  };
}

/** Counts calls against a limit. A call reserves its bound first, so the limit holds. */
export class Ledger {
  #usage = { calls: 0, inputTokens: 0, outputTokens: 0, cost: 0, unreported: 0 };

  constructor(
    readonly price: ModelPrice | undefined,
    readonly limit: number | undefined,
  ) {}

  get usage(): Usage {
    return { ...this.#usage };
  }

  /** Whether a call that may cost `bound` fits under the limit. */
  allows(bound: number): boolean {
    return this.limit === undefined || this.#usage.cost + bound <= this.limit;
  }

  /** Record a call. Without usage it may have been charged in full, so its bound counts. */
  record(usage: CallUsage | undefined, bound: number): void {
    this.#usage.calls++;
    this.#usage.inputTokens += usage?.inputTokens ?? 0;
    this.#usage.outputTokens += usage?.outputTokens ?? 0;
    if (usage?.cost === undefined) this.#usage.unreported++;
    this.#usage.cost += usage?.cost ?? bound;
  }
}
