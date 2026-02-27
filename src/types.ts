export type Decision = "accepted" | "rejected" | "undecided";

export interface TextSpan {
  start: number;
  end: number;
}

export interface ParagraphPair {
  pairId: string;
  sourceParagraph: string;
  fixedParagraph: string;
  alignmentScore: number;
}

export interface Change {
  changeId: string;
  pairId: string;
  type: "insert" | "delete" | "replace" | "move";
  sourceSpan: TextSpan;
  fixedSpan: TextSpan;
  sourceText: string;
  fixedText: string;
  contextBefore: string;
  contextAfter: string;
}

export interface ReviewSession {
  id: string;
  createdAt: string;
  updatedAt: string;
  sourceText: string;
  fixedText: string;
  paragraphPairs: ParagraphPair[];
  changes: Change[];
  decisions: Record<string, Decision>;
  sourceParagraphs: string[];
}

export interface MergedOutput {
  text: string;
  paragraphTexts: string[];
  pairOutputIndexes: Array<number | null>;
  acceptedCount: number;
  rejectedCount: number;
  undecidedCount: number;
}

export interface TokenizedParagraph {
  tokens: string[];
  offsets: Array<{ start: number; end: number }>;
}
