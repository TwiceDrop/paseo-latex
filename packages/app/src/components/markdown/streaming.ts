import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTable } from "micromark-extension-gfm-table";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import type { Nodes, Root } from "mdast";
import { protectMathStreamingBoundary } from "./math/source";

export {
  createStreamingMarkdownStabilizer,
  PENDING_MARKDOWN_LINK,
  stabilizeStreamingMarkdown,
} from "./streaming-stabilize";

export type StreamingMarkdownParser = (completeLines: string) => Root;

/** The closed prefix is split into parts that can stay mounted as the tail grows. */
export interface StreamingMarkdownSplit {
  head: string[];
  tail: string;
}

const HEAD_PART_LENGTH = 2000;

function needsDocumentContext(node: Nodes): boolean {
  return node.type === "html" || ("children" in node && node.children.some(needsDocumentContext));
}

function hasDefinition(node: Nodes): boolean {
  return node.type === "definition" || ("children" in node && node.children.some(hasDefinition));
}

function containsTable(node: Nodes): boolean {
  return node.type === "table" || ("children" in node && node.children.some(containsTable));
}

const BLOCK_PARSE_OPTIONS = {
  extensions: [gfmTable()],
  mdastExtensions: [gfmTableFromMarkdown()],
};

const parseBlocks: StreamingMarkdownParser = (source) => fromMarkdown(source, BLOCK_PARSE_OPTIONS);

/** The last parsed block and unfinished line are mutable; earlier blocks are closed. */
function parseClosedBlocks(source: string, parse: StreamingMarkdownParser) {
  const tree = parse(source);
  // A newly completed definition can resolve a reference anywhere in the document.
  if (tree.children.some(hasDefinition)) {
    return { boundary: 0, checkpoint: 0, hasTable: false, definitions: true };
  }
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
  return { boundary, checkpoint, hasTable, definitions: false };
}

function followsBlankLine(source: string, boundary: number): boolean {
  if (boundary <= 1 || source.charCodeAt(boundary) === 0xfeff) return false;
  const precedingLine = source.lastIndexOf("\n", boundary - 2) + 1;
  return /^[\t \r]*$/.test(source.slice(precedingLine, boundary - 1));
}

/** The cache belongs to one streaming reply and retains one prefix, regardless of its length. */
function createStreamingMarkdownBoundary(parse: StreamingMarkdownParser) {
  let previousLines = "";
  let boundary = 0;
  let blockCheckpoint = 0;
  let mathCheckpoint = 0;
  let tableSinceMathCheckpoint = false;
  let unusualLineOffsets = false;
  let definitions = false;
  return (completeLines: string) => {
    if (completeLines === previousLines) return boundary;
    // A rewrite, a new reference/definition, or HTML may change earlier block
    // interpretation. Compare complete lines so a partial marker is checked
    // when its line finishes.
    const isAppend = completeLines.startsWith(previousLines);
    if (isAppend && definitions) {
      previousLines = completeLines;
      return 0;
    }
    const added = isAppend ? completeLines.slice(previousLines.length) : completeLines;
    // mdast offsets skip the initial BOM and treat bare CR as a line break.
    // Keep those inputs on the full-source path used by the LF-based splitter.
    unusualLineOffsets =
      (isAppend && unusualLineOffsets) ||
      completeLines.charCodeAt(0) === 0xfeff ||
      /\r(?!\n)/.test(added);
    // A definition may finish a label started on the previous line. HTML also
    // needs the enclosing source. In both cases start over at the document root.
    const canResume =
      blockCheckpoint > 0 && isAppend && !unusualLineOffsets && !/\]:|</.test(added);
    const blockStart = canResume ? blockCheckpoint : 0;
    const mathStart = canResume ? mathCheckpoint : 0;
    const blocks = parseClosedBlocks(completeLines.slice(blockStart), parse);
    definitions = blocks.definitions;
    previousLines = completeLines;
    if (definitions) {
      boundary = 0;
      return boundary;
    }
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
    return boundary;
  };
}

export function createStreamingMarkdownSplitter(
  parse: StreamingMarkdownParser = parseBlocks,
): (text: string) => StreamingMarkdownSplit {
  const findBoundary = createStreamingMarkdownBoundary(parse);
  let previous = "";
  let boundary = 0;
  let partStarts = [0];

  return (text) => {
    const next = findBoundary(text.slice(0, text.lastIndexOf("\n") + 1));
    if (!text.startsWith(previous)) {
      partStarts = [0];
      boundary = 0;
    }
    if (next < boundary) partStarts = partStarts.filter((start) => start === 0 || start < next);
    if (next > boundary && boundary - partStarts[partStarts.length - 1] >= HEAD_PART_LENGTH) {
      partStarts.push(boundary);
    }
    boundary = next;
    previous = text;

    if (boundary === 0) return { head: [], tail: text };
    return {
      head: partStarts.map((start, index) => text.slice(start, partStarts[index + 1] ?? boundary)),
      tail: text.slice(boundary),
    };
  };
}
