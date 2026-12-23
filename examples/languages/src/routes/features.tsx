import { createFileRoute } from "@tanstack/react-router";
import { T, translator } from "pagegraph/react";

import { seo } from "../seo";

export const Route = createFileRoute("/features")({
  staticData: {
    seo: { kind: "page", sitemap: { priority: 0.8, changeFrequency: "monthly" } },
  },
  loader: () => ({ formats: 3 }),
  head: (context) => {
    const t = translator(context.match);
    const formats = context.loaderData?.formats ?? 0;
    return seo.seoHead(context, {
      title: t("{count, plural, one {# export format} other {# export formats}}", {
        count: formats,
      }),
      description: t("Everything the example product does."),
    });
  },
  component: () => (
    <main>
      <h1>
        <T>Every feature</T>
      </h1>
      <p>
        <T>
          See <a href="/pricing">what it costs</a>.
        </T>
      </p>
    </main>
  ),
});
