import { splitParagraphs } from "../text";

export interface LlmChunk {
  index: number;
  paragraphStart: number;
  paragraphEnd: number;
  mainText: string;
  contextBefore: string;
  contextAfter: string;
}

function isStructuralBoundaryParagraph(paragraph: string): boolean {
  const trimmed = paragraph.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (/^<\/(div|section|article|aside|main|header|footer|nav)\b/i.test(trimmed)) {
    return true;
  }
  if (/^<(div|section|article|aside|main|header|footer|nav)\b/i.test(trimmed)) {
    return true;
  }
  if (/<h[1-6]\b/i.test(trimmed)) {
    return true;
  }
  return false;
}

export function buildLlmChunks(
  sourceText: string,
  targetChars: number,
  contextWindowChunks = 1,
  enableTargetGrouping = true,
): LlmChunk[] {
  const paragraphs = splitParagraphs(sourceText);
  if (paragraphs.length === 0) {
    return [];
  }

  const grouped: Array<{ paragraphStart: number; paragraphEnd: number; mainText: string }> = [];
  const normalizedTarget = Math.max(1, Math.floor(targetChars));

  if (!enableTargetGrouping) {
    paragraphs.forEach((paragraph, paragraphIndex) => {
      grouped.push({
        paragraphStart: paragraphIndex,
        paragraphEnd: paragraphIndex,
        mainText: paragraph,
      });
    });

    const normalizedContextWindowDisabledGrouping = Math.max(0, Math.floor(contextWindowChunks));
    return grouped.map((entry, index) => ({
      index,
      paragraphStart: entry.paragraphStart,
      paragraphEnd: entry.paragraphEnd,
      mainText: entry.mainText,
      contextBefore:
        normalizedContextWindowDisabledGrouping > 0
          ? grouped
              .slice(Math.max(0, index - normalizedContextWindowDisabledGrouping), index)
              .map((item) => item.mainText)
              .join("\n\n")
          : "",
      contextAfter:
        normalizedContextWindowDisabledGrouping > 0
          ? grouped
              .slice(index + 1, Math.min(grouped.length, index + 1 + normalizedContextWindowDisabledGrouping))
              .map((item) => item.mainText)
              .join("\n\n")
          : "",
    }));
  }

  let currentParagraphs: string[] = [];
  let currentStart = 0;
  let currentLength = 0;

  const flushCurrent = () => {
    if (currentParagraphs.length === 0) {
      return;
    }
    grouped.push({
      paragraphStart: currentStart,
      paragraphEnd: currentStart + currentParagraphs.length - 1,
      mainText: currentParagraphs.join("\n\n"),
    });
    currentParagraphs = [];
    currentLength = 0;
  };

  paragraphs.forEach((paragraph, paragraphIndex) => {
    if (isStructuralBoundaryParagraph(paragraph)) {
      flushCurrent();
      grouped.push({
        paragraphStart: paragraphIndex,
        paragraphEnd: paragraphIndex,
        mainText: paragraph,
      });
      return;
    }

    if (currentParagraphs.length === 0) {
      currentParagraphs = [paragraph];
      currentStart = paragraphIndex;
      currentLength = paragraph.length;
      return;
    }

    const candidateLength = currentLength + 2 + paragraph.length;
    if (currentLength < normalizedTarget && candidateLength <= normalizedTarget) {
      currentParagraphs.push(paragraph);
      currentLength = candidateLength;
      return;
    }

    flushCurrent();
    currentParagraphs = [paragraph];
    currentStart = paragraphIndex;
    currentLength = paragraph.length;
  });

  flushCurrent();

  const normalizedContextWindow = Math.max(0, Math.floor(contextWindowChunks));

  return grouped.map((entry, index) => ({
    index,
    paragraphStart: entry.paragraphStart,
    paragraphEnd: entry.paragraphEnd,
    mainText: entry.mainText,
    contextBefore:
      normalizedContextWindow > 0
        ? grouped
            .slice(Math.max(0, index - normalizedContextWindow), index)
            .map((item) => item.mainText)
            .join("\n\n")
        : "",
    contextAfter:
      normalizedContextWindow > 0
        ? grouped
            .slice(index + 1, Math.min(grouped.length, index + 1 + normalizedContextWindow))
            .map((item) => item.mainText)
            .join("\n\n")
        : "",
  }));
}
