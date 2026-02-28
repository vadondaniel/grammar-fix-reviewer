import type { ChangeEvent, ReactNode } from "react";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { generateFixedTextFromLlm, normalizeLlmSettings } from "./lib/llm/generate";
import { extractOuterHtmlShell } from "./lib/llm/htmlShell";
import { GOOGLE_DEFAULT_MODEL, OLLAMA_MODELS, probeOllamaConnection } from "./lib/llm/providers";
import { buildMergedOutput } from "./lib/merge";
import { loadPersistedState, savePersistedState } from "./lib/persistence";
import { isWhitespaceOnly, normalizeQuotesToCurly, shouldEnableSmartQuotes, tokenizeWithOffsets } from "./lib/text";
import { useReviewStore } from "./store/sessionStore";
import type { Change, Decision, LlmFailedChunk, LlmProgress, LlmSettings, ParagraphPair, ReviewSession } from "./types";
import "./styles.css";

type SessionWorkerRequest =
  | {
      id: number;
      type: "create";
      sourceText: string;
      fixedText: string;
    }
  | {
      id: number;
      type: "rebuild";
      session: ReviewSession;
    };

type SessionWorkerResponse =
  | {
      id: number;
      ok: true;
      session: ReviewSession;
    }
  | {
      id: number;
      ok: false;
      error: string;
    };

type SessionWorkerTask =
  | {
      type: "create";
      sourceText: string;
      fixedText: string;
    }
  | {
      type: "rebuild";
      session: ReviewSession;
    };

type SelectionOrigin = "default" | "change-list";
type DiffViewMode = "side-by-side" | "inline" | "stacked";

function isWhitespaceChange(change: Change): boolean {
  return isWhitespaceOnly(change.sourceText) && isWhitespaceOnly(change.fixedText);
}

function decisionClass(decision: Decision): string {
  if (decision === "accepted") {
    return "decision-accepted";
  }
  if (decision === "rejected") {
    return "decision-rejected";
  }
  return "decision-undecided";
}

function decisionMark(decision: Decision): string {
  if (decision === "accepted") {
    return "✓";
  }
  if (decision === "rejected") {
    return "✕";
  }
  return "·";
}

function changeTypeMark(type: Change["type"]): string {
  return type.charAt(0).toUpperCase();
}

function toVisibleWhitespace(value: string): string {
  let visible = "";
  for (const char of value) {
    if (char === " ") {
      visible += "␠";
      continue;
    }
    if (char === "\t") {
      visible += "⇥";
      continue;
    }
    if (char === "\r") {
      visible += "␍";
      continue;
    }
    if (char === "\n") {
      visible += "↵\n";
      continue;
    }
    if (char === "\u00A0") {
      visible += "[NBSP]";
      continue;
    }
    if (char === "\u202F") {
      visible += "[NNBSP]";
      continue;
    }
    if (char === "\u2011") {
      visible += "[NBHY]";
      continue;
    }
    if (char === "\u00AD") {
      visible += "[SHY]";
      continue;
    }
    if (char === "\u200B") {
      visible += "[ZWSP]";
      continue;
    }
    if (char === "\u200C") {
      visible += "[ZWNJ]";
      continue;
    }
    if (char === "\u200D") {
      visible += "[ZWJ]";
      continue;
    }
    if (char === "\u2060") {
      visible += "[WJ]";
      continue;
    }
    if (char === "\uFEFF") {
      visible += "[BOM]";
      continue;
    }
    visible += char;
  }
  return visible;
}

function renderDiffTokenValue(value: string): ReactNode {
  if (value.length === 0) {
    return "∅";
  }
  const forceHint = isWhitespaceOnly(value);
  const visible = toVisibleWhitespace(value);
  if (!forceHint && visible === value) {
    return value;
  }
  return <span className="whitespace-mark">{visible}</span>;
}

function renderInlineTokenValue(value: string): ReactNode {
  if (value.length === 0) {
    return "∅";
  }
  const shouldShowWhitespaceHint =
    isWhitespaceOnly(value) ||
    /[\t\r\n\u00A0\u202F\u2011\u00AD\u200B\u200C\u200D\u2060\uFEFF]/.test(value);
  if (!shouldShowWhitespaceHint) {
    return value;
  }
  return <span className="whitespace-mark">{toVisibleWhitespace(value)}</span>;
}

function formatDurationShort(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${remainingSeconds}s`;
  }
  return `${remainingSeconds}s`;
}

function countDecisions(changes: Change[], decisions: Record<string, Decision>): {
  accepted: number;
  rejected: number;
  undecided: number;
} {
  let accepted = 0;
  let rejected = 0;
  let undecided = 0;
  changes.forEach((change) => {
    const decision = decisions[change.changeId];
    if (decision === "accepted") {
      accepted += 1;
    } else if (decision === "rejected") {
      rejected += 1;
    } else {
      undecided += 1;
    }
  });
  return { accepted, rejected, undecided };
}

function changeIdentityKey(change: Change): string {
  return `${change.type}\u0000${change.sourceText}\u0000${change.fixedText}`;
}

function findNextUndecidedIndex(changes: Change[], decisions: Record<string, Decision>, fromIndex: number): number {
  if (changes.length === 0) {
    return 0;
  }

  for (let i = Math.max(0, fromIndex + 1); i < changes.length; i += 1) {
    if (decisions[changes[i].changeId] === "undecided") {
      return i;
    }
  }

  for (let i = 0; i < changes.length; i += 1) {
    if (decisions[changes[i].changeId] === "undecided") {
      return i;
    }
  }

  return Math.max(0, Math.min(fromIndex, changes.length - 1));
}

function findFirstUndecidedIndex(changes: Change[], decisions: Record<string, Decision>): number {
  for (let i = 0; i < changes.length; i += 1) {
    if (decisions[changes[i].changeId] === "undecided") {
      return i;
    }
  }
  return -1;
}

function buildHiddenOuterTokenMask(
  paragraph: string,
  offsets: Array<{ start: number; end: number }>,
): boolean[] {
  const shell = extractOuterHtmlShell(paragraph);
  if (shell.prefix.length === 0 && shell.suffix.length === 0) {
    return offsets.map(() => false);
  }
  const prefixEnd = shell.prefix.length;
  const suffixStart = paragraph.length - shell.suffix.length;
  return offsets.map(({ start, end }) => end <= prefixEnd || start >= suffixStart);
}

interface LlmRunState {
  status: string;
  totalChunks: number;
  completedChunks: number;
  runningChunks: number;
  startedAtMs: number | null;
  warnings: string[];
  failedChunks: LlmFailedChunk[];
}

const DEFAULT_LLM_SETTINGS: LlmSettings = normalizeLlmSettings({
  provider: "google",
  googleApiKey: "",
  googleModel: GOOGLE_DEFAULT_MODEL,
  googleRateLimits: {
    rpm: 30,
    tpm: 15_000,
    rpd: 14_400,
  },
  ollamaBaseUrl: "http://localhost:11434",
  ollamaModel: "gemma3",
  ollamaDisableThinking: false,
  chunkTargetChars: 300,
  contextWindowChunks: 1,
  requestConcurrency: 1,
  maxChunkRetries: 3,
  instructions: {
    enableSpelling: false,
    spellingMode: "american",
    enablePunctuation: false,
    punctuationMode: "typographical",
    enableUnits: false,
    unitsMode: "metric",
    strictness: "medium",
  },
});

function App() {
  const [sourceInput, setSourceInput] = useState("");
  const [fixedInput, setFixedInput] = useState("");
  const [inputError, setInputError] = useState("");
  const [smartQuotesOutput, setSmartQuotesOutput] = useState(true);
  const [skipDecidedOnAdvance, setSkipDecidedOnAdvance] = useState(true);
  const [focusMode, setFocusMode] = useState(false);
  const [diffViewMode, setDiffViewMode] = useState<DiffViewMode>("side-by-side");
  const [hideOuterHtmlDiff, setHideOuterHtmlDiff] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("");
  const [hydrated, setHydrated] = useState(false);
  const [llmSettings, setLlmSettings] = useState<LlmSettings>(DEFAULT_LLM_SETTINGS);
  const [isLlmModalOpen, setIsLlmModalOpen] = useState(false);
  const [isOllamaProbeBusy, setIsOllamaProbeBusy] = useState(false);
  const [ollamaProbeStatus, setOllamaProbeStatus] = useState("");
  const [llmRunState, setLlmRunState] = useState<LlmRunState>({
    status: "",
    totalChunks: 0,
    completedChunks: 0,
    runningChunks: 0,
    startedAtMs: null,
    warnings: [],
    failedChunks: [],
  });
  const [isLlmGenerating, setIsLlmGenerating] = useState(false);
  const [llmClockMs, setLlmClockMs] = useState(() => Date.now());
  const llmAbortControllerRef = useRef<AbortController | null>(null);
  const llmRunningChunksRef = useRef<Set<number>>(new Set());
  const llmCompletedChunksRef = useRef<Set<number>>(new Set());
  const importInputRef = useRef<HTMLInputElement>(null);
  const changeListRef = useRef<HTMLUListElement>(null);
  const outputRef = useRef<HTMLDivElement>(null);
  const workerRef = useRef<Worker | null>(null);
  const nextWorkerRequestIdRef = useRef(1);
  const pendingWorkerRequestsRef = useRef(
    new Map<
      number,
      {
        resolve: (session: ReviewSession) => void;
        reject: (error: Error) => void;
      }
    >(),
  );

  const session = useReviewStore((state) => state.session);
  const currentChangeIndex = useReviewStore((state) => state.currentChangeIndex);
  const showWhitespaceChanges = useReviewStore((state) => state.showWhitespaceChanges);
  const setSession = useReviewStore((state) => state.setSession);
  const setDecision = useReviewStore((state) => state.setDecision);
  const setDecisions = useReviewStore((state) => state.setDecisions);
  const setCurrentChangeIndex = useReviewStore((state) => state.setCurrentChangeIndex);
  const setShowWhitespaceChanges = useReviewStore((state) => state.setShowWhitespaceChanges);
  const setAllUndecidedTo = useReviewStore((state) => state.setAllUndecidedTo);
  const selectionOriginRef = useRef<SelectionOrigin>("default");
  const whitespaceToggleAnchorChangeIdRef = useRef<string | null>(null);
  const isFocusModeActive = Boolean(session && focusMode);

  const setCurrentChangeIndexWithOrigin = useCallback(
    (index: number, origin: SelectionOrigin = "default") => {
      selectionOriginRef.current = origin;
      setCurrentChangeIndex(index);
    },
    [setCurrentChangeIndex],
  );

  useEffect(() => {
    const worker = new Worker(new URL("./workers/sessionWorker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<SessionWorkerResponse>) => {
      const response = event.data;
      const pending = pendingWorkerRequestsRef.current.get(response.id);
      if (!pending) {
        return;
      }
      pendingWorkerRequestsRef.current.delete(response.id);
      if (response.ok) {
        pending.resolve(response.session);
      } else {
        pending.reject(new Error(response.error));
      }
    };
    workerRef.current = worker;
    return () => {
      workerRef.current = null;
      worker.terminate();
      pendingWorkerRequestsRef.current.forEach(({ reject }) => reject(new Error("Session worker terminated")));
      pendingWorkerRequestsRef.current.clear();
    };
  }, []);

  const runSessionWorkerTask = useCallback(
    (task: SessionWorkerTask): Promise<ReviewSession> =>
      new Promise((resolve, reject) => {
        if (!workerRef.current) {
          reject(new Error("Session worker is unavailable"));
          return;
        }
        const id = nextWorkerRequestIdRef.current;
        nextWorkerRequestIdRef.current += 1;
        pendingWorkerRequestsRef.current.set(id, { resolve, reject });
        const payload = { id, ...task } as SessionWorkerRequest;
        workerRef.current.postMessage(payload);
      }),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    const hydrateFromStorage = async () => {
      try {
        setIsBusy(true);
        setBusyLabel("Loading session...");
        const persisted = await loadPersistedState();
        if (cancelled) {
          return;
        }
        if (persisted) {
          if (persisted.llmSettings) {
            setLlmSettings(normalizeLlmSettings(persisted.llmSettings));
          }
          const hydratedSession = persisted.session
            ? await runSessionWorkerTask({ type: "rebuild", session: persisted.session })
            : null;
          if (cancelled) {
            return;
          }
          setSession(hydratedSession);
          setCurrentChangeIndexWithOrigin(persisted.currentChangeIndex);
          setShowWhitespaceChanges(persisted.showWhitespaceChanges);
          if (typeof persisted.hideOuterHtmlDiff === "boolean") {
            setHideOuterHtmlDiff(persisted.hideOuterHtmlDiff);
          }
          if (typeof persisted.skipDecidedOnAdvance === "boolean") {
            setSkipDecidedOnAdvance(persisted.skipDecidedOnAdvance);
          }
          if (typeof persisted.focusMode === "boolean") {
            setFocusMode(persisted.focusMode);
          }
          if (
            persisted.diffViewMode === "side-by-side" ||
            persisted.diffViewMode === "inline" ||
            persisted.diffViewMode === "stacked"
          ) {
            setDiffViewMode(persisted.diffViewMode);
          }
          if (hydratedSession) {
            setSourceInput(hydratedSession.sourceText);
            setFixedInput(hydratedSession.fixedText);
            setSmartQuotesOutput(
              persisted.smartQuotesOutput ?? shouldEnableSmartQuotes(hydratedSession.sourceText),
            );
          } else if (typeof persisted.smartQuotesOutput === "boolean") {
            setSmartQuotesOutput(persisted.smartQuotesOutput);
          }
        }
      } catch {
        if (!cancelled) {
          setInputError("Could not load saved session.");
        }
      } finally {
        if (!cancelled) {
          setBusyLabel("");
          setIsBusy(false);
          setHydrated(true);
        }
      }
    };
    hydrateFromStorage();
    return () => {
      cancelled = true;
    };
  }, [runSessionWorkerTask, setCurrentChangeIndexWithOrigin, setSession, setShowWhitespaceChanges]);

  useEffect(() => {
    if (!hydrated) {
      return;
    }
    const timeoutId = window.setTimeout(() => {
      savePersistedState({
        session,
        currentChangeIndex,
        showWhitespaceChanges,
        hideOuterHtmlDiff,
        smartQuotesOutput,
        skipDecidedOnAdvance,
        focusMode,
        diffViewMode,
        llmSettings,
      }).catch(() => undefined);
    }, 350);
    return () => window.clearTimeout(timeoutId);
  }, [
    session,
    currentChangeIndex,
    showWhitespaceChanges,
    hideOuterHtmlDiff,
    smartQuotesOutput,
    skipDecidedOnAdvance,
    focusMode,
    diffViewMode,
    llmSettings,
    hydrated,
  ]);

  const visibleChanges = useMemo(() => {
    if (!session) {
      return [];
    }
    if (showWhitespaceChanges) {
      return session.changes;
    }
    return session.changes.filter((change) => !isWhitespaceChange(change));
  }, [session, showWhitespaceChanges]);

  const activeChange = useMemo(() => {
    if (visibleChanges.length === 0) {
      return null;
    }
    const candidate = visibleChanges[currentChangeIndex];
    if (candidate) {
      return candidate;
    }
    return visibleChanges[visibleChanges.length - 1];
  }, [visibleChanges, currentChangeIndex]);

  const visibleChangeIndexById = useMemo(() => {
    const indexById = new Map<string, number>();
    visibleChanges.forEach((change, index) => {
      indexById.set(change.changeId, index);
    });
    return indexById;
  }, [visibleChanges]);

  const visibleChangeIdSet = useMemo(() => new Set(visibleChanges.map((change) => change.changeId)), [visibleChanges]);

  const toggleWhitespaceChanges = useCallback(
    (nextValue: boolean) => {
      whitespaceToggleAnchorChangeIdRef.current = activeChange?.changeId ?? null;
      setShowWhitespaceChanges(nextValue);
    },
    [activeChange, setShowWhitespaceChanges],
  );

  useEffect(() => {
    if (!activeChange || !changeListRef.current) {
      return;
    }
    const block = selectionOriginRef.current === "change-list" ? "nearest" : "center";
    const activeItem = changeListRef.current.querySelector<HTMLLIElement>(
      `[data-change-id="${activeChange.changeId}"]`,
    );
    activeItem?.scrollIntoView({ block, behavior: "auto" });
  }, [activeChange]);

  useEffect(() => {
    if (visibleChanges.length === 0) {
      setCurrentChangeIndexWithOrigin(0);
      return;
    }
    if (currentChangeIndex >= visibleChanges.length) {
      setCurrentChangeIndexWithOrigin(visibleChanges.length - 1);
    }
  }, [currentChangeIndex, setCurrentChangeIndexWithOrigin, visibleChanges.length]);

  useEffect(() => {
    const anchorChangeId = whitespaceToggleAnchorChangeIdRef.current;
    if (!anchorChangeId) {
      return;
    }
    whitespaceToggleAnchorChangeIdRef.current = null;

    if (visibleChanges.length === 0) {
      setCurrentChangeIndexWithOrigin(0);
      return;
    }

    const anchoredVisibleIndex = visibleChangeIndexById.get(anchorChangeId);
    if (anchoredVisibleIndex !== undefined) {
      setCurrentChangeIndexWithOrigin(anchoredVisibleIndex);
      return;
    }

    if (!session) {
      return;
    }

    const allChangeIds = session.changes.map((change) => change.changeId);
    const anchorAllIndex = allChangeIds.indexOf(anchorChangeId);
    if (anchorAllIndex < 0) {
      return;
    }

    for (let i = anchorAllIndex + 1; i < allChangeIds.length; i += 1) {
      const nextVisibleIndex = visibleChangeIndexById.get(allChangeIds[i]);
      if (nextVisibleIndex !== undefined) {
        setCurrentChangeIndexWithOrigin(nextVisibleIndex);
        return;
      }
    }

    for (let i = anchorAllIndex - 1; i >= 0; i -= 1) {
      const previousVisibleIndex = visibleChangeIndexById.get(allChangeIds[i]);
      if (previousVisibleIndex !== undefined) {
        setCurrentChangeIndexWithOrigin(previousVisibleIndex);
        return;
      }
    }
  }, [session, setCurrentChangeIndexWithOrigin, visibleChangeIndexById, visibleChanges.length]);

  const deferredSession = useDeferredValue(session);

  const rawMergedOutput = useMemo(() => {
    if (!deferredSession) {
      return null;
    }
    return buildMergedOutput(deferredSession, { smartQuotes: false });
  }, [deferredSession]);

  const mergedOutput = useMemo(() => {
    if (!rawMergedOutput) {
      return null;
    }
    if (!smartQuotesOutput) {
      return rawMergedOutput;
    }
    return {
      ...rawMergedOutput,
      text: normalizeQuotesToCurly(rawMergedOutput.text),
    };
  }, [rawMergedOutput, smartQuotesOutput]);

  const mergedPreviewParagraphs = useMemo(() => {
    if (!rawMergedOutput) {
      return [];
    }
    if (smartQuotesOutput) {
      return rawMergedOutput.paragraphTexts.map((paragraph) => normalizeQuotesToCurly(paragraph));
    }
    return rawMergedOutput.paragraphTexts;
  }, [rawMergedOutput, smartQuotesOutput]);

  const activePair = useMemo(() => {
    if (!session || !activeChange) {
      return null;
    }
    return session.paragraphPairs.find((pair) => pair.pairId === activeChange.pairId) ?? null;
  }, [session, activeChange]);

  const activeOutputParagraphIndex = useMemo(() => {
    if (!session || !activePair || !mergedOutput) {
      return -1;
    }
    const pairIndex = session.paragraphPairs.findIndex((pair) => pair.pairId === activePair.pairId);
    if (pairIndex < 0) {
      return -1;
    }
    const mapped = mergedOutput.pairOutputIndexes[pairIndex];
    return typeof mapped === "number" ? mapped : -1;
  }, [session, activePair, mergedOutput]);

  const changesByPairId = useMemo(() => {
    const grouped = new Map<string, Change[]>();
    if (!session) {
      return grouped;
    }
    session.changes.forEach((change) => {
      const bucket = grouped.get(change.pairId) ?? [];
      bucket.push(change);
      grouped.set(change.pairId, bucket);
    });
    return grouped;
  }, [session]);

  const activePairChanges = useMemo(() => {
    if (!activePair) {
      return [];
    }
    return changesByPairId.get(activePair.pairId) ?? [];
  }, [activePair, changesByPairId]);

  const visibleDecisionCounts = useMemo(() => {
    if (!session) {
      return { accepted: 0, rejected: 0, undecided: 0 };
    }
    return countDecisions(visibleChanges, session.decisions);
  }, [session, visibleChanges]);

  const identicalPeerChangeIds = useMemo(() => {
    if (!activeChange || !session) {
      return [];
    }
    const targetKey = changeIdentityKey(activeChange);
    return session.changes
      .filter((change) => changeIdentityKey(change) === targetKey && change.changeId !== activeChange.changeId)
      .map((change) => change.changeId);
  }, [activeChange, session]);

  const identicalCountLabel = identicalPeerChangeIds.length;

  useEffect(() => {
    if (!outputRef.current || activeOutputParagraphIndex < 0) {
      return;
    }
    const block = selectionOriginRef.current === "change-list" ? "nearest" : "center";
    const targetParagraph = outputRef.current.querySelector<HTMLElement>(
      `[data-output-paragraph-index="${activeOutputParagraphIndex}"]`,
    );
    if (!targetParagraph) {
      return;
    }
    targetParagraph.scrollIntoView({ block, behavior: "auto" });
  }, [activeOutputParagraphIndex, mergedPreviewParagraphs]);

  useEffect(() => {
    selectionOriginRef.current = "default";
  }, [currentChangeIndex]);

  const handleGenerateDiff = async () => {
    if (!sourceInput.trim() || !fixedInput.trim()) {
      setInputError("Both original and fixed text are required.");
      return;
    }
    if (sourceInput.length + fixedInput.length > 1_200_000) {
      setInputError("Input is too large for this first version. Please review smaller sections.");
      return;
    }
    try {
      setIsBusy(true);
      setBusyLabel("Generating diff...");
      const nextSession = await runSessionWorkerTask({
        type: "create",
        sourceText: sourceInput,
        fixedText: fixedInput,
      });
      setSession(nextSession);
      setSmartQuotesOutput(shouldEnableSmartQuotes(sourceInput));
      setCurrentChangeIndexWithOrigin(0);
      setInputError("");
    } catch {
      setInputError("Could not generate diff.");
    } finally {
      setBusyLabel("");
      setIsBusy(false);
    }
  };

  const onLlmProgress = useCallback((progress: LlmProgress) => {
    const running = llmRunningChunksRef.current;
    const completed = llmCompletedChunksRef.current;
    const nowMs = Date.now();
    setLlmClockMs(nowMs);

    if (progress.status === "started") {
      running.clear();
      completed.clear();
    } else if (progress.status === "chunk-running" || progress.status === "chunk-retry") {
      running.add(progress.chunkIndex);
    } else if (progress.status === "chunk-complete" || progress.status === "chunk-warning") {
      running.delete(progress.chunkIndex);
      completed.add(progress.chunkIndex);
    } else if (progress.status === "completed" || progress.status === "failed") {
      running.clear();
    }

    setLlmRunState((previous) => {
      const warnings =
        progress.warning && !previous.warnings.includes(progress.warning)
          ? [...previous.warnings, progress.warning]
          : previous.warnings;
      const completedChunks = completed.size;
      const totalChunks = progress.totalChunks || previous.totalChunks;
      const runningChunks = running.size;
      const statusMessage =
        progress.status === "started" || progress.status === "completed" || progress.status === "failed"
          ? progress.message
          : "";
      return {
        status: statusMessage,
        totalChunks,
        completedChunks,
        runningChunks,
        startedAtMs: progress.status === "started" ? nowMs : previous.startedAtMs,
        warnings,
        failedChunks: previous.failedChunks,
      };
    });
  }, []);

  useEffect(() => {
    const shouldTick =
      isBusy &&
      llmRunState.totalChunks > 0 &&
      llmRunState.completedChunks < llmRunState.totalChunks &&
      llmRunState.startedAtMs !== null;
    if (!shouldTick) {
      return;
    }
    const intervalId = window.setInterval(() => {
      setLlmClockMs(Date.now());
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [isBusy, llmRunState.completedChunks, llmRunState.startedAtMs, llmRunState.totalChunks]);

  const llmEtaSeconds = useMemo(() => {
    if (!llmRunState.startedAtMs || llmRunState.totalChunks <= 0 || llmRunState.completedChunks <= 0) {
      return null;
    }
    if (llmRunState.completedChunks >= llmRunState.totalChunks) {
      return 0;
    }
    const elapsedSeconds = Math.max(1, (llmClockMs - llmRunState.startedAtMs) / 1000);
    const chunksPerSecond = llmRunState.completedChunks / elapsedSeconds;
    if (!Number.isFinite(chunksPerSecond) || chunksPerSecond <= 0) {
      return null;
    }
    return Math.ceil((llmRunState.totalChunks - llmRunState.completedChunks) / chunksPerSecond);
  }, [
    llmClockMs,
    llmRunState.completedChunks,
    llmRunState.startedAtMs,
    llmRunState.totalChunks,
  ]);

  const canRunLlm = useMemo(() => {
    if (llmSettings.provider === "google") {
      return llmSettings.googleApiKey.trim().length > 0 && llmSettings.googleModel.trim().length > 0;
    }
    return llmSettings.ollamaBaseUrl.trim().length > 0 && llmSettings.ollamaModel.trim().length > 0;
  }, [llmSettings]);

  const cancelLlmGeneration = useCallback(() => {
    const controller = llmAbortControllerRef.current;
    if (!controller) {
      return;
    }
    controller.abort();
    setBusyLabel("Cancelling generation...");
    setLlmRunState((previous) => ({
      ...previous,
      status: "Cancelling generation...",
    }));
  }, []);

  const runLlmGeneration = async () => {
    if (!sourceInput.trim()) {
      setInputError("Original text is required for LLM generation.");
      return;
    }
    if (!canRunLlm) {
      setInputError("LLM provider settings are incomplete.");
      return;
    }

    setInputError("");
    setLlmRunState({
      status: "Preparing generation...",
      totalChunks: 0,
      completedChunks: 0,
      runningChunks: 0,
      startedAtMs: Date.now(),
      warnings: [],
      failedChunks: [],
    });
    setLlmClockMs(Date.now());
    llmRunningChunksRef.current.clear();
    llmCompletedChunksRef.current.clear();
    const controller = new AbortController();
    llmAbortControllerRef.current = controller;

    try {
      setIsBusy(true);
      setIsLlmGenerating(true);
      setBusyLabel("Generating fixed text...");
      const result = await generateFixedTextFromLlm({
        sourceText: sourceInput,
        settings: llmSettings,
        onProgress: onLlmProgress,
        signal: controller.signal,
      });
      setFixedInput(result.text);
      setLlmRunState((previous) => ({
        ...previous,
        status: "Generation complete. Fixed text updated.",
        warnings: [...previous.warnings, ...result.warnings.filter((entry) => !previous.warnings.includes(entry))],
        failedChunks: result.failedChunks,
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown generation error.";
      const isCancelled = controller.signal.aborted || /cancelled/i.test(message);
      setLlmRunState((previous) => ({
        ...previous,
        status: isCancelled ? "Generation cancelled." : `Generation failed: ${message}`,
        runningChunks: 0,
      }));
      llmRunningChunksRef.current.clear();
      if (!isCancelled) {
        setInputError(`LLM generation failed: ${message}`);
      }
    } finally {
      llmAbortControllerRef.current = null;
      setBusyLabel("");
      setIsLlmGenerating(false);
      setIsBusy(false);
    }
  };

  const probeOllama = async () => {
    setIsOllamaProbeBusy(true);
    setOllamaProbeStatus("Probing Ollama...");
    const result = await probeOllamaConnection(llmSettings.ollamaBaseUrl);
    setOllamaProbeStatus(result.message);
    setIsOllamaProbeBusy(false);
  };

  const handleDecision = (decision: Decision) => {
    if (!activeChange || !session || decision === "undecided") {
      return;
    }
    setDecision(activeChange.changeId, decision);
    if (visibleChanges.length > 0) {
      const projectedDecisions = {
        ...session.decisions,
        [activeChange.changeId]: decision,
      };
      const nextIndex = skipDecidedOnAdvance
        ? findNextUndecidedIndex(visibleChanges, projectedDecisions, currentChangeIndex)
        : Math.min(currentChangeIndex + 1, visibleChanges.length - 1);
      setCurrentChangeIndexWithOrigin(nextIndex);
    }
  };

  const applyDecisionToIdentical = (decision: Exclude<Decision, "undecided">) => {
    if (!activeChange || !session) {
      return;
    }
    if (identicalPeerChangeIds.length === 0) {
      return;
    }
    const targetChangeIds = [activeChange.changeId, ...identicalPeerChangeIds];

    setDecisions(targetChangeIds, decision);

    if (visibleChanges.length > 0) {
      const projectedDecisions = { ...session.decisions };
      targetChangeIds.forEach((changeId) => {
        projectedDecisions[changeId] = decision;
      });
      const nextIndex = skipDecidedOnAdvance
        ? findNextUndecidedIndex(visibleChanges, projectedDecisions, currentChangeIndex)
        : Math.min(currentChangeIndex + 1, visibleChanges.length - 1);
      setCurrentChangeIndexWithOrigin(nextIndex);
    }
  };

  const jump = (delta: number) => {
    if (visibleChanges.length === 0) {
      return;
    }
    setCurrentChangeIndexWithOrigin(Math.max(0, Math.min(currentChangeIndex + delta, visibleChanges.length - 1)));
  };

  const selectVisibleChangeById = (changeId: string) => {
    const nextIndex = visibleChangeIndexById.get(changeId);
    if (nextIndex !== undefined) {
      setCurrentChangeIndexWithOrigin(nextIndex);
    }
  };

  const jumpToFirstUndecided = () => {
    if (!session || visibleChanges.length === 0) {
      return;
    }
    const target = findFirstUndecidedIndex(visibleChanges, session.decisions);
    if (target >= 0) {
      setCurrentChangeIndexWithOrigin(target);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isBusy) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT")) {
        return;
      }
      const lower = event.key.toLowerCase();
      if (lower === "a") {
        handleDecision("accepted");
      } else if (lower === "r") {
        handleDecision("rejected");
      } else if (lower === "j") {
        jump(-1);
      } else if (lower === "k") {
        jump(1);
      } else {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeChange, currentChangeIndex, visibleChanges.length, session, skipDecidedOnAdvance, isBusy]);

  const copyMergedText = async () => {
    if (!mergedOutput) {
      return;
    }
    await navigator.clipboard.writeText(mergedOutput.text);
  };

  const exportMergedText = () => {
    if (!mergedOutput) {
      return;
    }
    const blob = new Blob([mergedOutput.text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "merged-output.txt";
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportSession = () => {
    if (!session) {
      return;
    }
    const blob = new Blob([JSON.stringify(session, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "review-session.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const importSession = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    try {
      setIsBusy(true);
      setBusyLabel("Importing session...");
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof parsed.sourceText !== "string" ||
        typeof parsed.fixedText !== "string" ||
        !Array.isArray(parsed.changes) ||
        !Array.isArray(parsed.paragraphPairs)
      ) {
        throw new Error("Invalid session schema");
      }
      const rebuilt = await runSessionWorkerTask({ type: "rebuild", session: parsed as ReviewSession });
      setSession(rebuilt);
      setCurrentChangeIndexWithOrigin(0);
      setSourceInput(rebuilt.sourceText);
      setFixedInput(rebuilt.fixedText);
      setSmartQuotesOutput(shouldEnableSmartQuotes(rebuilt.sourceText));
      setInputError("");
    } catch {
      setInputError("Could not import session JSON.");
    } finally {
      event.target.value = "";
      setBusyLabel("");
      setIsBusy(false);
    }
  };

  const resetSession = () => {
    setSession(null);
    setCurrentChangeIndexWithOrigin(0);
    setFocusMode(false);
  };

  return (
    <div className={`app-shell ${isFocusModeActive ? "focus-mode-active" : ""}`}>
      {!isFocusModeActive && (
        <>
          <header className="hero">
            <h1>Grammar Change Reviewer</h1>
            <p>Paste original and fixed text, review token-level edits, then export merged output.</p>
          </header>

          <section className="input-grid">
            <div className="panel">
              <h2>Original Text</h2>
              <textarea value={sourceInput} onChange={(event) => setSourceInput(event.target.value)} />
            </div>
            <div className="panel">
              <div className="panel-header-controls fixed-input-header">
                <h2>Fixed Text</h2>
                <button type="button" onClick={() => setIsLlmModalOpen(true)} disabled={isBusy}>
                  Generate with AI
                </button>
              </div>
              <textarea value={fixedInput} onChange={(event) => setFixedInput(event.target.value)} />
            </div>
          </section>

          <div className="toolbar">
            <button onClick={() => void handleGenerateDiff()} disabled={isBusy}>Generate Diff</button>
            {session && <button onClick={resetSession} disabled={isBusy}>Start new review</button>}
            {session && (
              <button onClick={() => setFocusMode(true)} disabled={isBusy}>
                Focus mode
              </button>
            )}
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={showWhitespaceChanges}
                onChange={(event) => toggleWhitespaceChanges(event.target.checked)}
                disabled={isBusy}
              />
              Show whitespace-only changes
            </label>
            {isBusy && <span className="busy-text">{busyLabel || "Working..."}</span>}
            {inputError && <span className="error-text">{inputError}</span>}
          </div>
        </>
      )}

      {session && !isFocusModeActive && (
        <div className="review-layout">
          <section className="panel reviewer-panel">
            <div className="panel-header">
              <h2>Review</h2>
              <span>
                {visibleChanges.length === 0 ? "No visible changes" : `Change ${currentChangeIndex + 1} / ${visibleChanges.length}`}
              </span>
            </div>
            <div className="review-controls">
              <div className="review-control-row">
                <button onClick={() => jump(-1)} disabled={isBusy}>Prev (J)</button>
                <button onClick={() => jump(1)} disabled={isBusy}>Next (K)</button>
                <button onClick={jumpToFirstUndecided} disabled={isBusy || visibleDecisionCounts.undecided === 0}>
                  Jump to first undecided
                </button>
                <div className="diff-mode-toggle" role="group" aria-label="Diff view mode">
                  <button
                    className={diffViewMode === "side-by-side" ? "mode-active" : ""}
                    onClick={() => setDiffViewMode("side-by-side")}
                    disabled={isBusy}
                  >
                    Side-by-side
                  </button>
                  <button
                    className={diffViewMode === "inline" ? "mode-active" : ""}
                    onClick={() => setDiffViewMode("inline")}
                    disabled={isBusy}
                  >
                    Inline
                  </button>
                  <button
                    className={diffViewMode === "stacked" ? "mode-active" : ""}
                    onClick={() => setDiffViewMode("stacked")}
                    disabled={isBusy}
                  >
                    Stacked
                  </button>
                </div>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={skipDecidedOnAdvance}
                    onChange={(event) => setSkipDecidedOnAdvance(event.target.checked)}
                    disabled={isBusy}
                  />
                  Skip decided on auto-advance
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={hideOuterHtmlDiff}
                    onChange={(event) => setHideOuterHtmlDiff(event.target.checked)}
                    disabled={isBusy}
                  />
                  Hide outer HTML in diff
                </label>
              </div>
              <div className="review-control-row">
                <button className="btn-accept" onClick={() => handleDecision("accepted")} disabled={isBusy || !activeChange}>
                  Accept (A)
                </button>
                <button className="btn-reject" onClick={() => handleDecision("rejected")} disabled={isBusy || !activeChange}>
                  Reject (R)
                </button>
                <button onClick={() => activeChange && setDecision(activeChange.changeId, "undecided")} disabled={isBusy || !activeChange}>
                  Undo
                </button>
              </div>
              <div className="review-control-row">
                <button className="btn-accept" onClick={() => applyDecisionToIdentical("accepted")} disabled={isBusy || !activeChange || identicalCountLabel === 0}>
                  Accept identical
                </button>
                <button className="btn-reject" onClick={() => applyDecisionToIdentical("rejected")} disabled={isBusy || !activeChange || identicalCountLabel === 0}>
                  Reject identical
                </button>
                <span className="identical-count">Identical matches: {identicalCountLabel}</span>
              </div>
            </div>

            {activePair && (
              <PairDiffView
                mode={diffViewMode}
                pair={activePair}
                changes={activePairChanges}
                decisions={session.decisions}
                activeChangeId={activeChange?.changeId ?? ""}
                selectableChangeIds={visibleChangeIdSet}
                onSelectChange={selectVisibleChangeById}
                hideOuterHtml={hideOuterHtmlDiff}
              />
            )}

            <ul ref={changeListRef} className="change-list">
              {visibleChanges.map((change, index) => {
                const decision = session.decisions[change.changeId];
                return (
                  <li
                    key={change.changeId}
                    data-change-id={change.changeId}
                    className={`${decisionClass(decision)} ${activeChange?.changeId === change.changeId ? "active-row" : ""}`}
                    onClick={() => setCurrentChangeIndexWithOrigin(index, "change-list")}
                  >
                    <span className={`change-kind kind-${change.type}`}>{change.type}</span>
                    <span className="change-text">
                      {renderDiffTokenValue(change.sourceText)} {"->"} {renderDiffTokenValue(change.fixedText)}
                    </span>
                    <span className="decision-word">{decision}</span>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="panel output-panel">
            <h2>Merged Output</h2>
            {mergedOutput && (
              <p className="counts">
                Accepted: {visibleDecisionCounts.accepted} | Rejected: {visibleDecisionCounts.rejected} | Undecided:{" "}
                {visibleDecisionCounts.undecided}
              </p>
            )}
            <div className="output-actions">
              <button onClick={() => void copyMergedText()} disabled={isBusy}>Copy</button>
              <button onClick={exportMergedText} disabled={isBusy}>Export .txt</button>
              <button onClick={exportSession} disabled={isBusy}>Export session .json</button>
              <button onClick={() => importInputRef.current?.click()} disabled={isBusy}>Import session .json</button>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={smartQuotesOutput}
                  onChange={(event) => setSmartQuotesOutput(event.target.checked)}
                  disabled={isBusy}
                />
                Smart curly quotes in output
              </label>
            </div>
            <div className="bulk-actions">
              <span className="bulk-actions-label">Bulk actions</span>
              <button className="btn-accept" onClick={() => setAllUndecidedTo("accepted")} disabled={isBusy || visibleDecisionCounts.undecided === 0}>
                Accept all remaining
              </button>
              <button className="btn-reject" onClick={() => setAllUndecidedTo("rejected")} disabled={isBusy || visibleDecisionCounts.undecided === 0}>
                Reject all remaining
              </button>
            </div>
            <div ref={outputRef} className="output-area output-preview">
              {mergedPreviewParagraphs.map((paragraphText, index) => (
                <p
                  key={`merged-paragraph-${index}`}
                  data-output-paragraph-index={index}
                  className={`output-paragraph ${index === activeOutputParagraphIndex ? "active-output-paragraph" : ""}`}
                >
                  {paragraphText || "\u00A0"}
                </p>
              ))}
            </div>
          </section>
        </div>
      )}

      {session && isFocusModeActive && (
        <>
          <div className="focus-layout">
            <section className="panel focus-list-panel">
              <div className="panel-header">
                <h2>Changes</h2>
                <div className="panel-header-count">{visibleChanges.length}</div>
              </div>
              <div className="focus-list-toolbar">
                <label className="checkbox-row switch-row compact-checkbox" title="Show whitespace-only changes">
                  <input
                    type="checkbox"
                    checked={showWhitespaceChanges}
                    onChange={(event) => toggleWhitespaceChanges(event.target.checked)}
                    disabled={isBusy}
                  />
                  <span>Whitespace-only</span>
                </label>
              </div>
              <ul ref={changeListRef} className="change-list focus-change-list">
                {visibleChanges.map((change, index) => {
                  const decision = session.decisions[change.changeId];
                  return (
                    <li
                      key={change.changeId}
                      data-change-id={change.changeId}
                      className={`${decisionClass(decision)} ${activeChange?.changeId === change.changeId ? "active-row" : ""}`}
                      onClick={() => setCurrentChangeIndexWithOrigin(index, "change-list")}
                    >
                      <span className={`change-kind kind-${change.type}`} title={change.type} aria-label={change.type}>
                        {changeTypeMark(change.type)}
                      </span>
                      <span className="change-text">
                        {renderDiffTokenValue(change.sourceText)} {"->"} {renderDiffTokenValue(change.fixedText)}
                      </span>
                      <span className="decision-mark" title={decision} aria-label={decision}>
                        {decisionMark(decision)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>

            <section className="panel focus-diff-panel">
              <div className="panel-header">
                <h2>Diff</h2>
                <span>
                  {visibleChanges.length === 0 ? "No visible changes" : `Change ${currentChangeIndex + 1} / ${visibleChanges.length}`}
                </span>
              </div>
              <div className="diff-mode-toolbar">
                <div className="diff-mode-toggle" role="group" aria-label="Diff view mode">
                  <button
                    className={diffViewMode === "side-by-side" ? "mode-active" : ""}
                    onClick={() => setDiffViewMode("side-by-side")}
                    disabled={isBusy}
                  >
                    Side-by-side
                  </button>
                  <button
                    className={diffViewMode === "inline" ? "mode-active" : ""}
                    onClick={() => setDiffViewMode("inline")}
                    disabled={isBusy}
                  >
                    Inline
                  </button>
                  <button
                    className={diffViewMode === "stacked" ? "mode-active" : ""}
                    onClick={() => setDiffViewMode("stacked")}
                    disabled={isBusy}
                  >
                    Stacked
                  </button>
                </div>
                <label className="checkbox-row compact-checkbox">
                  <input
                    type="checkbox"
                    checked={hideOuterHtmlDiff}
                    onChange={(event) => setHideOuterHtmlDiff(event.target.checked)}
                    disabled={isBusy}
                  />
                  Hide outer HTML
                </label>
              </div>
              {activePair && (
                <PairDiffView
                  mode={diffViewMode}
                  pair={activePair}
                  changes={activePairChanges}
                  decisions={session.decisions}
                  activeChangeId={activeChange?.changeId ?? ""}
                  selectableChangeIds={visibleChangeIdSet}
                  onSelectChange={selectVisibleChangeById}
                  hideOuterHtml={hideOuterHtmlDiff}
                />
              )}
            </section>

            <section className="panel focus-output-panel">
              <h2>Merged Output</h2>
              {mergedOutput && (
                <p className="counts">
                  Accepted: {visibleDecisionCounts.accepted} | Rejected: {visibleDecisionCounts.rejected} | Undecided:{" "}
                  {visibleDecisionCounts.undecided}
                </p>
              )}
              <div className="output-actions">
                <button onClick={() => void copyMergedText()} disabled={isBusy}>Copy</button>
                <button onClick={exportMergedText} disabled={isBusy}>Export .txt</button>
                <button onClick={exportSession} disabled={isBusy}>Export session .json</button>
                <button onClick={() => importInputRef.current?.click()} disabled={isBusy}>Import session .json</button>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={smartQuotesOutput}
                    onChange={(event) => setSmartQuotesOutput(event.target.checked)}
                    disabled={isBusy}
                  />
                  Smart curly quotes in output
                </label>
              </div>
              <div className="bulk-actions">
                <span className="bulk-actions-label">Bulk actions</span>
                <button className="btn-accept" onClick={() => setAllUndecidedTo("accepted")} disabled={isBusy || visibleDecisionCounts.undecided === 0}>
                  Accept all remaining
                </button>
                <button className="btn-reject" onClick={() => setAllUndecidedTo("rejected")} disabled={isBusy || visibleDecisionCounts.undecided === 0}>
                  Reject all remaining
                </button>
              </div>
              <div ref={outputRef} className="output-area output-preview focus-output-area">
                {mergedPreviewParagraphs.map((paragraphText, index) => (
                  <p
                    key={`focus-merged-paragraph-${index}`}
                    data-output-paragraph-index={index}
                    className={`output-paragraph ${index === activeOutputParagraphIndex ? "active-output-paragraph" : ""}`}
                  >
                    {paragraphText || "\u00A0"}
                  </p>
                ))}
              </div>
            </section>
          </div>

          <div className="focus-dock">
            <span className="focus-dock-status">
              {visibleChanges.length === 0 ? "No visible changes" : `Change ${currentChangeIndex + 1} / ${visibleChanges.length}`}
            </span>
            <button onClick={() => jump(-1)} disabled={isBusy}>Prev (J)</button>
            <button onClick={() => jump(1)} disabled={isBusy}>Next (K)</button>
            <button onClick={jumpToFirstUndecided} disabled={isBusy || visibleDecisionCounts.undecided === 0}>
              First undecided
            </button>
            <button className="btn-accept" onClick={() => handleDecision("accepted")} disabled={isBusy || !activeChange}>
              Accept (A)
            </button>
            <button className="btn-reject" onClick={() => handleDecision("rejected")} disabled={isBusy || !activeChange}>
              Reject (R)
            </button>
            <button onClick={() => activeChange && setDecision(activeChange.changeId, "undecided")} disabled={isBusy || !activeChange}>
              Undo
            </button>
            <button className="btn-accept" onClick={() => applyDecisionToIdentical("accepted")} disabled={isBusy || !activeChange || identicalCountLabel === 0}>
              Accept identical ({identicalCountLabel})
            </button>
            <button className="btn-reject" onClick={() => applyDecisionToIdentical("rejected")} disabled={isBusy || !activeChange || identicalCountLabel === 0}>
              Reject identical ({identicalCountLabel})
            </button>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={skipDecidedOnAdvance}
                onChange={(event) => setSkipDecidedOnAdvance(event.target.checked)}
                disabled={isBusy}
              />
              Skip decided
            </label>
            <button onClick={() => setFocusMode(false)} disabled={isBusy}>Exit focus</button>
            {isBusy && <span className="busy-text">{busyLabel || "Working..."}</span>}
            {inputError && <span className="error-text">{inputError}</span>}
          </div>
        </>
      )}

      {isLlmModalOpen && !isFocusModeActive && (
        <div className="modal-backdrop" role="presentation" onClick={() => !isBusy && setIsLlmModalOpen(false)}>
          <section
            className="modal-panel llm-modal"
            role="dialog"
            aria-modal="true"
            aria-label="LLM generation settings"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="panel-header">
              <h2>LLM Fixed Text Settings</h2>
              <button type="button" onClick={() => setIsLlmModalOpen(false)} disabled={isBusy}>
                Close
              </button>
            </div>

            <div className="llm-grid">
              <label className="llm-field">
                <span>Provider</span>
                <select
                  value={llmSettings.provider}
                  onChange={(event) =>
                    setLlmSettings((previous) => ({
                      ...previous,
                      provider: event.target.value === "ollama" ? "ollama" : "google",
                    }))
                  }
                  disabled={isBusy}
                >
                  <option value="google">Google AI Studio</option>
                  <option value="ollama">Ollama</option>
                </select>
              </label>

              {llmSettings.provider === "google" ? (
                <>
                  <label className="llm-field">
                    <span>Google API key</span>
                    <input
                      type="password"
                      value={llmSettings.googleApiKey}
                      onChange={(event) =>
                        setLlmSettings((previous) => ({
                          ...previous,
                          googleApiKey: event.target.value,
                        }))
                      }
                      placeholder="AIza..."
                      disabled={isBusy}
                    />
                  </label>
                  <label className="llm-field">
                    <span>Google model</span>
                    <input
                      value={llmSettings.googleModel}
                      onChange={(event) =>
                        setLlmSettings((previous) => ({
                          ...previous,
                          googleModel: event.target.value,
                        }))
                      }
                      disabled={isBusy}
                    />
                  </label>
                  <div className="llm-rate-grid">
                    <label className="llm-field">
                      <span>Google RPM</span>
                      <input
                        type="number"
                        min={1}
                        value={llmSettings.googleRateLimits.rpm}
                        onChange={(event) =>
                          setLlmSettings((previous) => ({
                            ...previous,
                            googleRateLimits: {
                              ...previous.googleRateLimits,
                              rpm: Number.isFinite(Number(event.target.value))
                                ? Math.max(1, Number(event.target.value))
                                : previous.googleRateLimits.rpm,
                            },
                          }))
                        }
                        disabled={isBusy}
                      />
                    </label>
                    <label className="llm-field">
                      <span>Google TPM</span>
                      <input
                        type="number"
                        min={1}
                        value={llmSettings.googleRateLimits.tpm}
                        onChange={(event) =>
                          setLlmSettings((previous) => ({
                            ...previous,
                            googleRateLimits: {
                              ...previous.googleRateLimits,
                              tpm: Number.isFinite(Number(event.target.value))
                                ? Math.max(1, Number(event.target.value))
                                : previous.googleRateLimits.tpm,
                            },
                          }))
                        }
                        disabled={isBusy}
                      />
                    </label>
                    <label className="llm-field">
                      <span>Google RPD</span>
                      <input
                        type="number"
                        min={1}
                        value={llmSettings.googleRateLimits.rpd}
                        onChange={(event) =>
                          setLlmSettings((previous) => ({
                            ...previous,
                            googleRateLimits: {
                              ...previous.googleRateLimits,
                              rpd: Number.isFinite(Number(event.target.value))
                                ? Math.max(1, Number(event.target.value))
                                : previous.googleRateLimits.rpd,
                            },
                          }))
                        }
                        disabled={isBusy}
                      />
                    </label>
                  </div>
                </>
              ) : (
                <>
                  <label className="llm-field">
                    <span>Ollama base URL</span>
                    <input
                      value={llmSettings.ollamaBaseUrl}
                      onChange={(event) =>
                        setLlmSettings((previous) => ({
                          ...previous,
                          ollamaBaseUrl: event.target.value,
                        }))
                      }
                      placeholder="http://localhost:11434"
                      disabled={isBusy}
                    />
                  </label>
                  <label className="llm-field">
                    <span>Ollama model</span>
                    <select
                      value={llmSettings.ollamaModel}
                      onChange={(event) =>
                        setLlmSettings((previous) => ({
                          ...previous,
                          ollamaModel: event.target.value,
                        }))
                      }
                      disabled={isBusy}
                    >
                      {OLLAMA_MODELS.map((model) => (
                        <option key={model} value={model}>
                          {model}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={llmSettings.ollamaDisableThinking}
                      onChange={(event) =>
                        setLlmSettings((previous) => ({
                          ...previous,
                          ollamaDisableThinking: event.target.checked,
                        }))
                      }
                      disabled={isBusy}
                    />
                    Disable thinking (if supported)
                  </label>
                  <div className="llm-field llm-inline-actions">
                    <span>Connection</span>
                    <div className="llm-inline-controls">
                      <button type="button" onClick={() => void probeOllama()} disabled={isBusy || isOllamaProbeBusy}>
                        {isOllamaProbeBusy ? "Probing..." : "Probe Ollama"}
                      </button>
                      <span className="busy-text">{ollamaProbeStatus}</span>
                    </div>
                  </div>
                </>
              )}

              <label className="llm-field llm-field-narrow">
                <span>Chunk target chars</span>
                <input
                  type="number"
                  min={120}
                  max={1200}
                  value={llmSettings.chunkTargetChars}
                  onChange={(event) =>
                    setLlmSettings((previous) => ({
                      ...previous,
                      chunkTargetChars: Number.isFinite(Number(event.target.value))
                        ? Math.max(120, Number(event.target.value))
                        : previous.chunkTargetChars,
                    }))
                  }
                  disabled={isBusy}
                />
              </label>

              <label className="llm-field llm-field-narrow">
                <span>Context chunks/side</span>
                <input
                  type="number"
                  min={0}
                  max={4}
                  value={llmSettings.contextWindowChunks}
                  onChange={(event) =>
                    setLlmSettings((previous) => ({
                      ...previous,
                      contextWindowChunks: Number.isFinite(Number(event.target.value))
                        ? Math.max(0, Math.min(4, Number(event.target.value)))
                        : previous.contextWindowChunks,
                    }))
                  }
                  disabled={isBusy}
                />
              </label>

              <label className="llm-field llm-field-narrow">
                <span>Request concurrency</span>
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={llmSettings.requestConcurrency}
                  onChange={(event) =>
                    setLlmSettings((previous) => ({
                      ...previous,
                      requestConcurrency: Number.isFinite(Number(event.target.value))
                        ? Math.max(1, Math.min(8, Number(event.target.value)))
                        : previous.requestConcurrency,
                    }))
                  }
                  disabled={isBusy}
                />
              </label>

              <label className="llm-field llm-field-narrow">
                <span>Retries per chunk</span>
                <input
                  type="number"
                  min={0}
                  max={8}
                  value={llmSettings.maxChunkRetries}
                  onChange={(event) =>
                    setLlmSettings((previous) => ({
                      ...previous,
                      maxChunkRetries: Number.isFinite(Number(event.target.value))
                        ? Math.max(0, Math.min(8, Number(event.target.value)))
                        : previous.maxChunkRetries,
                    }))
                  }
                  disabled={isBusy}
                />
              </label>

              <label className="llm-field">
                <span>Grammar strictness</span>
                <select
                  value={llmSettings.instructions.strictness}
                  onChange={(event) =>
                    setLlmSettings((previous) => ({
                      ...previous,
                      instructions: {
                        ...previous.instructions,
                        strictness:
                          event.target.value === "low" || event.target.value === "high"
                            ? event.target.value
                            : "medium",
                      },
                    }))
                  }
                  disabled={isBusy}
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </select>
              </label>

              <div className="llm-options">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={llmSettings.instructions.enableSpelling}
                    onChange={(event) =>
                      setLlmSettings((previous) => ({
                        ...previous,
                        instructions: {
                          ...previous.instructions,
                          enableSpelling: event.target.checked,
                        },
                      }))
                    }
                    disabled={isBusy}
                  />
                  Spelling preference
                </label>
                <select
                  value={llmSettings.instructions.spellingMode}
                  onChange={(event) =>
                    setLlmSettings((previous) => ({
                      ...previous,
                      instructions: {
                        ...previous.instructions,
                        spellingMode: event.target.value === "british" ? "british" : "american",
                      },
                    }))
                  }
                  disabled={isBusy || !llmSettings.instructions.enableSpelling}
                >
                  <option value="american">American</option>
                  <option value="british">British</option>
                </select>
              </div>

              <div className="llm-options">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={llmSettings.instructions.enablePunctuation}
                    onChange={(event) =>
                      setLlmSettings((previous) => ({
                        ...previous,
                        instructions: {
                          ...previous.instructions,
                          enablePunctuation: event.target.checked,
                        },
                      }))
                    }
                    disabled={isBusy}
                  />
                  Punctuation preference
                </label>
                <select
                  value={llmSettings.instructions.punctuationMode}
                  onChange={(event) =>
                    setLlmSettings((previous) => ({
                      ...previous,
                      instructions: {
                        ...previous.instructions,
                        punctuationMode: event.target.value === "ascii" ? "ascii" : "typographical",
                      },
                    }))
                  }
                  disabled={isBusy || !llmSettings.instructions.enablePunctuation}
                >
                  <option value="typographical">Typographical</option>
                  <option value="ascii">ASCII</option>
                </select>
              </div>

              <div className="llm-options">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={llmSettings.instructions.enableUnits}
                    onChange={(event) =>
                      setLlmSettings((previous) => ({
                        ...previous,
                        instructions: {
                          ...previous.instructions,
                          enableUnits: event.target.checked,
                        },
                      }))
                    }
                    disabled={isBusy}
                  />
                  Units preference
                </label>
                <select
                  value={llmSettings.instructions.unitsMode}
                  onChange={(event) =>
                    setLlmSettings((previous) => ({
                      ...previous,
                      instructions: {
                        ...previous.instructions,
                        unitsMode: event.target.value === "imperial" ? "imperial" : "metric",
                      },
                    }))
                  }
                  disabled={isBusy || !llmSettings.instructions.enableUnits}
                >
                  <option value="metric">Metric</option>
                  <option value="imperial">Imperial</option>
                </select>
              </div>
            </div>

            <div className="llm-actions">
              <button type="button" onClick={() => void runLlmGeneration()} disabled={isBusy || !canRunLlm}>
                Generate Fixed Text
              </button>
              {isLlmGenerating && (
                <button type="button" onClick={cancelLlmGeneration}>
                  Cancel generation
                </button>
              )}
              {!canRunLlm && <span className="error-text">Complete provider credentials to run.</span>}
            </div>

            <div className="llm-progress">
              {llmRunState.totalChunks > 0 && (
                <span>
                  Processed {llmRunState.completedChunks} / {llmRunState.totalChunks} | Running{" "}
                  {llmRunState.runningChunks}
                </span>
              )}
              {llmRunState.totalChunks > 0 && llmRunState.completedChunks < llmRunState.totalChunks && (
                <span>
                  Estimated time left:{" "}
                  {llmEtaSeconds === null ? "estimating..." : `~${formatDurationShort(llmEtaSeconds)}`}
                </span>
              )}
              {llmRunState.status && <span>{llmRunState.status}</span>}
              {llmRunState.warnings.length > 0 && (
                <ul className="llm-warning-list">
                  {llmRunState.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              )}
              {llmRunState.failedChunks.length > 0 && (
                <div className="llm-failed-chunks">
                  <h3>Failed/Fallback Chunks</h3>
                  {llmRunState.failedChunks.map((failed) => (
                    <details key={`failed-chunk-${failed.chunkIndex}`} className="llm-failed-item">
                      <summary>
                        Chunk {failed.chunkIndex}: {failed.reason}
                      </summary>
                      <div className="llm-failed-content">
                        <p>
                          <strong>Original chunk</strong>
                        </p>
                        <pre>{failed.sourceText}</pre>
                        {failed.lastCandidateText && (
                          <>
                            <p>
                              <strong>Last candidate output</strong>
                            </p>
                            <pre>{failed.lastCandidateText}</pre>
                          </>
                        )}
                      </div>
                    </details>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      <input ref={importInputRef} type="file" accept=".json,application/json" className="hidden" onChange={importSession} />
    </div>
  );
}

interface TokenViewProps {
  paragraph: string;
  side: "source" | "fixed";
  changes: Change[];
  decisions: Record<string, Decision>;
  activeChangeId: string;
  selectableChangeIds: Set<string>;
  onSelectChange: (changeId: string) => void;
  hideOuterHtml: boolean;
}

interface PairDiffViewProps {
  mode: DiffViewMode;
  pair: ParagraphPair;
  changes: Change[];
  decisions: Record<string, Decision>;
  activeChangeId: string;
  selectableChangeIds: Set<string>;
  onSelectChange: (changeId: string) => void;
  hideOuterHtml: boolean;
}

function PairDiffView({
  mode,
  pair,
  changes,
  decisions,
  activeChangeId,
  selectableChangeIds,
  onSelectChange,
  hideOuterHtml,
}: PairDiffViewProps) {
  if (mode === "inline") {
    return (
      <div className="diff-side diff-inline-side">
        {pair.alignmentScore < 0.35 && <p className="warn">Low confidence paragraph alignment.</p>}
        <h3>Inline</h3>
        <div className="inline-legend" aria-hidden="true">
          <span className="inline-legend-item">
            <span className="inline-legend-mark decision-accepted">✓</span>
            Accepted
          </span>
          <span className="inline-legend-item">
            <span className="inline-legend-mark decision-rejected">✕</span>
            Rejected
          </span>
          <span className="inline-legend-item">
            <span className="inline-legend-mark decision-undecided">·</span>
            Undecided
          </span>
          <span className="inline-legend-sep">|</span>
          <span className="inline-legend-item">
            <span className="inline-legend-old">Old</span>
            →
            <span className="inline-legend-new">New</span>
          </span>
        </div>
        <InlineTokenView
          pair={pair}
          changes={changes}
          decisions={decisions}
          activeChangeId={activeChangeId}
          selectableChangeIds={selectableChangeIds}
          onSelectChange={onSelectChange}
          hideOuterHtml={hideOuterHtml}
        />
      </div>
    );
  }

  if (mode === "stacked") {
    return (
      <div className="diff-stacked">
        {pair.alignmentScore < 0.35 && <p className="warn">Low confidence paragraph alignment.</p>}
        <div className="diff-side diff-stacked-row">
          <h3>Original</h3>
          <TokenView
            paragraph={pair.sourceParagraph}
            side="source"
            changes={changes}
            decisions={decisions}
            activeChangeId={activeChangeId}
            selectableChangeIds={selectableChangeIds}
            onSelectChange={onSelectChange}
            hideOuterHtml={hideOuterHtml}
          />
        </div>
        <div className="diff-side diff-stacked-row">
          <h3>Fixed</h3>
          <TokenView
            paragraph={pair.fixedParagraph}
            side="fixed"
            changes={changes}
            decisions={decisions}
            activeChangeId={activeChangeId}
            selectableChangeIds={selectableChangeIds}
            onSelectChange={onSelectChange}
            hideOuterHtml={hideOuterHtml}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="diff-columns">
      <div className="diff-side">
        <h3>Original</h3>
        {pair.alignmentScore < 0.35 && <p className="warn">Low confidence paragraph alignment.</p>}
        <TokenView
          paragraph={pair.sourceParagraph}
          side="source"
          changes={changes}
          decisions={decisions}
          activeChangeId={activeChangeId}
          selectableChangeIds={selectableChangeIds}
          onSelectChange={onSelectChange}
          hideOuterHtml={hideOuterHtml}
        />
      </div>
      <div className="diff-side">
        <h3>Fixed</h3>
        <TokenView
          paragraph={pair.fixedParagraph}
          side="fixed"
          changes={changes}
          decisions={decisions}
          activeChangeId={activeChangeId}
          selectableChangeIds={selectableChangeIds}
          onSelectChange={onSelectChange}
          hideOuterHtml={hideOuterHtml}
        />
      </div>
    </div>
  );
}

interface InlineTokenViewProps {
  pair: ParagraphPair;
  changes: Change[];
  decisions: Record<string, Decision>;
  activeChangeId: string;
  selectableChangeIds: Set<string>;
  onSelectChange: (changeId: string) => void;
  hideOuterHtml: boolean;
}

function InlineTokenView({
  pair,
  changes,
  decisions,
  activeChangeId,
  selectableChangeIds,
  onSelectChange,
  hideOuterHtml,
}: InlineTokenViewProps) {
  const sourceTokenized = tokenizeWithOffsets(pair.sourceParagraph);
  const fixedTokenized = tokenizeWithOffsets(pair.fixedParagraph);
  const sourceTokens = sourceTokenized.tokens;
  const fixedTokens = fixedTokenized.tokens;
  const sourceHiddenMask = hideOuterHtml
    ? buildHiddenOuterTokenMask(pair.sourceParagraph, sourceTokenized.offsets)
    : sourceTokens.map(() => false);
  const ordered = [...changes].sort((a, b) => {
    const startDiff = a.sourceSpan.start - b.sourceSpan.start;
    if (startDiff !== 0) {
      return startDiff;
    }
    const sourceLenDiff = (a.sourceSpan.end - a.sourceSpan.start) - (b.sourceSpan.end - b.sourceSpan.start);
    if (sourceLenDiff !== 0) {
      return sourceLenDiff;
    }
    return a.fixedSpan.start - b.fixedSpan.start;
  });

  const nodes: ReactNode[] = [];
  let nodeIndex = 0;
  let sourceCursor = 0;

  const pushUnchanged = (from: number, to: number) => {
    if (to <= from) {
      return;
    }
    let unchangedText = "";
    for (let i = from; i < to; i += 1) {
      if (!sourceHiddenMask[i]) {
        unchangedText += sourceTokens[i];
      }
    }
    if (unchangedText.length === 0) {
      return;
    }
    nodes.push(
      <span key={`inline-unchanged-${nodeIndex}`} className="inline-unchanged">
        {unchangedText}
      </span>,
    );
    nodeIndex += 1;
  };

  ordered.forEach((change) => {
    const changeStart = Math.max(sourceCursor, change.sourceSpan.start);
    const changeEnd = Math.max(changeStart, change.sourceSpan.end);
    pushUnchanged(sourceCursor, changeStart);

    const sourceSlice = sourceTokens.slice(changeStart, changeEnd).join("");
    const fixedSlice = fixedTokens.slice(change.fixedSpan.start, change.fixedSpan.end).join("");
    const decision = decisions[change.changeId];
    const groupClass = [
      "inline-change-group",
      change.type,
      decisionClass(decision),
      change.changeId === activeChangeId ? "active-token" : "",
      selectableChangeIds.has(change.changeId) ? "clickable-token" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const handleSelect = selectableChangeIds.has(change.changeId) ? () => onSelectChange(change.changeId) : undefined;

    nodes.push(
      <span key={`inline-group-${nodeIndex}`} className={groupClass} onClick={handleSelect}>
        <span className="inline-decision-pill" title={decision} aria-label={decision}>
          {decisionMark(decision)}
        </span>
        <span className="inline-old-token">{renderInlineTokenValue(sourceSlice)}</span>
        <span className="inline-connector">→</span>
        <span className="inline-new-token">{renderInlineTokenValue(fixedSlice)}</span>
      </span>,
    );
    nodeIndex += 1;

    sourceCursor = changeEnd;
  });

  pushUnchanged(sourceCursor, sourceTokens.length);

  return <p className="token-view inline-merge-view">{nodes}</p>;
}

function TokenView({
  paragraph,
  side,
  changes,
  decisions,
  activeChangeId,
  selectableChangeIds,
  onSelectChange,
  hideOuterHtml,
}: TokenViewProps) {
  const tokenized = tokenizeWithOffsets(paragraph);
  const tokenChangeIds: string[][] = tokenized.tokens.map(() => []);
  const hiddenOuterMask = hideOuterHtml
    ? buildHiddenOuterTokenMask(paragraph, tokenized.offsets)
    : tokenized.tokens.map(() => false);
  const changeById = new Map(changes.map((change) => [change.changeId, change]));

  changes.forEach((change) => {
    const span = side === "source" ? change.sourceSpan : change.fixedSpan;
    for (let i = span.start; i < span.end; i += 1) {
      tokenChangeIds[i]?.push(change.changeId);
    }
  });

  return (
    <p className="token-view">
      {tokenized.tokens.map((token, index) => {
        const coveringIds = tokenChangeIds[index] ?? [];
        const isHiddenOuter = hideOuterHtml && hiddenOuterMask[index] && coveringIds.length === 0;
        if (isHiddenOuter) {
          return null;
        }

        const selectableIds = coveringIds.filter((changeId) => selectableChangeIds.has(changeId));
        const activeCovered = coveringIds.includes(activeChangeId);
        const primaryChangeId = activeCovered ? activeChangeId : selectableIds[0] ?? coveringIds[0] ?? null;
        const nextChangeId =
          selectableIds.find((changeId) => changeId !== activeChangeId) ??
          selectableIds[0] ??
          null;

        const classes: string[] = [];
        if (primaryChangeId) {
          const primaryChange = changeById.get(primaryChangeId);
          if (primaryChange) {
            const primaryDecision = decisions[primaryChangeId] ?? "undecided";
            classes.push(primaryChange.type, decisionClass(primaryDecision));
          }
        }
        if (activeCovered) {
          classes.push("active-token");
        }
        if (nextChangeId) {
          classes.push("clickable-token");
        }

        return (
          <span
            key={`${index}-${tokenized.offsets[index]?.start ?? 0}`}
            className={classes.join(" ")}
            onClick={nextChangeId ? () => onSelectChange(nextChangeId) : undefined}
          >
            {coveringIds.length > 0 && toVisibleWhitespace(token) !== token ? (
              <span className="whitespace-mark">{toVisibleWhitespace(token)}</span>
            ) : (
              token
            )}
          </span>
        );
      })}
    </p>
  );
}

export default App;
