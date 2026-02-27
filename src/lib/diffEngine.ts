import { diffArrays } from "diff";
import { alignParagraphs } from "./alignment";
import { splitParagraphs, tokenizeWithOffsets } from "./text";
import type { Change, Decision, ReviewSession } from "../types";

interface DiffChunk {
  value: string[];
  added?: boolean;
  removed?: boolean;
}

interface PendingChange {
  type: Change["type"];
  sourceSpan: { start: number; end: number };
  fixedSpan: { start: number; end: number };
}

function classifyChangeType(sourceSpan: { start: number; end: number }, fixedSpan: { start: number; end: number }): Change["type"] {
  const sourceLength = sourceSpan.end - sourceSpan.start;
  const fixedLength = fixedSpan.end - fixedSpan.start;
  if (sourceLength === 0 && fixedLength > 0) {
    return "insert";
  }
  if (fixedLength === 0 && sourceLength > 0) {
    return "delete";
  }
  return "replace";
}

function isWhitespaceOnly(value: string): boolean {
  return value.trim().length === 0;
}

function hasNumericEditContent(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (/[A-Za-z]/.test(trimmed)) {
    return false;
  }
  return /[0-9]/.test(trimmed);
}

function isPunctuationOnlyGap(value: string): boolean {
  return /^[^\w\s]+$/.test(value);
}

function getMovedPayloadText(
  previous: PendingChange,
  current: PendingChange,
  sourceTokens: string[],
  fixedTokens: string[],
): string | null {
  if (previous.type === "delete" && current.type === "insert") {
    const deletedText = sourceTokens.slice(previous.sourceSpan.start, previous.sourceSpan.end).join("");
    const insertedText = fixedTokens.slice(current.fixedSpan.start, current.fixedSpan.end).join("");
    if (deletedText === insertedText && deletedText.trim().length > 0) {
      return deletedText;
    }
    return null;
  }

  if (previous.type === "insert" && current.type === "delete") {
    const insertedText = fixedTokens.slice(previous.fixedSpan.start, previous.fixedSpan.end).join("");
    const deletedText = sourceTokens.slice(current.sourceSpan.start, current.sourceSpan.end).join("");
    if (insertedText === deletedText && insertedText.trim().length > 0) {
      return insertedText;
    }
    return null;
  }

  return null;
}

function canMergeNeighboringChanges(
  previous: PendingChange,
  current: PendingChange,
  sourceTokens: string[],
  fixedTokens: string[],
): boolean {
  if (current.sourceSpan.start < previous.sourceSpan.end || current.fixedSpan.start < previous.fixedSpan.end) {
    return false;
  }

  const sourceGap = sourceTokens.slice(previous.sourceSpan.end, current.sourceSpan.start).join("");
  const fixedGap = fixedTokens.slice(previous.fixedSpan.end, current.fixedSpan.start).join("");
  if (sourceGap !== fixedGap) {
    return false;
  }

  const movedPayload = getMovedPayloadText(previous, current, sourceTokens, fixedTokens);
  if (movedPayload !== null && sourceGap.length <= 60) {
    return true;
  }

  if (isPunctuationOnlyGap(sourceGap)) {
    const previousSourceText = sourceTokens.slice(previous.sourceSpan.start, previous.sourceSpan.end).join("");
    const previousFixedText = fixedTokens.slice(previous.fixedSpan.start, previous.fixedSpan.end).join("");
    const currentSourceText = sourceTokens.slice(current.sourceSpan.start, current.sourceSpan.end).join("");
    const currentFixedText = fixedTokens.slice(current.fixedSpan.start, current.fixedSpan.end).join("");
    const previousLooksNumeric = hasNumericEditContent(previousSourceText) || hasNumericEditContent(previousFixedText);
    const currentLooksNumeric = hasNumericEditContent(currentSourceText) || hasNumericEditContent(currentFixedText);
    if (previousLooksNumeric && currentLooksNumeric) {
      return true;
    }
  }

  return isWhitespaceOnly(sourceGap);
}

function mergeNeighboringChanges(changes: PendingChange[], sourceTokens: string[], fixedTokens: string[]): PendingChange[] {
  const merged: PendingChange[] = [];
  for (const current of changes) {
    const previous = merged[merged.length - 1];
    if (!previous || !canMergeNeighboringChanges(previous, current, sourceTokens, fixedTokens)) {
      merged.push({
        type: current.type,
        sourceSpan: { ...current.sourceSpan },
        fixedSpan: { ...current.fixedSpan },
      });
      continue;
    }

    const mergedAsMove = getMovedPayloadText(previous, current, sourceTokens, fixedTokens) !== null;
    previous.sourceSpan.end = current.sourceSpan.end;
    previous.fixedSpan.end = current.fixedSpan.end;
    previous.type = mergedAsMove ? "move" : classifyChangeType(previous.sourceSpan, previous.fixedSpan);
  }

  return merged;
}

function trimCommonBoundaryTokens(
  change: PendingChange,
  sourceTokens: string[],
  fixedTokens: string[],
): PendingChange {
  let sourceStart = change.sourceSpan.start;
  let sourceEnd = change.sourceSpan.end;
  let fixedStart = change.fixedSpan.start;
  let fixedEnd = change.fixedSpan.end;

  while (
    sourceStart < sourceEnd &&
    fixedStart < fixedEnd &&
    sourceTokens[sourceStart] === fixedTokens[fixedStart] &&
    isPunctuationOnlyGap(sourceTokens[sourceStart])
  ) {
    sourceStart += 1;
    fixedStart += 1;
  }

  while (
    sourceEnd > sourceStart &&
    fixedEnd > fixedStart &&
    sourceTokens[sourceEnd - 1] === fixedTokens[fixedEnd - 1] &&
    isPunctuationOnlyGap(sourceTokens[sourceEnd - 1])
  ) {
    sourceEnd -= 1;
    fixedEnd -= 1;
  }

  return {
    type: change.type,
    sourceSpan: { start: sourceStart, end: sourceEnd },
    fixedSpan: { start: fixedStart, end: fixedEnd },
  };
}

function isNoOpChange(change: PendingChange, sourceTokens: string[], fixedTokens: string[]): boolean {
  if (change.sourceSpan.start === change.sourceSpan.end && change.fixedSpan.start === change.fixedSpan.end) {
    return true;
  }
  const sourceText = sourceTokens.slice(change.sourceSpan.start, change.sourceSpan.end).join("");
  const fixedText = fixedTokens.slice(change.fixedSpan.start, change.fixedSpan.end).join("");
  return sourceText === fixedText;
}

function createChange(
  pairId: string,
  changeIndex: number,
  type: Change["type"],
  sourceSpan: { start: number; end: number },
  fixedSpan: { start: number; end: number },
  sourceTokens: string[],
  fixedTokens: string[],
): Change {
  const sourceText = sourceTokens.slice(sourceSpan.start, sourceSpan.end).join("");
  const fixedText = fixedTokens.slice(fixedSpan.start, fixedSpan.end).join("");
  const sourceContextBefore = sourceTokens.slice(Math.max(0, sourceSpan.start - 3), sourceSpan.start).join("");
  const sourceContextAfter = sourceTokens.slice(sourceSpan.end, Math.min(sourceTokens.length, sourceSpan.end + 3)).join("");

  return {
    changeId: `${pairId}-c-${changeIndex}`,
    pairId,
    type,
    sourceSpan,
    fixedSpan,
    sourceText,
    fixedText,
    contextBefore: sourceContextBefore,
    contextAfter: sourceContextAfter,
  };
}

function buildChangesForPair(pairId: string, sourceParagraph: string, fixedParagraph: string): Change[] {
  const sourceTokenized = tokenizeWithOffsets(sourceParagraph);
  const fixedTokenized = tokenizeWithOffsets(fixedParagraph);
  const chunks = diffArrays(sourceTokenized.tokens, fixedTokenized.tokens) as DiffChunk[];
  const pending: PendingChange[] = [];

  let sourcePos = 0;
  let fixedPos = 0;
  for (let idx = 0; idx < chunks.length; idx += 1) {
    const chunk = chunks[idx];
    if (chunk.removed) {
      const next = chunks[idx + 1];
      const removedLength = chunk.value.length;
      if (next?.added) {
        const addedLength = next.value.length;
        pending.push({
          type: "replace",
          sourceSpan: { start: sourcePos, end: sourcePos + removedLength },
          fixedSpan: { start: fixedPos, end: fixedPos + addedLength },
        });
        sourcePos += removedLength;
        fixedPos += addedLength;
        idx += 1;
      } else {
        pending.push({
          type: "delete",
          sourceSpan: { start: sourcePos, end: sourcePos + removedLength },
          fixedSpan: { start: fixedPos, end: fixedPos },
        });
        sourcePos += removedLength;
      }
      continue;
    }

    if (chunk.added) {
      const addedLength = chunk.value.length;
      pending.push({
        type: "insert",
        sourceSpan: { start: sourcePos, end: sourcePos },
        fixedSpan: { start: fixedPos, end: fixedPos + addedLength },
      });
      fixedPos += addedLength;
      continue;
    }

    sourcePos += chunk.value.length;
    fixedPos += chunk.value.length;
  }

  const merged = mergeNeighboringChanges(pending, sourceTokenized.tokens, fixedTokenized.tokens);
  const trimmed = merged
    .map((change) => trimCommonBoundaryTokens(change, sourceTokenized.tokens, fixedTokenized.tokens))
    .filter((change) => !isNoOpChange(change, sourceTokenized.tokens, fixedTokenized.tokens))
    .map((change) => ({
      ...change,
      type: change.type === "move" ? "move" : classifyChangeType(change.sourceSpan, change.fixedSpan),
    }));

  return trimmed.map((change, index) =>
    createChange(
      pairId,
      index,
      change.type,
      change.sourceSpan,
      change.fixedSpan,
      sourceTokenized.tokens,
      fixedTokenized.tokens,
    ),
  );
}

export function createSessionFromTexts(sourceText: string, fixedText: string): ReviewSession {
  const sourceParagraphs = splitParagraphs(sourceText);
  const fixedParagraphs = splitParagraphs(fixedText);
  const paragraphPairs = alignParagraphs(sourceParagraphs, fixedParagraphs);
  const changes = paragraphPairs.flatMap((pair) => buildChangesForPair(pair.pairId, pair.sourceParagraph, pair.fixedParagraph));
  const decisions: Record<string, Decision> = {};
  changes.forEach((change) => {
    decisions[change.changeId] = "undecided";
  });

  const now = new Date().toISOString();
  return {
    id: `session-${Date.now()}`,
    createdAt: now,
    updatedAt: now,
    sourceText,
    fixedText,
    paragraphPairs,
    changes,
    decisions,
    sourceParagraphs,
  };
}
