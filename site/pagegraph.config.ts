import { defineSeoConfig } from "pagegraph/config";
import { tanstackStartGraph } from "pagegraph/tanstack-start";

// The CLI resolves Vite plugins in this process. Keep Router writes out of src/.
process.env.PAGEGRAPH_SITE_CHECK = "1";

export default defineSeoConfig({
  loadGraph: tanstackStartGraph({ root: import.meta.dirname }),
});
