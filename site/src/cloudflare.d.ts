declare module "cloudflare:workers" {
  /** The bindings `cloudflare.config.ts` declares. The build's prerender Worker has no assets. */
  export const env: {
    readonly ASSETS?: { fetch(request: Request): Promise<Response> };
  };
}
