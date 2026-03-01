import { diffChars } from "diff";
import type { GrammarStrictness } from "../../types";

export type OutputValidationCode =
  | "empty"
  | "meta"
  | "markdown"
  | "strictness"
  | "boundary";

export interface OutputValidationResult {
  ok: boolean;
  code?: OutputValidationCode;
  reason?: string;
  text: string;
}

const STRICTNESS_LIMITS: Record<GrammarStrictness, { maxRatio: number; maxRun: number }> = {
  low: { maxRatio: 0.22, maxRun: 12 },
  medium: { maxRatio: 0.45, maxRun: 40 },
  high: { maxRatio: 0.65, maxRun: 80 },
};

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

function hasExplanatoryNotePrefix(trimmed: string): boolean {
  const notePrefix = /^note\s*[:\-]\s*/i.exec(trimmed);
  if (!notePrefix) {
    return false;
  }
  const remainder = trimmed.slice(notePrefix[0].length).trimStart();
  return /^(i|we|this|the)\s+(corrected|revised|updated|rewrote|fixed)\b/i.test(remainder)
    || /^(changes?|corrections?)\b/i.test(remainder)
    || /^main\s+chunk\b/i.test(remainder);
}

function hasMetaWrapper(trimmed: string): boolean {
  if (/^(here(?: is|'s)|corrected(?: text)?|revised(?: text)?|result|output|main chunk)\b/i.test(trimmed)) {
    return true;
  }
  if (/^(explanation|analysis)\s*[:\-]/i.test(trimmed)) {
    return true;
  }
  if (hasExplanatoryNotePrefix(trimmed)) {
    return true;
  }
  if (/\b(CONTEXT_BEFORE|CONTEXT_AFTER|MAIN_CHUNK)\b/i.test(trimmed)) {
    return true;
  }
  if (/^\s*#{1,6}\s+/m.test(trimmed)) {
    return true;
  }
  if (/^\s*([-*]|\d+\.)\s+/m.test(trimmed)) {
    return true;
  }
  return false;
}

function computeDiffMetrics(source: string, candidate: string): { changeRatio: number; maxContiguousRun: number } {
  const parts = diffChars(source, candidate);

  let changed = 0;
  let currentRun = 0;
  let maxContiguousRun = 0;

  parts.forEach((part) => {
    if (part.added || part.removed) {
      const length = part.value.length;
      changed += length;
      currentRun += length;
      if (currentRun > maxContiguousRun) {
        maxContiguousRun = currentRun;
      }
      return;
    }
    currentRun = 0;
  });

  return {
    changeRatio: changed / Math.max(60, source.length),
    maxContiguousRun,
  };
}

function countSentenceBoundaries(text: string): number {
  const matches = normalizeLineEndings(text).match(/[.!?](?:(?=["')\]]*\s)|(?=["')\]]*$))/g);
  return matches?.length ?? 0;
}

export function validateLlmOutput(
  sourceChunk: string,
  candidateText: string,
  strictness: GrammarStrictness,
  options?: { enforceStrictnessChecks?: boolean },
): OutputValidationResult {
  const enforceStrictnessChecks = options?.enforceStrictnessChecks ?? true;
  const normalized = normalizeLineEndings(candidateText);
  const trimmed = normalized.trim();
  if (!trimmed) {
    return { ok: false, code: "empty", reason: "Response was empty.", text: "" };
  }

  if (trimmed.includes("```")) {
    return { ok: false, code: "markdown", reason: "Response included markdown fences.", text: trimmed };
  }

  if (hasMetaWrapper(trimmed)) {
    return { ok: false, code: "meta", reason: "Response included non-text wrapper content.", text: trimmed };
  }

  if (enforceStrictnessChecks && strictness === "low") {
    if (countSentenceBoundaries(sourceChunk) !== countSentenceBoundaries(trimmed)) {
      return {
        ok: false,
        code: "boundary",
        reason: "Low strictness does not allow sentence boundary changes.",
        text: trimmed,
      };
    }
  }

  if (enforceStrictnessChecks) {
    const metrics = computeDiffMetrics(sourceChunk, trimmed);
    const limits = STRICTNESS_LIMITS[strictness];
    if (metrics.changeRatio > limits.maxRatio || metrics.maxContiguousRun > limits.maxRun) {
      return {
        ok: false,
        code: "strictness",
        reason: `Response exceeded ${strictness} strictness limits.`,
        text: trimmed,
      };
    }
  }

  return { ok: true, text: trimmed };
}
