import { createSeo } from "pagegraph/react";

export const seo = createSeo({
  origin: "https://example.com",
  site: {
    name: "Fixture",
    logo: "/logo.png",
    publisherLogo: "/logo.png",
    defaultImage: "/og.png",
    defaultAuthor: { name: "Fixture" },
  },
  organization: { description: "A fixture.", sameAs: [] },
});
