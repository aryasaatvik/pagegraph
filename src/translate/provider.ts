/** OpenRouter: its model list, and one structured translation call. Loaded only to translate. */

import * as OpenRouterClient from "@effect/ai-openrouter/OpenRouterClient";
import * as OpenRouterLanguageModel from "@effect/ai-openrouter/OpenRouterLanguageModel";
import * as LanguageModel from "effect/ai/LanguageModel";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import type { OpenRouterConfig } from "../config";
import { openRouterHeaders } from "../decide/provider";
import type { TranslationPrompt } from "./prompt";
import type { Ask } from "./run";
import type { ModelPrice } from "./spend";

const API = "https://openrouter.ai/api/v1";

const Models = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      pricing: Schema.Struct({ prompt: Schema.String, completion: Schema.String }),
      supported_parameters: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
});

export interface TranslationModel {
  readonly id: string;
  /** Absent for a router, which has no price of its own. */
  readonly price: ModelPrice | undefined;
  readonly parameters: ReadonlyArray<string>;
}

/** The public model list, which needs no key. `all` adds models that do not write text. */
export const fetchModels = Effect.fnUntraced(
  function* (output: "text" | "all") {
    const response = yield* HttpClient.get(`${API}/models?output_modalities=${output}`);
    const { data } = yield* HttpClientResponse.schemaBodyJson(Models)(
      yield* HttpClientResponse.filterStatusOk(response),
    );
    return new Map(
      data.map(({ id, pricing, supported_parameters = [] }) => {
        const price = { input: Number(pricing.prompt), output: Number(pricing.completion) };
        const model: TranslationModel = {
          id,
          price: price.input >= 0 && price.output >= 0 ? price : undefined,
          parameters: supported_parameters,
        };
        return [id, model] as const;
      }),
    );
  },
  Effect.timeout("15 seconds"),
  Effect.provide(FetchHttpClient.layer),
);

const Reply = Schema.Struct({
  translations: Schema.Array(Schema.Struct({ id: Schema.String, translation: Schema.String })),
});

const perMillion = (price: number): string => String(price * 1_000_000);

/** Ask `model`, never through an endpoint that charges more than its listed price. */
export function openRouterTranslator(options: {
  readonly model: TranslationModel;
  readonly apiKey: Redacted.Redacted;
  readonly attribution?: OpenRouterConfig | undefined;
}): Ask {
  const { apiKey, attribution } = options;
  const { id: model, price, parameters } = options.model;
  const layer = OpenRouterLanguageModel.layer({
    model,
    config: {
      strictJsonSchema: true,
      ...(parameters.includes("reasoning") ? { reasoning: { effort: "low" as const } } : {}),
      provider: {
        require_parameters: true,
        ...(price === undefined
          ? {}
          : {
              max_price: {
                prompt: perMillion(price.input),
                completion: perMillion(price.output),
              },
            }),
      },
    },
  }).pipe(
    Layer.provide(
      OpenRouterClient.layer({
        apiKey,
        apiUrl: API,
        transformClient: HttpClient.mapRequest(
          HttpClientRequest.setHeaders(openRouterHeaders(attribution)),
        ),
      }),
    ),
    Layer.provide(FetchHttpClient.layer),
  );
  return ({ system, user, maxTokens }: TranslationPrompt) =>
    LanguageModel.generateObject({
      objectName: "translations",
      schema: Reply,
      prompt: [
        { role: "system", content: system },
        { role: "user", content: [{ type: "text", text: user }] },
      ],
    }).pipe(
      OpenRouterLanguageModel.withConfigOverride({ max_tokens: maxTokens }),
      Effect.provide(layer),
      Effect.map(({ value, usage, content }) => {
        const reported = content.find((part) => part.type === "finish")?.metadata.openrouter?.usage;
        // With the account's own provider key, `cost` leaves out what that provider charges.
        const upstream =
          reported?.is_byok === true ? reported.cost_details?.upstream_inference_cost : 0;
        return {
          translations: value.translations,
          usage: {
            inputTokens: usage.inputTokens.total ?? 0,
            outputTokens: usage.outputTokens.total ?? 0,
            cost: reported?.cost == null || upstream == null ? undefined : reported.cost + upstream,
          },
        };
      }),
    );
}
