import { createFileRoute } from "@tanstack/react-router";

import { seo } from "../../lib/seo";

export const Route = createFileRoute("/(marketing)/features")({
  staticData: {
    seo: {
      kind: "page",
      crumb: "Features",
      sitemap: { priority: 0.5, changeFrequency: "monthly" },
      link: { title: "Features", description: "What the example product does." },
      head: {
        title: "Features — Example",
        description: "What the example product does.",
        image: { url: "/og/pricing.png" },
      },
    },
  },
  head: seo.head,
  component: () => <h1>Features</h1>,
});
