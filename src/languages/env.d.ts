interface ImportMetaEnv {
  /** Vite's flag, declared for programs that check this source without Vite's types. */
  SSR: boolean;
  /** The default language when `pagegraph({ languages })` is set, else `false`. */
  readonly PAGEGRAPH_LANGUAGE?: string | false;
}
