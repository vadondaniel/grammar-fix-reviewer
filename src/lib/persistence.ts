import { get, set } from "idb-keyval";
import type { LlmSettings, ReviewSession } from "../types";

const STORAGE_KEY = "grammar-review-session-v1";

export interface PersistedState {
  session: ReviewSession | null;
  currentChangeIndex: number;
  showWhitespaceChanges: boolean;
  hideOuterHtmlDiff?: boolean;
  smartQuotesOutput?: boolean;
  skipDecidedOnAdvance?: boolean;
  focusMode?: boolean;
  diffViewMode?: "side-by-side" | "inline" | "stacked";
  llmSettings?: LlmSettings;
}

export async function loadPersistedState(): Promise<PersistedState | null> {
  const value = await get<PersistedState>(STORAGE_KEY);
  return value ?? null;
}

export async function savePersistedState(state: PersistedState): Promise<void> {
  await set(STORAGE_KEY, state);
}
