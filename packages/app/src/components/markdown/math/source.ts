import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes } from "mdast";
import { findMathSpan } from "./parser";

interface SourceRange {
  start: number;
  end: number;
}

const MATH_OPENER = /\$|\\[([]/;
const HTML_CODE = /<(?:code|pre)\b/i;
// An escaped bracket opens TeX, but unescaped brackets and angle autolinks
// can start Markdown links. Indented code can also follow list/quote markers.
const MARKDOWN_PROTECTION =
  /[`~]|(?<!\\)(?:\\\\)*\[|<(?:[a-z][a-z\d+.-]*:|[^\s<>]*@)|^[\d.+*> -]*(?: {4}|\t)/im;
const TOKEN_PREFIX = "PASEOMATHTOKEN";
const TOKEN_PATTERN = /PASEOMATHTOKEN\d+END/g;
const UNCHANGED = (value: string) => value;

function collectProtectedRanges(source: string): SourceRange[] {
  const hasHtmlCode = HTML_CODE.test(source);
  if (!hasHtmlCode && !MARKDOWN_PROTECTION.test(source)) return [];
  const protectedRanges: SourceRange[] = [];
  function protect(node: Nodes) {
    if (["code", "inlineCode", "link", "image", "definition"].includes(node.type)) {
      if (node.position) {
        protectedRanges.push({
          start: node.position.start.offset!,
          end: node.position.end.offset!,
        });
      }
    } else if ("children" in node) node.children.forEach(protect);
  }
  // HTML wrappers are expanded later. Keep their Markdown code visible here,
  // matching normalizeMarkdownHtml, so literal TeX never gets normalized first.
  protect(
    fromMarkdown(source, {
      extensions: [{ disable: { null: ["htmlFlow", "htmlText"] } }],
    }),
  );
  if (hasHtmlCode) {
    for (const match of source.matchAll(/<(code|pre)\b[^>]*>[\s\S]*?<\/\1\s*>/gi)) {
      protectedRanges.push({ start: match.index, end: match.index + match[0].length });
    }
    protectedRanges.sort((a, b) => a.start - b.start);
  }
  return protectedRanges;
}

function* mathSpans(source: string, streaming: boolean, limit = source.length) {
  const protectedRanges = collectProtectedRanges(source);
  let rangeIndex = 0;
  for (let start = 0; start < limit; start++) {
    while (protectedRanges[rangeIndex]?.end <= start) rangeIndex++;
    const protectedRange = protectedRanges[rangeIndex];
    if (protectedRange && protectedRange.start <= start) {
      start = protectedRange.end - 1;
      continue;
    }
    if (source[start] !== "$" && source[start] !== "\\") continue;
    const span = findMathSpan(source, start, streaming);
    if (!span) continue;
    yield { start, span };
    start = span.end - 1;
  }
}

/** Keep TeX opaque to HTML, image, entity and file-link source adaptation. */
export function prepareMathSource(source: string, streaming = false) {
  const spans: SourceRange[] = [];
  if (!MATH_OPENER.test(source)) return { source, spans, restore: UNCHANGED };

  let prefix = TOKEN_PREFIX;
  while (source.includes(prefix)) prefix += "X";
  const replacements = new Map<string, string>();
  let masked = "";
  let copied = 0;
  for (const { start, span } of mathSpans(source, streaming)) {
    const raw = source.slice(start, span.end);
    let normalized = raw;
    if (!span.complete) normalized = raw.replace(/[\\`*_[\]$]/g, "\\$&");
    else if (raw.startsWith(String.raw`\(`)) normalized = `$${raw.slice(2, -2)}$`;
    else if (raw.startsWith(String.raw`\[`)) normalized = `$$${raw.slice(2, -2)}$$`;
    const token = `${prefix}${replacements.size}END`;
    masked += source.slice(copied, start) + token;
    replacements.set(token, normalized);
    spans.push({ start, end: span.end });
    copied = span.end;
  }
  if (spans.length === 0) return { source, spans, restore: UNCHANGED };
  masked += source.slice(copied);
  const tokenPattern =
    prefix === TOKEN_PREFIX ? TOKEN_PATTERN : new RegExp(`${prefix}\\d+END`, "g");
  return {
    source: masked,
    spans,
    restore(value: string) {
      // A single scan avoids copying the whole message once per formula. Keep a
      // callback: a string replacement would interpret $$ and $& inside TeX.
      return value.replaceAll(tokenPattern, (token) => replacements.get(token) ?? token);
    },
  };
}

/** A streaming text view must never start or end halfway through a display formula. */
export function protectMathStreamingBoundary(source: string, boundary: number): number {
  if (boundary <= 0) return 0;
  if (!MATH_OPENER.test(source)) return boundary;
  for (const { start, span } of mathSpans(source, true, boundary)) {
    if (boundary < span.end) return source.lastIndexOf("\n", start - 1) + 1;
  }
  return boundary;
}
