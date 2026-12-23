import { createFileRoute } from "@tanstack/react-router";

import { seo } from "../../lib/seo";

export const Route = createFileRoute("/(docs)/docs")({
  staticData: {
    seo: {
      kind: "page",
      crumb: "Docs",
      sitemap: { priority: 0.5, changeFrequency: "monthly" },
      link: { title: "Docs", description: "How to use the example product." },
      head: {
        title: "Docs — Example",
        description: "How to use the example product.",
        image: { url: "/og/pricing.png" },
      },
    },
  },
  head: seo.head,
  component: () => <h1>Docs</h1>,
});
