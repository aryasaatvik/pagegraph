import { describe, expect, it } from "vitest";

import { acceptedFormats, varyOnAccept } from "../../src/tanstack-start/negotiate";

const html = ["html"];
const markdown = ["markdown"];
const htmlFirst = ["html", "markdown"];
const markdownFirst = ["markdown", "html"];

describe("Accept negotiation", () => {
  it.each([
    ["no header", null, html],
    ["an empty header", " ", html],
    ["anything", "*/*", htmlFirst],
    ["any text", "text/*", htmlFirst],
    [
      "Chrome",
      "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      htmlFirst,
    ],
    ["only Markdown", "text/markdown", markdown],
    ["only HTML", "text/html", html],
    ["Markdown or anything", "text/markdown, */*", markdownFirst],
    ["an agent that weighs them equally", "text/markdown, text/html, */*", markdownFirst],
    ["Markdown preferred", "text/html;q=0.7, text/markdown;q=0.9", markdownFirst],
    ["HTML preferred", "text/markdown;q=0.5, text/html", htmlFirst],
    ["HTML refused despite a wildcard", "text/html;q=0, */*", markdown],
    ["Markdown refused despite a wildcard", "text/markdown;q=0, */*;q=0.1", html],
    ["the narrower wildcard first", "text/*;q=0.2, */*;q=0.9, text/html;q=0.5", htmlFirst],
    [
      "parameters, spacing and case",
      "TEXT/Markdown; charset=utf-8 ; Q = 0.9, text/html;q=0.1",
      ["markdown", "html"],
    ],
    ["an unreadable weight", "text/html;q=high", html],
    ["neither", "application/json, image/*", []],
    ["everything refused", "*/*;q=0", []],
  ])("%s", (_name, accept, expected) => {
    expect(acceptedFormats(accept)).toEqual(expected);
  });

  it.each([
    [undefined, "Accept"],
    ["Cookie", "Cookie, Accept"],
    ["Cookie, accept", "Cookie, accept"],
    ["Accept-Language", "Accept-Language, Accept"],
    ["*", "*"],
  ])("adds Accept to a Vary of %s", (existing, expected) => {
    const headers = new Headers(existing === undefined ? {} : { vary: existing });
    varyOnAccept(headers);
    expect(headers.get("vary")).toBe(expected);
  });
});
