import { createSessionFromTexts } from "./diffEngine";
import type { Change, Decision, ReviewSession } from "../types";

function changeDecisionKey(change: Change): string {
  return [change.type, change.sourceText, change.fixedText, change.contextBefore, change.contextAfter].join("\u0000");
}

function changeDecisionKeyWithoutType(change: Change): string {
  return [change.sourceText, change.fixedText, change.contextBefore, change.contextAfter].join("\u0000");
}

export function rebuildSessionWithCurrentEngine(session: ReviewSession): ReviewSession {
  const rebuilt = createSessionFromTexts(session.sourceText, session.fixedText);
  const oldBuckets = new Map<string, Decision[]>();
  const oldBucketsNoType = new Map<string, Decision[]>();

  session.changes.forEach((change) => {
    const decision = session.decisions[change.changeId] ?? "undecided";

    const keyWithType = changeDecisionKey(change);
    const withTypeBucket = oldBuckets.get(keyWithType) ?? [];
    withTypeBucket.push(decision);
    oldBuckets.set(keyWithType, withTypeBucket);

    const keyWithoutType = changeDecisionKeyWithoutType(change);
    const withoutTypeBucket = oldBucketsNoType.get(keyWithoutType) ?? [];
    withoutTypeBucket.push(decision);
    oldBucketsNoType.set(keyWithoutType, withoutTypeBucket);
  });

  const nextDecisions: Record<string, Decision> = {};
  rebuilt.changes.forEach((change) => {
    const bucket =
      oldBuckets.get(changeDecisionKey(change)) ??
      oldBucketsNoType.get(changeDecisionKeyWithoutType(change));
    if (!bucket || bucket.length === 0) {
      nextDecisions[change.changeId] = "undecided";
      return;
    }
    const first = bucket[0];
    const unanimous = bucket.every((entry) => entry === first);
    nextDecisions[change.changeId] = unanimous ? first : "undecided";
  });

  return {
    ...rebuilt,
    id: session.id,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    decisions: nextDecisions,
  };
}
