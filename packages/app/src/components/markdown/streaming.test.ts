import { readFileSync } from "node:fs";
import { fromMarkdown } from "mdast-util-from-markdown";
import { describe, expect, it, vi } from "vitest";
import { createStreamingMarkdownBoundary, splitStreamingMarkdown } from "./streaming";

vi.mock("mdast-util-from-markdown", { spy: true });

describe("native streaming Markdown", () => {
  it("keeps completed messages together for selection", () => {
    const text = "First.\n\nSecond.\n\nThird.";
    expect(splitStreamingMarkdown(text, false)).toEqual({ head: text, tail: "" });
  });
  it("commits earlier blocks only after the following source line is complete", () => {
    expect(splitStreamingMarkdown("First.\n\nSecond", true).head).toBe("");
    expect(splitStreamingMarkdown("First.\n\nSecond\n", true)).toEqual({
      head: "First.\n\n",
      tail: "Second\n",
    });
  });
  it.each([
    "- one\n\n- two\n",
    "> first\n> second\n",
    "Title\n---\n",
    "```mermaid\ngraph LR\nA --> B\n```\n",
    "- one\n  - nested\n\n    paragraph\n",
    "    indented code\n\n    still code\n",
    "| A | B |\n| --- | --- |\n| x | y |\n",
    "```ts\nconst value = 1;\n```\n",
    "<div>\nbody\n\nmore\n</div>\n",
    "[label]\n\n[label]: /target\n",
    "[label]: /target\n\n[label]\n",
  ])("keeps an unfinished construct together: %s", (block) => {
    const prefix = "Introduction.\n\n";
    const source = prefix + block;
    const split = splitStreamingMarkdown(source, true);
    expect(split.head.length).toBeLessThanOrEqual(prefix.length);
    expect(split.head + split.tail).toBe(source);
    let previous = 0;
    for (let end = 0; end <= source.length; end++) {
      const prefixSplit = splitStreamingMarkdown(source.slice(0, end), true);
      expect(prefixSplit.head.length, `prefix ${end} of ${source}`).toBeGreaterThanOrEqual(
        previous,
      );
      previous = prefixSplit.head.length;
    }
  });
  it("preserves the indentation that controls fence content and list continuation", () => {
    for (const tail of ["   ```ts\n   const n = 1;\n", "   - first\n     continued\n"]) {
      expect(splitStreamingMarkdown(`Intro.\n\n${tail}`, true)).toEqual({
        head: "Intro.\n\n",
        tail,
      });
    }
  });
  it("keeps unresolved references and HTML in the tail even after later blocks", () => {
    for (const block of ["[label]", "[label]: /target", "<div>body</div>"]) {
      expect(splitStreamingMarkdown(`Intro.\n\n${block}\n\nNext.\n\nEnd.\n`, true).head).toBe(
        "Intro.\n\n",
      );
    }
  });

  it.each([
    [
      "the long mixed fixture",
      readFileSync(new URL("./streaming.fixture.md", import.meta.url), "utf8"),
    ],
    [
      "lists, blockquotes and setext",
      "Intro.\n\n  - Item\n\n    a paragraph\n\n> quote\n> more\n\nSetext\n---\n\nFinal.\n",
    ],
    [
      "fences, inline paths and links",
      "Intro.\n\n```ts\nconst a = '||';\nconst b = '$x$';\n```\n\nOpen `src/a.ts` or [docs](https://example.test).\n\nFollowing.\n\nFinal.\n",
    ],
    [
      "gfm and inline code contexts",
      "Intro.\n\n| A | B |\n| --- | --- |\n| ` | z |\nText $y$`\n\n    $code$\n\nFinal.\n",
    ],
    [
      "late definitions",
      "Intro.\n\nPrior text.\n\n[label]\n\nMiddle.\n\n[label]:\n /somewhere\n\nFinal.\n",
    ],
    [
      "HTML wrappers",
      "Intro.\n\nPrior text.\n\n<details>\n<summary>Details</summary>\n\n```tex\n$x$\n```\n\n</details>\n\nFinal.\n",
    ],
    [
      "multiline TeX",
      "Intro.\n\nBefore.\n\n$$\na &= b\n\nc &= d\n$$\n\nMiddle.\n\n\\[\ne = f\n\nf = g\n\\]\n\nFinal.\n",
    ],
    [
      "multiline TeX inside a container",
      "Intro.\n\n- One item\n  $$\n  a = b\n\nc = d\n$$\n\nAfter.\n\nFinal.\n",
    ],
    ["CRLF and partial final line", "Intro.\r\n\r\n  - Item\r\n\r\nFollow-up.\r\n\r\nFinal"],
    ["mixed CR and LF", "Intro.\n\n    inside\r# Next\n\nMore.\n\nFinal.\n"],
    ["indented code after an empty quote", ">  \n\t$x$\n    inner $a$\n"],
    [
      "a BOM and HTML after a paragraph",
      "\uFEFF## Intro\n[title](/repo/path)\n</details>\n```js\n",
    ],
    ["a BOM inside the mutable suffix", "# Intro\n\n\uFEFF## Still prose\n\nMiddle.\n\nFinal.\n"],
  ])("matches full parsing with line-by-line updates for %s", (_name, source) => {
    const findBoundary = createStreamingMarkdownBoundary();
    let prefix = "";
    for (const line of source.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
      prefix += line;
      expect(splitStreamingMarkdown(prefix, true, findBoundary)).toEqual(
        splitStreamingMarkdown(prefix, true),
      );
    }
  });

  it("only parses the mutable suffix when new lines follow a reusable boundary", () => {
    const findBoundary = createStreamingMarkdownBoundary();
    const parse = vi.mocked(fromMarkdown);
    const head = "First paragraph.\n\n```js\nconst value = 2;\n```\n\n";
    const tail = "End.\n";
    expect(splitStreamingMarkdown(head + tail, true, findBoundary).head).toBe(head);
    parse.mockClear();
    const append = "\nNext.\n";
    expect(splitStreamingMarkdown(head + tail + append, true, findBoundary).head).toBe(
      head + tail + "\n",
    );
    expect(parse.mock.calls.map(([source]) => source)).toEqual([tail + append]);
    parse.mockClear();
    splitStreamingMarkdown(head + tail + append + "partial", true, findBoundary);
    expect(parse).not.toHaveBeenCalled();
  });

  it.each([
    ["## First\n## Second\n", "## Third\n"],
    ["| A | B |\n| --- | --- |\n| a | b |\n\nSecond.\n\n", "Third.\n"],
  ])("reuses closed Markdown blocks independently of math protection", (initial, append) => {
    const findBoundary = createStreamingMarkdownBoundary();
    const parse = vi.mocked(fromMarkdown);
    const { tail } = splitStreamingMarkdown(initial, true, findBoundary);
    parse.mockClear();
    const incremental = splitStreamingMarkdown(initial + append, true, findBoundary);
    expect(parse.mock.calls.map(([source]) => source)).toEqual([tail + append]);
    expect(incremental).toEqual(splitStreamingMarkdown(initial + append, true));
  });

  it.each(["[label]: /target\n", "<details>\n"])(
    "falls back to the full source when document context is added: %s",
    (append) => {
      const findBoundary = createStreamingMarkdownBoundary();
      const parse = vi.mocked(fromMarkdown);
      const initial = "First paragraph.\n\nSecond.\n\n";
      splitStreamingMarkdown(initial, true, findBoundary);
      parse.mockClear();
      const source = initial + append;
      const incremental = splitStreamingMarkdown(source, true, findBoundary);
      expect(parse.mock.calls[0]?.[0]).toBe(source);
      expect(incremental).toEqual(splitStreamingMarkdown(source, true));
    },
  );

  it("reuses the same splitter safely after a replacement, rewind or restart", () => {
    const findBoundary = createStreamingMarkdownBoundary();
    const initial = "First paragraph.\n\nSecond.\n\nThird.\n";
    for (const source of [initial, "Edited.\n\nSecond.\n\n", "Edited.\n", "", initial]) {
      expect(splitStreamingMarkdown(source, true, findBoundary)).toEqual(
        splitStreamingMarkdown(source, true),
      );
    }
  });
  it("never retreats or loses source across every prefix of mixed Markdown", () => {
    const fixture = readFileSync(new URL("./streaming.fixture.md", import.meta.url), "utf8");
    let previous = 0;
    for (let end = 0; end <= fixture.length; end++) {
      const text = fixture.slice(0, end);
      const { head, tail } = splitStreamingMarkdown(text, true);
      expect(head.length, `prefix ${end}`).toBeGreaterThanOrEqual(previous);
      expect(head + tail).toBe(text);
      previous = head.length;
    }
    expect(previous).toBeGreaterThan(1000);
  }, 15000);
});
