export interface HtmlValidationResult {
  ok: boolean;
  reason?: string;
}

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

const STRUCTURAL_TAGS = new Set([
  "html",
  "body",
  "main",
  "header",
  "footer",
  "nav",
  "section",
  "article",
  "aside",
  "div",
  "p",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "colgroup",
  "caption",
  "figure",
  "figcaption",
  "blockquote",
  "pre",
  "details",
  "summary",
  "form",
  "fieldset",
  "legend",
]);

interface HtmlTagToken {
  kind: "open" | "close" | "self";
  tagName: string;
}

function extractTagTokens(text: string): HtmlTagToken[] {
  const tokens: HtmlTagToken[] = [];
  const regex = /<\/?([A-Za-z][A-Za-z0-9:-]*)(?:\s[^<>]*?)?>/g;
  let match = regex.exec(text);
  while (match) {
    const fullTag = match[0];
    const tagName = match[1].toLowerCase();
    const isClosing = fullTag.startsWith("</");
    const isSelf = fullTag.endsWith("/>") || VOID_TAGS.has(tagName);
    if (isSelf) {
      tokens.push({ kind: "self", tagName });
    } else if (isClosing) {
      tokens.push({ kind: "close", tagName });
    } else {
      tokens.push({ kind: "open", tagName });
    }
    match = regex.exec(text);
  }
  return tokens;
}

function isBalanced(tokens: HtmlTagToken[]): boolean {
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
      return false;
    }
  }
  return stack.length === 0;
}

function tagSignature(tokens: HtmlTagToken[]): string {
  return tokens.map((token) => `${token.kind}:${token.tagName}`).join("|");
}

function isStructuralTagName(tagName: string): boolean {
  return STRUCTURAL_TAGS.has(tagName) || /^h[1-6]$/.test(tagName);
}

function structuralTagSignature(tokens: HtmlTagToken[]): string {
  return tagSignature(tokens.filter((token) => isStructuralTagName(token.tagName)));
}

export function validateHtmlStructure(sourceChunk: string, candidateChunk: string): HtmlValidationResult {
  const sourceTokens = extractTagTokens(sourceChunk);
  const candidateTokens = extractTagTokens(candidateChunk);

  if (sourceTokens.length === 0 && candidateTokens.length === 0) {
    return { ok: true };
  }

  if (structuralTagSignature(sourceTokens) !== structuralTagSignature(candidateTokens)) {
    return { ok: false, reason: "Candidate chunk changed HTML structural tag layout." };
  }

  // Chunks can be partial HTML fragments (for example inside nested <div> blocks),
  // so require full balance only when the source chunk itself is balanced.
  if (isBalanced(sourceTokens) && !isBalanced(candidateTokens)) {
    return { ok: false, reason: "Candidate chunk HTML is unbalanced." };
  }

  return { ok: true };
}
