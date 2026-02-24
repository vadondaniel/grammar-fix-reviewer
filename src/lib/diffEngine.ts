import { diffArrays } from "diff";
import { alignParagraphs } from "./alignment";
import { splitParagraphs, tokenizeWithOffsets } from "./text";
import type { Change, Decision, ReviewSession } from "../types";

interface DiffChunk {
  value: string[];
  added?: boolean;
  removed?: boolean;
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
  const changes: Change[] = [];

  let sourcePos = 0;
  let fixedPos = 0;
  let changeIndex = 0;
  for (let idx = 0; idx < chunks.length; idx += 1) {
    const chunk = chunks[idx];
    if (chunk.removed) {
      const next = chunks[idx + 1];
      const removedLength = chunk.value.length;
      if (next?.added) {
        const addedLength = next.value.length;
        changes.push(
          createChange(
            pairId,
            changeIndex,
            "replace",
            { start: sourcePos, end: sourcePos + removedLength },
            { start: fixedPos, end: fixedPos + addedLength },
            sourceTokenized.tokens,
            fixedTokenized.tokens,
          ),
        );
        sourcePos += removedLength;
        fixedPos += addedLength;
        idx += 1;
      } else {
        changes.push(
          createChange(
            pairId,
            changeIndex,
            "delete",
            { start: sourcePos, end: sourcePos + removedLength },
            { start: fixedPos, end: fixedPos },
            sourceTokenized.tokens,
            fixedTokenized.tokens,
          ),
        );
        sourcePos += removedLength;
      }
      changeIndex += 1;
      continue;
    }

    if (chunk.added) {
      const addedLength = chunk.value.length;
      changes.push(
        createChange(
          pairId,
          changeIndex,
          "insert",
          { start: sourcePos, end: sourcePos },
          { start: fixedPos, end: fixedPos + addedLength },
          sourceTokenized.tokens,
          fixedTokenized.tokens,
        ),
      );
      fixedPos += addedLength;
      changeIndex += 1;
      continue;
    }

    sourcePos += chunk.value.length;
    fixedPos += chunk.value.length;
  }

  return changes;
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
