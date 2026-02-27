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

function isLowSignalGap(value: string): boolean {
  return value.length > 0 && !/[A-Za-z0-9]/.test(value);
}

function isCaseOnlyReplacement(change: PendingChange, sourceTokens: string[], fixedTokens: string[]): boolean {
  if (change.type !== "replace") {
    return false;
  }
  const sourceText = sourceTokens.slice(change.sourceSpan.start, change.sourceSpan.end).join("");
  const fixedText = fixedTokens.slice(change.fixedSpan.start, change.fixedSpan.end).join("");
  if (sourceText === fixedText) {
    return false;
  }
  if (sourceText.toLowerCase() !== fixedText.toLowerCase()) {
    return false;
  }
  return /^[A-Za-z]+$/.test(sourceText) && /^[A-Za-z]+$/.test(fixedText);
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
  if (
    movedPayload === null &&
    isCaseOnlyReplacement(previous, sourceTokens, fixedTokens) &&
    isCaseOnlyReplacement(current, sourceTokens, fixedTokens)
  ) {
    return false;
  }

  const wordGap = /[A-Za-z0-9]/.test(sourceGap);

  return (
    isWhitespaceOnly(sourceGap) ||
    isLowSignalGap(sourceGap) ||
    (movedPayload !== null && wordGap && sourceGap.length <= 60)
  );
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
  return merged.map((change, index) =>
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
