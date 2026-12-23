import { afterEach, describe, expect, it, vi } from "vitest";

import { messageText, Plural, Var } from "../../src/react";

const copy = (
  <>
    Hi, <Var name="name">Ada</Var>
  </>
).props.children;
const icons = (
  <em>
    <Plural name="n" value={2} one="# icon" other="# icons" />
  </em>
);

afterEach(() => void vi.unstubAllEnvs());

describe("messageText with runtime values", () => {
  it.each([true, false])("tells a single-language app what to do (server: %s)", (server) => {
    vi.stubEnv("SSR", server);
    for (const node of [copy, icons])
      expect(() => messageText(node)).toThrow(
        "messageText() reads <Var> and <Plural> only with pagegraph({ languages }). Set languages",
      );
  });

  it.each([true, false])("reads them when languages are set (server: %s)", (server) => {
    vi.stubEnv("SSR", server);
    vi.stubEnv("PAGEGRAPH_LANGUAGE", "en");
    expect(messageText(copy)).toBe("Hi, Ada");
    expect(messageText(icons)).toBe("2 icons");
  });
});
