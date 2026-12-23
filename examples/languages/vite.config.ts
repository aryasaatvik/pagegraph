import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { pagegraph } from "pagegraph/tanstack-start";
import { defineConfig } from "vite";

const graph = pagegraph({
  origin: "https://example.com",
  languages: {
    default: "en",
    es: { status: "draft", pages: ["/pricing", "/features"] },
  },
});

export default defineConfig({
  plugins: [
    tanstackStart({
      server: { entry: "./server.ts" },
      // The build renders each translated page once in English to read its copy.
      prerender: { enabled: true, autoStaticPathsDiscovery: false, crawlLinks: false },
      pages: graph.prerenderPages,
    }),
    graph,
    react(),
  ],
});
