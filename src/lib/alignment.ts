import type { ParagraphPair } from "../types";
import { normalizeForCompare } from "./text";

const GAP_PENALTY = 0.35;

function min3(a: number, b: number, c: number): number {
  return Math.min(a, Math.min(b, c));
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  if (a.length === 0) {
    return b.length;
  }
  if (b.length === 0) {
    return a.length;
  }

  const row = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) {
    row[j] = j;
  }

  for (let i = 1; i <= a.length; i += 1) {
    let prev = i - 1;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = min3(row[j] + 1, row[j - 1] + 1, prev + cost);
      prev = current;
    }
  }

  return row[b.length];
}

function normalizedLevenshtein(a: string, b: string): number {
  if (a.length === 0 && b.length === 0) {
    return 1;
  }
  const maxLength = Math.max(a.length, b.length);
  const distance = levenshteinDistance(a, b);
  return 1 - distance / maxLength;
}

function jaccardSimilarity(a: string, b: string): number {
  const normalizedA = normalizeForCompare(a);
  const normalizedB = normalizeForCompare(b);
  const aWords = new Set(normalizedA.toLowerCase().split(/\W+/).filter(Boolean));
  const bWords = new Set(normalizedB.toLowerCase().split(/\W+/).filter(Boolean));
  if (aWords.size === 0 && bWords.size === 0) {
    return 1;
  }
  let intersection = 0;
  aWords.forEach((word) => {
    if (bWords.has(word)) {
      intersection += 1;
    }
  });
  const union = aWords.size + bWords.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function similarityScore(a: string, b: string): number {
  if (a.length === 0 || b.length === 0) {
    return 0;
  }
  const normalizedA = normalizeForCompare(a);
  const normalizedB = normalizeForCompare(b);
  const lev = normalizedLevenshtein(normalizedA, normalizedB);
  const jac = jaccardSimilarity(a, b);
  return lev * 0.7 + jac * 0.3;
}

export function alignParagraphs(sourceParagraphs: string[], fixedParagraphs: string[]): ParagraphPair[] {
  const m = sourceParagraphs.length;
  const n = fixedParagraphs.length;

  const score: number[][] = Array.from({ length: m + 1 }, () => Array.from({ length: n + 1 }, () => Number.NEGATIVE_INFINITY));
  const move: Array<Array<"diag" | "up" | "left" | null>> = Array.from(
    { length: m + 1 },
    () => Array.from({ length: n + 1 }, () => null),
  );

  score[0][0] = 0;
  for (let i = 1; i <= m; i += 1) {
    score[i][0] = score[i - 1][0] - GAP_PENALTY;
    move[i][0] = "up";
  }
  for (let j = 1; j <= n; j += 1) {
    score[0][j] = score[0][j - 1] - GAP_PENALTY;
    move[0][j] = "left";
  }

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const sim = similarityScore(sourceParagraphs[i - 1], fixedParagraphs[j - 1]);
      const diag = score[i - 1][j - 1] + sim;
      const up = score[i - 1][j] - GAP_PENALTY;
      const left = score[i][j - 1] - GAP_PENALTY;

      if (diag >= up && diag >= left) {
        score[i][j] = diag;
        move[i][j] = "diag";
      } else if (up >= left) {
        score[i][j] = up;
        move[i][j] = "up";
      } else {
        score[i][j] = left;
        move[i][j] = "left";
      }
    }
  }

  const pairs: ParagraphPair[] = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    const step = move[i][j];
    if (step === "diag") {
      const sourceParagraph = sourceParagraphs[i - 1];
      const fixedParagraph = fixedParagraphs[j - 1];
      pairs.push({
        pairId: `p-${i - 1}-${j - 1}`,
        sourceParagraph,
        fixedParagraph,
        alignmentScore: similarityScore(sourceParagraph, fixedParagraph),
      });
      i -= 1;
      j -= 1;
    } else if (step === "up") {
      pairs.push({
        pairId: `p-${i - 1}-none`,
        sourceParagraph: sourceParagraphs[i - 1],
        fixedParagraph: "",
        alignmentScore: 0,
      });
      i -= 1;
    } else if (step === "left") {
      pairs.push({
        pairId: `p-none-${j - 1}`,
        sourceParagraph: "",
        fixedParagraph: fixedParagraphs[j - 1],
        alignmentScore: 0,
      });
      j -= 1;
    } else {
      break;
    }
  }

  return pairs.reverse();
}
