import { createFileRoute } from "@tanstack/react-router";

import { seo } from "../../lib/seo";

export const Route = createFileRoute("/(marketing)/")({
  staticData: {
    seo: {
      kind: "page",
      crumb: "Home",
      sitemap: { priority: 0.5, changeFrequency: "monthly" },
      link: { title: "Home", description: "An example product." },
      head: {
        title: "Home — Example",
        description: "An example product.",
        image: { url: "/og/pricing.png" },
      },
    },
  },
  head: seo.head,
  component: () => <h1>Home</h1>,
});
