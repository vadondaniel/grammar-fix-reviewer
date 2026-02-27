import type { TokenizedParagraph } from "../types";

const VOID_HTML_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const NON_SPLIT_CONTEXT_TAGS = new Set([
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "colgroup",
  "caption",
]);

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

export function normalizeForCompare(text: string): string {
  return normalizeLineEndings(text)
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'");
}

export function splitParagraphs(text: string): string[] {
  const normalized = normalizeLineEndings(text);
  const lines = normalized.split("\n");
  const paragraphs: string[] = [];
  let current: string[] = [];
  let nonSplitDepth = 0;

  const flushCurrent = () => {
    const joined = current.join("\n").trim();
    if (joined.length > 0) {
      paragraphs.push(joined);
    }
    current = [];
  };

  const updateNonSplitDepth = (line: string) => {
    const tagRegex = /<\/?([A-Za-z][A-Za-z0-9:-]*)(?:\s[^<>]*?)?>/g;
    let match: RegExpExecArray | null = tagRegex.exec(line);
    while (match) {
      const fullTag = match[0];
      const tagName = match[1].toLowerCase();
      const isClosing = fullTag.startsWith("</");
      const isSelfClosing = fullTag.endsWith("/>") || VOID_HTML_ELEMENTS.has(tagName);
      if (!isSelfClosing && NON_SPLIT_CONTEXT_TAGS.has(tagName)) {
        nonSplitDepth = isClosing ? Math.max(0, nonSplitDepth - 1) : nonSplitDepth + 1;
      }
      match = tagRegex.exec(line);
    }
  };

  lines.forEach((line) => {
    const isBlankLine = line.trim().length === 0;
    if (isBlankLine && nonSplitDepth === 0) {
      flushCurrent();
      return;
    }

    current.push(line);
    updateNonSplitDepth(line);
  });

  flushCurrent();
  return paragraphs;
}

function isWordChar(char: string): boolean {
  return /[A-Za-z0-9]/.test(char);
}

function isLikelyOpeningContext(previousChar: string, previousNonSpace: string): boolean {
  if (previousChar.length === 0) {
    return true;
  }
  if (/\s/.test(previousChar)) {
    return true;
  }
  if (/[(\[{<>]/.test(previousChar)) {
    return true;
  }
  return /[.!?;:,\-–—]/.test(previousNonSpace);
}

function isLikelyClosingContext(nextChar: string): boolean {
  if (nextChar.length === 0) {
    return true;
  }
  if (/\s/.test(nextChar)) {
    return true;
  }
  if (/[)\]}><]/.test(nextChar)) {
    return true;
  }
  return /[.!?;:,]/.test(nextChar);
}

function normalizeQuotesToCurlySegment(text: string): string {
  let result = "";
  let previousNonSpace = "";
  let doubleQuoteDepth = 0;
  let inHtmlTag = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const previous = text[i - 1] ?? "";
    const next = text[i + 1] ?? "";

    if (char === "<") {
      inHtmlTag = true;
      result += char;
      continue;
    }

    if (inHtmlTag) {
      result += char;
      if (char === ">") {
        inHtmlTag = false;
        previousNonSpace = ">";
      }
      continue;
    }

    if (char === '"' || char === "“" || char === "”") {
      let runEnd = i + 1;
      while (runEnd < text.length) {
        const runChar = text[runEnd];
        if (runChar !== '"' && runChar !== "“" && runChar !== "”") {
          break;
        }
        runEnd += 1;
      }

      const runLength = runEnd - i;
      const nextChar = text[runEnd] ?? "";
      const openingByPrev = isLikelyOpeningContext(previous, previousNonSpace);
      const closingByNext = isLikelyClosingContext(nextChar);
      let converted: "“" | "”";

      if (openingByPrev && !closingByNext) {
        converted = "“";
      } else if (!openingByPrev && closingByNext) {
        converted = "”";
      } else {
        converted = doubleQuoteDepth > 0 ? "”" : "“";
      }

      result += converted.repeat(runLength);
      if (converted === "“") {
        doubleQuoteDepth += runLength;
      } else {
        doubleQuoteDepth = Math.max(0, doubleQuoteDepth - runLength);
      }
      previousNonSpace = converted;
      i = runEnd - 1;
      continue;
    }

    if (char === "'" || char === "‘" || char === "’") {
      if (isWordChar(previous) && isWordChar(next)) {
        result += "’";
        previousNonSpace = "’";
        continue;
      }
      const isOpening: boolean = isLikelyOpeningContext(previous, previousNonSpace);
      const converted: string = isOpening ? "‘" : "’";
      result += converted;
      previousNonSpace = converted;
      continue;
    }

    result += char;
    if (!/\s/.test(char)) {
      previousNonSpace = char;
    }
  }

  return result;
}

export function normalizeQuotesToCurly(text: string): string {
  const parts = text.split(/(\n\s*\n+)/);
  return parts
    .map((part) => {
      if (/^\n\s*\n+$/.test(part)) {
        return part;
      }
      return normalizeQuotesToCurlySegment(part);
    })
    .join("");
}

export function shouldEnableSmartQuotes(text: string): boolean {
  const curlyCount = (text.match(/[“”‘’]/g) ?? []).length;
  const straightCount = (text.match(/["']/g) ?? []).length;
  return curlyCount > straightCount;
}

export function tokenizeWithOffsets(paragraph: string): TokenizedParagraph {
  const regex = /(\s+|[A-Za-z0-9_]+|[^\w\s])/g;
  const tokens: string[] = [];
  const offsets: Array<{ start: number; end: number }> = [];
  let match: RegExpExecArray | null = regex.exec(paragraph);

  while (match) {
    const value = match[0];
    tokens.push(value);
    offsets.push({
      start: match.index,
      end: match.index + value.length,
    });
    match = regex.exec(paragraph);
  }

  return { tokens, offsets };
}

export function isWhitespaceOnly(value: string): boolean {
  return value.trim().length === 0;
}
