const VOID_TAGS = new Set([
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

interface TagToken {
  kind: "open" | "close" | "self";
  tagName: string;
  start: number;
  end: number;
}

const STRUCTURAL_TAGS = new Set([
  "div",
  "section",
  "article",
  "aside",
  "main",
  "header",
  "footer",
  "nav",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "colgroup",
  "caption",
]);

export interface HtmlShellExtraction {
  prefix: string;
  inner: string;
  suffix: string;
  depth: number;
}

function isWhitespace(char: string): boolean {
  return /\s/.test(char);
}

function trimLeftIndex(text: string, from: number, to: number): number {
  let cursor = from;
  while (cursor < to && isWhitespace(text[cursor])) {
    cursor += 1;
  }
  return cursor;
}

function trimRightIndex(text: string, from: number, to: number): number {
  let cursor = to;
  while (cursor > from && isWhitespace(text[cursor - 1])) {
    cursor -= 1;
  }
  return cursor;
}

function parseTagsInRange(text: string, start: number, end: number): TagToken[] {
  const tokens: TagToken[] = [];
  const regex = /<\/?([A-Za-z][A-Za-z0-9:-]*)(?:\s[^<>]*?)?>/g;
  regex.lastIndex = start;
  let match = regex.exec(text);
  while (match && match.index < end) {
    const fullTag = match[0];
    const tagName = match[1].toLowerCase();
    const isClosing = fullTag.startsWith("</");
    const isSelf = fullTag.endsWith("/>") || VOID_TAGS.has(tagName);
    tokens.push({
      kind: isSelf ? "self" : isClosing ? "close" : "open",
      tagName,
      start: match.index,
      end: match.index + fullTag.length,
    });
    match = regex.exec(text);
  }
  return tokens;
}

function tagBalance(tokens: TagToken[], tagName: string): number {
  let balance = 0;
  for (const token of tokens) {
    if (token.tagName !== tagName || token.kind === "self") {
      continue;
    }
    if (token.kind === "open") {
      balance += 1;
    } else {
      balance -= 1;
    }
  }
  return balance;
}

function findOutermostMatchingClose(tokens: TagToken[]): TagToken | null {
  if (tokens.length === 0) {
    return null;
  }
  const first = tokens[0];
  if (first.kind !== "open") {
    return null;
  }

  const stack: string[] = [];
  for (const token of tokens) {
    if (token.kind === "self") {
      continue;
    }
    if (token.kind === "open") {
      stack.push(token.tagName);
      continue;
    }
    const expected = stack.pop();
    if (expected !== token.tagName) {
      return null;
    }
    if (stack.length === 0) {
      return token;
    }
  }
  return null;
}

function peelLeadingUnmatchedStructuralOpen(
  text: string,
  start: number,
  end: number,
): { nextStart: number; peeled: boolean } {
  const lead = trimLeftIndex(text, start, end);
  if (lead >= end) {
    return { nextStart: start, peeled: false };
  }

  const opened = /^<([A-Za-z][A-Za-z0-9:-]*)(?:\s[^<>]*?)?>/.exec(text.slice(lead, end));
  if (!opened || opened[0].startsWith("</")) {
    return { nextStart: start, peeled: false };
  }

  const tagName = opened[1].toLowerCase();
  if (!STRUCTURAL_TAGS.has(tagName) || opened[0].endsWith("/>") || VOID_TAGS.has(tagName)) {
    return { nextStart: start, peeled: false };
  }

  const tokens = parseTagsInRange(text, lead, end);
  if (tagBalance(tokens, tagName) <= 0) {
    return { nextStart: start, peeled: false };
  }

  return {
    nextStart: lead + opened[0].length,
    peeled: true,
  };
}

function peelTrailingUnmatchedStructuralClose(
  text: string,
  start: number,
  end: number,
): { nextEnd: number; peeled: boolean } {
  const trail = trimRightIndex(text, start, end);
  if (trail <= start) {
    return { nextEnd: end, peeled: false };
  }

  const segment = text.slice(start, trail);
  const closed = /<\/([A-Za-z][A-Za-z0-9:-]*)>\s*$/.exec(segment);
  if (!closed) {
    return { nextEnd: end, peeled: false };
  }
  const tagName = closed[1].toLowerCase();
  if (!STRUCTURAL_TAGS.has(tagName)) {
    return { nextEnd: end, peeled: false };
  }

  const tokens = parseTagsInRange(text, start, trail);
  if (tagBalance(tokens, tagName) >= 0) {
    return { nextEnd: end, peeled: false };
  }

  return {
    nextEnd: start + closed.index,
    peeled: true,
  };
}

function peelOneLayer(
  text: string,
  start: number,
  end: number,
): { nextStart: number; nextEnd: number } | null {
  const lead = trimLeftIndex(text, start, end);
  const trail = trimRightIndex(text, start, end);
  if (lead >= trail) {
    return null;
  }

  const tokens = parseTagsInRange(text, lead, trail);
  if (tokens.length === 0) {
    return null;
  }
  const first = tokens[0];
  if (first.kind !== "open" || first.start !== lead) {
    return null;
  }
  const match = findOutermostMatchingClose(tokens);
  if (!match) {
    return null;
  }
  if (match.end !== trail) {
    return null;
  }
  if (first.end >= match.start) {
    return null;
  }
  return {
    nextStart: first.end,
    nextEnd: match.start,
  };
}

export function extractOuterHtmlShell(chunkText: string): HtmlShellExtraction {
  let start = 0;
  let end = chunkText.length;
  let depth = 0;

  while (true) {
    const leading = peelLeadingUnmatchedStructuralOpen(chunkText, start, end);
    if (leading.peeled) {
      start = leading.nextStart;
      continue;
    }

    const trailing = peelTrailingUnmatchedStructuralClose(chunkText, start, end);
    if (trailing.peeled) {
      end = trailing.nextEnd;
      continue;
    }
    break;
  }

  while (true) {
    const peeled = peelOneLayer(chunkText, start, end);
    if (!peeled) {
      break;
    }
    start = peeled.nextStart;
    end = peeled.nextEnd;
    depth += 1;
  }

  return {
    prefix: chunkText.slice(0, start),
    inner: chunkText.slice(start, end),
    suffix: chunkText.slice(end),
    depth,
  };
}

export function reapplyOuterHtmlShell(shell: HtmlShellExtraction, innerText: string): string {
  return `${shell.prefix}${innerText}${shell.suffix}`;
}
