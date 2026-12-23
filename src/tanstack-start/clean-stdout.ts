/**
 * Vite and its plugins write progress to stdout. The CLI reserves stdout for the
 * data plane, so redirect it to stderr for the duration of the load.
 *
 * Both the stream method and `console.log`/`info` are swapped: under Bun,
 * `console.log` writes to fd 1 natively rather than going through
 * `process.stdout.write`, so the stream swap alone would miss a plugin that
 * logs through the console.
 */
export const withCleanStdout = async <A>(run: () => Promise<A>): Promise<A> => {
  const originalWrite = process.stdout.write.bind(process.stdout);
  const originalLog = console.log;
  const originalInfo = console.info;
  process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
  console.log = (...args: Array<unknown>) => console.error(...args);
  console.info = (...args: Array<unknown>) => console.error(...args);
  try {
    return await run();
  } finally {
    process.stdout.write = originalWrite;
    console.log = originalLog;
    console.info = originalInfo;
  }
};
