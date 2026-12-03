import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTable } from "micromark-extension-gfm-table";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import type { Nodes } from "mdast";
import { protectMathStreamingBoundary } from "./math/source";

// A later definition can resolve even a currently plain-text shortcut reference.
// Keep its entire containing block, and all definitions, in the shared tail.
// HTML normalization likewise needs the complete enclosing source.
function needsDocumentContext(node: Nodes): boolean {
  if (node.type === "html" || node.type === "definition") return true;
  if (node.type === "linkReference" || node.type === "imageReference") return true;
  if (node.type === "text" && node.value.includes("[")) return true;
  return "children" in node && node.children.some(needsDocumentContext);
}

function containsTable(node: Nodes): boolean {
  return node.type === "table" || ("children" in node && node.children.some(containsTable));
}

const BLOCK_PARSE_OPTIONS = {
  extensions: [gfmTable()],
  mdastExtensions: [gfmTableFromMarkdown()],
};

/** The last parsed block and unfinished line are mutable; earlier blocks are closed. */
function parseClosedBlocks(source: string) {
  if (!source) return { boundary: 0, checkpoint: 0, hasTable: false };
  const tree = fromMarkdown(source, BLOCK_PARSE_OPTIONS);
  let boundary = 0;
  let checkpoint = 0;
  let hasTable = false;
  for (let index = 0; index < tree.children.length - 1; index++) {
    const block = tree.children[index];
    if (needsDocumentContext(block)) break;
    hasTable ||= containsTable(block);
    // mdast starts some nodes after their indentation; the next parser needs it too.
    const nextStart = tree.children[index + 1].position!.start.offset!;
    boundary = source.lastIndexOf("\n", nextStart - 1) + 1;
    // Without a blank line, preceding containers can still affect how
    // indentation is tokenized. Standalone headings and rules end the block.
    if (
      followsBlankLine(source, boundary) ||
      ((block.type === "heading" || block.type === "thematicBreak") &&
        source.charCodeAt(boundary) !== 0xfeff)
    ) {
      checkpoint = boundary;
    }
  }
  return { boundary, checkpoint, hasTable };
}

function followsBlankLine(source: string, boundary: number): boolean {
  if (boundary <= 1 || source.charCodeAt(boundary) === 0xfeff) return false;
  const precedingLine = source.lastIndexOf("\n", boundary - 2) + 1;
  return /^[\t \r]*$/.test(source.slice(precedingLine, boundary - 1));
}

/** The cache belongs to one streaming reply and retains one prefix, regardless of its length. */
export function createStreamingMarkdownBoundary() {
  let previousLines = "";
  let boundary = 0;
  let blockCheckpoint = 0;
  let mathCheckpoint = 0;
  let tableSinceMathCheckpoint = false;
  let unusualLineOffsets = false;
  return (completeLines: string) => {
    if (completeLines === previousLines) return boundary;
    // A rewrite, a new reference/definition, or HTML may change earlier block
    // interpretation. Compare complete lines so a partial marker is checked
    // when its line finishes.
    const isAppend = completeLines.startsWith(previousLines);
    const added = isAppend ? completeLines.slice(previousLines.length) : completeLines;
    // mdast offsets skip the initial BOM and treat bare CR as a line break.
    // Keep those inputs on the full-source path used by the LF-based splitter.
    unusualLineOffsets =
      (isAppend && unusualLineOffsets) ||
      completeLines.charCodeAt(0) === 0xfeff ||
      /\r(?!\n)/.test(added);
    const canResume = blockCheckpoint > 0 && isAppend && !unusualLineOffsets && !/[[<]/.test(added);
    const blockStart = canResume ? blockCheckpoint : 0;
    const mathStart = canResume ? mathCheckpoint : 0;
    const blocks = parseClosedBlocks(completeLines.slice(blockStart));
    blockCheckpoint = blockStart + blocks.checkpoint;
    const closedBlockEnd = blockStart + blocks.boundary;
    boundary =
      mathStart +
      protectMathStreamingBoundary(completeLines.slice(mathStart), closedBlockEnd - mathStart);
    tableSinceMathCheckpoint = (canResume && tableSinceMathCheckpoint) || blocks.hasTable;
    // Math protection parses without GFM tables or HTML. Advance its own
    // checkpoint only at a blank seam outside an open or crossing formula.
    mathCheckpoint =
      boundary === closedBlockEnd &&
      boundary === blockCheckpoint &&
      !tableSinceMathCheckpoint &&
      followsBlankLine(completeLines, boundary)
        ? boundary
        : mathStart;
    previousLines = completeLines;
    return boundary;
  };
}

export function splitStreamingMarkdown(
  text: string,
  streaming: boolean,
  findBoundary?: (completeLines: string) => number,
) {
  if (!streaming) return { head: text, tail: "" };
  const completeLines = text.slice(0, text.lastIndexOf("\n") + 1);
  const boundary = findBoundary
    ? findBoundary(completeLines)
    : protectMathStreamingBoundary(completeLines, parseClosedBlocks(completeLines).boundary);
  return { head: text.slice(0, boundary), tail: text.slice(boundary) };
}
