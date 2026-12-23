import { createSeo } from "pagegraph/react";

export const seo = createSeo({
  origin: "https://example.com",
  site: {
    name: "Example",
    logo: "/logo.png",
    publisherLogo: "/logo.png",
    defaultImage: "/og.png",
    defaultAuthor: { name: "Example" },
  },
  organization: { description: "An example product.", sameAs: [] },
});
