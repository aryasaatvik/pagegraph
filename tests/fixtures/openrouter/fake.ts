/**
 * OpenRouter at the HTTP boundary, preloaded into the real CLI: `bun --preload fake.ts bin.ts …`.
 * `OPENROUTER_FAKE` names a directory with `script.json`; every request is appended to `calls.jsonl`.
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

interface Script {
  /** Successive answers to one English text. The last repeats. Default: the text in brackets. */
  readonly answers?: Readonly<Record<string, ReadonlyArray<string>>>;
  /** What the nth translation call does instead of answering. */
  readonly faults?: Readonly<Record<string, "kill" | "cut" | 401 | 402 | 500>>;
  /** Dollars reported for each call. `null` leaves the cost out. */
  readonly cost?: number | null;
  /** Dollars charged to the account's own provider key instead. */
  readonly upstreamCost?: number;
  readonly offline?: boolean;
  /** Translations the decision model calls different in amount. */
  readonly changedMeaning?: ReadonlyArray<string>;
}

const directory = process.env["OPENROUTER_FAKE"];
if (directory === undefined) throw new Error("OPENROUTER_FAKE names no directory");
const log = join(directory, "calls.jsonl");
const script = JSON.parse(readFileSync(join(directory, "script.json"), "utf8")) as Script;
const previousCalls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0;
let calls = previousCalls;
const asked = new Map<string, number>();

const models = {
  data: [
    {
      id: "anthropic/claude-sonnet-5.6",
      pricing: { prompt: "0.000002", completion: "0.00001" },
      supported_parameters: ["reasoning", "structured_outputs"],
    },
    { id: "example/plain", pricing: { prompt: "0.000001", completion: "0.000001" } },
    { id: "example/router", pricing: { prompt: "-1", completion: "-1" } },
  ],
};

/** Listed only with every output modality, as OpenRouter does for a decision model. */
const meaningModel = {
  id: "typesafe/jev-1.16",
  pricing: { prompt: "0.000000021", completion: "0" },
};

const complete = (content: string) => ({
  id: `call-${calls}`,
  object: "chat.completion",
  created: 1,
  model: "anthropic/claude-sonnet-5.6",
  system_fingerprint: null,
  choices: [
    {
      index: 0,
      finish_reason: "stop",
      logprobs: null,
      message: { role: "assistant", content },
    },
  ],
  usage: {
    prompt_tokens: 1000,
    completion_tokens: 200,
    total_tokens: 1200,
    ...(script.cost === null ? {} : { cost: script.cost ?? 0.004 }),
    ...(script.upstreamCost === undefined
      ? {}
      : {
          is_byok: true,
          cost_details: {
            upstream_inference_cost: script.upstreamCost,
            upstream_inference_prompt_cost: script.upstreamCost,
            upstream_inference_completions_cost: 0,
          },
        }),
  },
});

const DIFFERENCES = ["amount", "negation", "name", "claim", "condition", "plural"];
const decide = (body: string) => ({
  model: "typesafe/jev-1.16",
  answers: Object.fromEntries(
    DIFFERENCES.map((name) => {
      const isChanged =
        name === "amount" && script.changedMeaning?.some((text) => body.includes(text)) === true;
      return [name, { type: "noul", noul: isChanged ? 0.93 : 0.02 }];
    }),
  ),
  usage: { input_tokens: 1100, output_tokens: 6 },
});

const answer = (source: string): string => {
  const answers = script.answers?.[source];
  const turn = asked.get(source) ?? 0;
  asked.set(source, turn + 1);
  return answers?.[Math.min(turn, answers.length - 1)] ?? `[${source}]`;
};

const fake = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const request = new Request(input, init);
  if (script.offline === true) throw new TypeError("offline");
  if (request.url === "https://openrouter.ai/api/v1/models?output_modalities=text")
    return Response.json(models);
  if (request.url === "https://openrouter.ai/api/v1/models?output_modalities=all")
    return Response.json({ data: [...models.data, meaningModel] });
  if (request.url === "https://openrouter.ai/api/v1/systemone") {
    const body = await request.text();
    appendFileSync(join(directory, "decisions.jsonl"), `${body}\n`);
    return Response.json(decide(body));
  }
  if (request.url !== "https://openrouter.ai/api/v1/chat/completions")
    throw new Error(`Unexpected request to ${request.url}`);
  const body = (await request.json()) as {
    messages: ReadonlyArray<{ content: string | ReadonlyArray<{ text: string }> }>;
  };
  calls++;
  const [system, user] = body.messages.map(({ content }) =>
    typeof content === "string" ? content : content.map(({ text }) => text).join(""),
  );
  const { messages: _messages, ...settings } = body as Record<string, unknown>;
  const page = JSON.parse(user ?? "") as {
    copy: ReadonlyArray<{ id?: string; source: string }>;
  };
  appendFileSync(
    log,
    `${JSON.stringify({ authorization: request.headers.get("authorization"), system, user: page, settings })}\n`,
  );
  const fault = script.faults?.[String(calls)];
  if (fault === "kill") process.kill(process.pid, "SIGKILL");
  if (typeof fault === "number")
    return Response.json({ error: { code: fault, message: `fault ${fault}` } }, { status: fault });
  const translations = page.copy.flatMap(({ id, source }) =>
    id === undefined ? [] : [{ id, translation: answer(source) }],
  );
  const content = JSON.stringify({ translations });
  return Response.json(complete(fault === "cut" ? content.slice(0, 20) : content));
};
globalThis.fetch = fake as typeof fetch;
