import { createFileRoute, notFound } from "@tanstack/react-router";

import { blogSource } from "../../../lib/blog-source";
import { seoHead } from "../../../lib/seo";

export const Route = createFileRoute("/(marketing)/blog/$slug")({
  staticData: {
    seo: {
      kind: "article",
      titleTemplate: "%s | Example Blog",
      sitemap: { priority: 0.7, changeFrequency: "weekly" },
    },
  },
  loader: ({ params }) => {
    const page = blogSource
      .getPages()
      .find((candidate) => candidate.url === `/blog/${params.slug}`);
    if (page === undefined) throw notFound();
    return page.data;
  },
  head: (ctx) => (ctx.loaderData === undefined ? {} : seoHead(ctx, ctx.loaderData)),
  component: () => <h1>{Route.useLoaderData().title}</h1>,
});
