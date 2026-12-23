import { createFileRoute } from "@tanstack/react-router";
import { T } from "pagegraph/react";

import { seo } from "../seo";

export const Route = createFileRoute("/about")({
  staticData: {
    seo: {
      kind: "page",
      sitemap: { priority: 0.5, changeFrequency: "monthly" },
      head: { title: "About", description: "Who makes the example product." },
    },
  },
  head: seo.head,
  component: () => (
    <main>
      <h1>
        <T>About us</T>
      </h1>
    </main>
  ),
});
