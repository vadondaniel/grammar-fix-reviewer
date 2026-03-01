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

export type LlmProvider = "google" | "ollama";

export type SpellingMode = "american" | "british";
export type PunctuationMode = "typographical" | "ascii";
export type UnitsMode = "metric" | "imperial";
export type GrammarStrictness = "low" | "medium" | "high";
export type PromptMode = "standard" | "minimal";
export type PromptFormat = "plaintext" | "json";

export interface LlmInstructionFlags {
  enableStrictness: boolean;
  enableSpelling: boolean;
  spellingMode: SpellingMode;
  enablePunctuation: boolean;
  punctuationMode: PunctuationMode;
  enableUnits: boolean;
  unitsMode: UnitsMode;
  strictness: GrammarStrictness;
}

export interface LlmSettings {
  provider: LlmProvider;
  googleApiKey: string;
  googleModel: string;
  googleRateLimits: {
    rpm: number;
    tpm: number;
    rpd: number;
  };
  ollamaBaseUrl: string;
  ollamaModel: string;
  ollamaDisableThinking: boolean;
  chunkTargetChars: number;
  contextWindowChunks: number;
  enableChunkTargetGrouping: boolean;
  requestConcurrency: number;
  maxChunkRetries: number;
  promptMode: PromptMode;
  promptFormat: PromptFormat;
  enforceStrictnessChecks: boolean;
  enforceHtmlChecks: boolean;
  instructions: LlmInstructionFlags;
}

export type LlmChunkAttemptStage = "request-error" | "output-validation" | "html-validation";

export interface LlmChunkAttempt {
  attempt: number;
  stage: LlmChunkAttemptStage;
  reason: string;
  candidateText?: string;
}

export interface LlmFailedChunk {
  chunkIndex: number;
  reason: string;
  sourceText: string;
  lastCandidateText?: string;
  attempts?: LlmChunkAttempt[];
}

export type LlmProgressStatus =
  | "started"
  | "chunk-running"
  | "chunk-retry"
  | "chunk-warning"
  | "chunk-complete"
  | "completed"
  | "failed";

export interface LlmProgress {
  status: LlmProgressStatus;
  chunkIndex: number;
  totalChunks: number;
  attempt: number;
  message: string;
  warning?: string;
}
