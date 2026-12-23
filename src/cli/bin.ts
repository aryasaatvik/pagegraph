#!/usr/bin/env node
/**
 * The `pagegraph` bin.
 *
 * It runs on Node and on Bun. Effect and its Node platform layers, which Bun also implements,
 * are bundled into this entry, so the published binary is self-contained: it does not ask the
 * consumer to install Effect or resolve a different version from the consumer's tree.
 *
 * The library entries (`.`, `./react`, `./config`) stay Effect-free, so a
 * consumer that only declares SEO on routes never installs Effect. `./audit` and
 * `./claims` take the consumer's Effect; `./tanstack-start` and this CLI bundle their own.
 */
import { run } from "./main";
import { prepareNode } from "./node";

prepareNode();
run();
