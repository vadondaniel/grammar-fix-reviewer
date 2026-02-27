import { normalizeQuotesToCurly, tokenizeWithOffsets } from "./text";
import type { Change, Decision, MergedOutput, ReviewSession } from "../types";

function applyAcceptedChanges(sourceParagraph: string, fixedParagraph: string, changes: Change[], decisions: Record<string, Decision>): string {
  const sourceTokens = tokenizeWithOffsets(sourceParagraph).tokens;
  const fixedTokens = tokenizeWithOffsets(fixedParagraph).tokens;
  const ordered = [...changes].sort((a, b) => {
    if (a.sourceSpan.start === b.sourceSpan.start) {
      return a.fixedSpan.start - b.fixedSpan.start;
    }
    return a.sourceSpan.start - b.sourceSpan.start;
  });

  const byStart = new Map<number, Change[]>();
  ordered.forEach((change) => {
    const list = byStart.get(change.sourceSpan.start) ?? [];
    list.push(change);
    byStart.set(change.sourceSpan.start, list);
  });

  const out: string[] = [];
  let cursor = 0;
  while (cursor <= sourceTokens.length) {
    const atCursor = byStart.get(cursor) ?? [];
    for (const change of atCursor) {
      if (change.type === "insert" && decisions[change.changeId] === "accepted") {
        out.push(...fixedTokens.slice(change.fixedSpan.start, change.fixedSpan.end));
      }
    }

    if (cursor === sourceTokens.length) {
      break;
    }

    const nonInsert = atCursor.filter((change) => change.type !== "insert");
    const accepted = nonInsert.find((change) => decisions[change.changeId] === "accepted");
    if (accepted) {
      if (accepted.type === "replace" || accepted.type === "move") {
        out.push(...fixedTokens.slice(accepted.fixedSpan.start, accepted.fixedSpan.end));
      }
      cursor = accepted.sourceSpan.end;
      continue;
    }

    out.push(sourceTokens[cursor]);
    cursor += 1;
  }

  return out.join("");
}

interface BuildMergedOptions {
  smartQuotes?: boolean;
}

export function buildMergedOutput(session: ReviewSession, options?: BuildMergedOptions): MergedOutput {
  let acceptedCount = 0;
  let rejectedCount = 0;
  let undecidedCount = 0;
  Object.values(session.decisions).forEach((decision) => {
    if (decision === "accepted") {
      acceptedCount += 1;
    } else if (decision === "rejected") {
      rejectedCount += 1;
    } else {
      undecidedCount += 1;
    }
  });

  const changesByPairId = new Map<string, Change[]>();
  session.changes.forEach((change) => {
    const bucket = changesByPairId.get(change.pairId) ?? [];
    bucket.push(change);
    changesByPairId.set(change.pairId, bucket);
  });

  const mergedParagraphs: string[] = [];
  const pairOutputIndexes: Array<number | null> = [];
  session.paragraphPairs.forEach((pair) => {
    const pairChanges = changesByPairId.get(pair.pairId) ?? [];
    const mergedParagraph = applyAcceptedChanges(pair.sourceParagraph, pair.fixedParagraph, pairChanges, session.decisions);
    if (mergedParagraph.trim().length === 0) {
      pairOutputIndexes.push(null);
      return;
    }
    pairOutputIndexes.push(mergedParagraphs.length);
    mergedParagraphs.push(mergedParagraph);
  });

  const mergedText = mergedParagraphs.join("\n\n");
  return {
    text: options?.smartQuotes ? normalizeQuotesToCurly(mergedText) : mergedText,
    paragraphTexts: mergedParagraphs,
    pairOutputIndexes,
    acceptedCount,
    rejectedCount,
    undecidedCount,
  };
}
