/**
 * What the CLI relies on Bun for and has to ask Node to do: read `.env` files from the working
 * directory, and resolve the extensionless relative imports a TypeScript config may use. With
 * both in place a command behaves the same on either runtime.
 */
import { existsSync, statSync } from "node:fs";
import nodeModule from "node:module";

import { engines } from "../../package.json" with { type: "json" };

/** Bun's `.env` files, strongest first. `loadEnvFile` never replaces a variable already set. */
const envFiles = (mode: string): ReadonlyArray<string> => [
  `.env.${mode}.local`,
  ...(mode === "test" ? [] : [".env.local"]),
  `.env.${mode}`,
  ".env",
];

/** The files a relative import without an exact match may name. */
const candidates = (specifier: string): ReadonlyArray<string> => [
  ...[".ts", ".mts", ".js", ".mjs"].map((extension) => `${specifier}${extension}`),
  ...(/\.m?js$/.test(specifier) ? [specifier.replace(/js$/, "ts")] : []),
  `${specifier}/index.ts`,
  `${specifier}/index.js`,
];

const isMissing = (cause: unknown): boolean => {
  const code = (cause as NodeJS.ErrnoException | undefined)?.code;
  return code === "ERR_MODULE_NOT_FOUND" || code === "ERR_UNSUPPORTED_DIR_IMPORT";
};

export const prepareNode = (): void => {
  if (process.versions["bun"] !== undefined) return;
  if (nodeModule.registerHooks === undefined) {
    console.error(`✗ pagegraph needs Node ${engines.node}, or Bun; this is ${process.version}.`);
    process.exit(1);
  }
  for (const file of envFiles(process.env["NODE_ENV"] || "development")) {
    // A Python virtual environment is often a directory named `.env`.
    if (statSync(file, { throwIfNoEntry: false })?.isDirectory() === false)
      process.loadEnvFile(file);
  }
  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context);
      } catch (cause) {
        const parent = context.parentURL;
        if (
          !isMissing(cause) ||
          !/^\.\.?(\/|$)/.test(specifier) ||
          parent === undefined ||
          parent.includes("/node_modules/")
        )
          throw cause;
        const match = candidates(specifier)
          .map((candidate) => new URL(candidate, parent))
          .find((url) => existsSync(url));
        if (match === undefined) throw cause;
        return nextResolve(match.href, context);
      }
    },
  });
};
