import type { ChangeEvent } from "react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { createSessionFromTexts } from "./lib/diffEngine";
import { buildMergedOutput } from "./lib/merge";
import { loadPersistedState, savePersistedState } from "./lib/persistence";
import { isWhitespaceOnly, normalizeQuotesToCurly, shouldEnableSmartQuotes, splitParagraphs, tokenizeWithOffsets } from "./lib/text";
import { useReviewStore } from "./store/sessionStore";
import type { Change, Decision, ReviewSession } from "./types";
import "./styles.css";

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

function parsePixelValue(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function estimateWrappedLineCount(text: string, columns: number): number {
  const safeColumns = Math.max(1, columns);
  return text.split("\n").reduce((total, line) => total + Math.max(1, Math.ceil(line.length / safeColumns)), 0);
}

function estimateTextareaColumns(textarea: HTMLTextAreaElement): number {
  const styles = window.getComputedStyle(textarea);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) {
    return 80;
  }
  context.font = `${styles.fontStyle} ${styles.fontWeight} ${styles.fontSize} ${styles.fontFamily}`;
  const charWidth = context.measureText("M").width || 8;
  const horizontalPadding = parsePixelValue(styles.paddingLeft) + parsePixelValue(styles.paddingRight);
  const contentWidth = Math.max(1, textarea.clientWidth - horizontalPadding);
  return Math.max(1, Math.floor(contentWidth / charWidth));
}

function estimateVisibleLineCount(textarea: HTMLTextAreaElement): number {
  const styles = window.getComputedStyle(textarea);
  const fontSize = parsePixelValue(styles.fontSize) || 14;
  const explicitLineHeight = parsePixelValue(styles.lineHeight);
  const lineHeight = explicitLineHeight > 0 ? explicitLineHeight : fontSize * 1.2;
  const verticalPadding = parsePixelValue(styles.paddingTop) + parsePixelValue(styles.paddingBottom);
  const contentHeight = Math.max(1, textarea.clientHeight - verticalPadding);
  return Math.max(1, Math.floor(contentHeight / lineHeight));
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

function changeDecisionKey(change: Change): string {
  return [change.type, change.sourceText, change.fixedText, change.contextBefore, change.contextAfter].join("\u0000");
}

function changeDecisionKeyWithoutType(change: Change): string {
  return [change.sourceText, change.fixedText, change.contextBefore, change.contextAfter].join("\u0000");
}

function rebuildSessionWithCurrentEngine(session: ReviewSession): ReviewSession {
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
    const bucket = oldBuckets.get(changeDecisionKey(change)) ?? oldBucketsNoType.get(changeDecisionKeyWithoutType(change));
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

function App() {
  const [sourceInput, setSourceInput] = useState("");
  const [fixedInput, setFixedInput] = useState("");
  const [inputError, setInputError] = useState("");
  const [smartQuotesOutput, setSmartQuotesOutput] = useState(true);
  const [skipDecidedOnAdvance, setSkipDecidedOnAdvance] = useState(true);
  const [hydrated, setHydrated] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);
  const changeListRef = useRef<HTMLUListElement>(null);
  const outputRef = useRef<HTMLTextAreaElement>(null);

  const session = useReviewStore((state) => state.session);
  const currentChangeIndex = useReviewStore((state) => state.currentChangeIndex);
  const showWhitespaceChanges = useReviewStore((state) => state.showWhitespaceChanges);
  const setSession = useReviewStore((state) => state.setSession);
  const setDecision = useReviewStore((state) => state.setDecision);
  const setDecisions = useReviewStore((state) => state.setDecisions);
  const setCurrentChangeIndex = useReviewStore((state) => state.setCurrentChangeIndex);
  const setShowWhitespaceChanges = useReviewStore((state) => state.setShowWhitespaceChanges);
  const setAllUndecidedTo = useReviewStore((state) => state.setAllUndecidedTo);

  useEffect(() => {
    loadPersistedState()
      .then((persisted) => {
        if (persisted) {
          const hydratedSession = persisted.session ? rebuildSessionWithCurrentEngine(persisted.session) : null;
          setSession(hydratedSession);
          setCurrentChangeIndex(persisted.currentChangeIndex);
          setShowWhitespaceChanges(persisted.showWhitespaceChanges);
          if (typeof persisted.skipDecidedOnAdvance === "boolean") {
            setSkipDecidedOnAdvance(persisted.skipDecidedOnAdvance);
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
      })
      .finally(() => setHydrated(true));
  }, [setCurrentChangeIndex, setSession, setShowWhitespaceChanges]);

  useEffect(() => {
    if (!hydrated) {
      return;
    }
    savePersistedState({
      session,
      currentChangeIndex,
      showWhitespaceChanges,
      smartQuotesOutput,
      skipDecidedOnAdvance,
    }).catch(() => undefined);
  }, [session, currentChangeIndex, showWhitespaceChanges, smartQuotesOutput, skipDecidedOnAdvance, hydrated]);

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

  useEffect(() => {
    if (!activeChange || !changeListRef.current) {
      return;
    }
    const activeItem = changeListRef.current.querySelector<HTMLLIElement>(
      `[data-change-id="${activeChange.changeId}"]`,
    );
    activeItem?.scrollIntoView({ block: "nearest", behavior: "auto" });
  }, [activeChange]);

  useEffect(() => {
    if (visibleChanges.length === 0) {
      setCurrentChangeIndex(0);
      return;
    }
    if (currentChangeIndex >= visibleChanges.length) {
      setCurrentChangeIndex(visibleChanges.length - 1);
    }
  }, [currentChangeIndex, setCurrentChangeIndex, visibleChanges.length]);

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

  const activePair = useMemo(() => {
    if (!session || !activeChange) {
      return null;
    }
    return session.paragraphPairs.find((pair) => pair.pairId === activeChange.pairId) ?? null;
  }, [session, activeChange]);

  const activePairChanges = useMemo(() => {
    if (!session || !activePair) {
      return [];
    }
    return session.changes.filter((change) => change.pairId === activePair.pairId);
  }, [session, activePair]);

  const visibleDecisionCounts = useMemo(() => {
    if (!session) {
      return { accepted: 0, rejected: 0, undecided: 0 };
    }
    return countDecisions(visibleChanges, session.decisions);
  }, [session, visibleChanges]);

  const identicalChangeIds = useMemo(() => {
    if (!activeChange || !session) {
      return [];
    }
    const targetKey = changeIdentityKey(activeChange);
    return session.changes.filter((change) => changeIdentityKey(change) === targetKey).map((change) => change.changeId);
  }, [activeChange, session]);

  const identicalCountLabel = identicalChangeIds.length;

  useEffect(() => {
    if (!session || !activePair || !mergedOutput || !outputRef.current) {
      return;
    }
    const pairIndex = session.paragraphPairs.findIndex((pair) => pair.pairId === activePair.pairId);
    if (pairIndex < 0) {
      return;
    }
    const textarea = outputRef.current;
    const columns = estimateTextareaColumns(textarea);
    const mergedParagraphs = rawMergedOutput?.paragraphTexts ?? splitParagraphs(mergedOutput.text);
    let visualLinesBefore = 0;
    for (let i = 0; i < pairIndex && i < mergedParagraphs.length; i += 1) {
      visualLinesBefore += estimateWrappedLineCount(mergedParagraphs[i], columns);
      visualLinesBefore += 1;
    }
    const totalVisualLines = estimateWrappedLineCount(mergedOutput.text, columns);
    const visibleLines = estimateVisibleLineCount(textarea);
    const maxStartLine = Math.max(0, totalVisualLines - visibleLines);
    const targetStartLine = Math.min(maxStartLine, Math.max(0, visualLinesBefore));
    const ratio = maxStartLine > 0 ? targetStartLine / maxStartLine : 0;
    const maxScroll = Math.max(0, textarea.scrollHeight - textarea.clientHeight);
    textarea.scrollTop = Math.round(maxScroll * ratio);
  }, [activePair, mergedOutput, rawMergedOutput, session]);

  const handleGenerateDiff = () => {
    if (!sourceInput.trim() || !fixedInput.trim()) {
      setInputError("Both original and fixed text are required.");
      return;
    }
    if (sourceInput.length + fixedInput.length > 1_200_000) {
      setInputError("Input is too large for this first version. Please review smaller sections.");
      return;
    }
    const nextSession = createSessionFromTexts(sourceInput, fixedInput);
    setSession(nextSession);
    setSmartQuotesOutput(shouldEnableSmartQuotes(sourceInput));
    setCurrentChangeIndex(0);
    setInputError("");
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
      setCurrentChangeIndex(nextIndex);
    }
  };

  const applyDecisionToIdentical = (decision: Exclude<Decision, "undecided">) => {
    if (!activeChange || !session) {
      return;
    }
    if (identicalChangeIds.length === 0) {
      return;
    }

    setDecisions(identicalChangeIds, decision);

    if (visibleChanges.length > 0) {
      const projectedDecisions = { ...session.decisions };
      identicalChangeIds.forEach((changeId) => {
        projectedDecisions[changeId] = decision;
      });
      const nextIndex = skipDecidedOnAdvance
        ? findNextUndecidedIndex(visibleChanges, projectedDecisions, currentChangeIndex)
        : Math.min(currentChangeIndex + 1, visibleChanges.length - 1);
      setCurrentChangeIndex(nextIndex);
    }
  };

  const jump = (delta: number) => {
    if (visibleChanges.length === 0) {
      return;
    }
    setCurrentChangeIndex(Math.max(0, Math.min(currentChangeIndex + delta, visibleChanges.length - 1)));
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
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
        jump(1);
      } else if (lower === "k") {
        jump(-1);
      } else {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeChange, currentChangeIndex, visibleChanges.length, session, skipDecidedOnAdvance]);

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
      const rebuilt = rebuildSessionWithCurrentEngine(parsed as ReviewSession);
      setSession(rebuilt);
      setCurrentChangeIndex(0);
      setSourceInput(rebuilt.sourceText);
      setFixedInput(rebuilt.fixedText);
      setSmartQuotesOutput(shouldEnableSmartQuotes(rebuilt.sourceText));
      setInputError("");
    } catch {
      setInputError("Could not import session JSON.");
    } finally {
      event.target.value = "";
    }
  };

  const resetSession = () => {
    setSession(null);
    setCurrentChangeIndex(0);
  };

  return (
    <div className="app-shell">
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
          <h2>Fixed Text</h2>
          <textarea value={fixedInput} onChange={(event) => setFixedInput(event.target.value)} />
        </div>
      </section>

      <div className="toolbar">
        <button onClick={handleGenerateDiff}>Generate Diff</button>
        {session && <button onClick={resetSession}>Start new review</button>}
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={showWhitespaceChanges}
            onChange={(event) => setShowWhitespaceChanges(event.target.checked)}
          />
          Show whitespace-only changes
        </label>
        {inputError && <span className="error-text">{inputError}</span>}
      </div>

      {session && (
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
                <button onClick={() => jump(-1)}>Prev (K)</button>
                <button onClick={() => jump(1)}>Next (J)</button>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={skipDecidedOnAdvance}
                    onChange={(event) => setSkipDecidedOnAdvance(event.target.checked)}
                  />
                  Skip decided on auto-advance
                </label>
              </div>
              <div className="review-control-row">
                <button className="btn-accept" onClick={() => handleDecision("accepted")} disabled={!activeChange}>
                  Accept (A)
                </button>
                <button className="btn-reject" onClick={() => handleDecision("rejected")} disabled={!activeChange}>
                  Reject (R)
                </button>
                <button onClick={() => activeChange && setDecision(activeChange.changeId, "undecided")} disabled={!activeChange}>
                  Undo
                </button>
              </div>
              <div className="review-control-row">
                <button className="btn-accept" onClick={() => applyDecisionToIdentical("accepted")} disabled={!activeChange || identicalCountLabel === 0}>
                  Accept identical
                </button>
                <button className="btn-reject" onClick={() => applyDecisionToIdentical("rejected")} disabled={!activeChange || identicalCountLabel === 0}>
                  Reject identical
                </button>
                <span className="identical-count">Identical matches: {identicalCountLabel}</span>
              </div>
            </div>

            {activePair && (
              <div className="diff-columns">
                <div className="diff-side">
                  <h3>Original</h3>
                  {activePair.alignmentScore < 0.35 && <p className="warn">Low confidence paragraph alignment.</p>}
                  <TokenView
                    paragraph={activePair.sourceParagraph}
                    side="source"
                    changes={activePairChanges}
                    decisions={session.decisions}
                    activeChangeId={activeChange?.changeId ?? ""}
                  />
                </div>
                <div className="diff-side">
                  <h3>Fixed</h3>
                  <TokenView
                    paragraph={activePair.fixedParagraph}
                    side="fixed"
                    changes={activePairChanges}
                    decisions={session.decisions}
                    activeChangeId={activeChange?.changeId ?? ""}
                  />
                </div>
              </div>
            )}

            <ul ref={changeListRef} className="change-list">
              {visibleChanges.map((change, index) => {
                const decision = session.decisions[change.changeId];
                return (
                  <li
                    key={change.changeId}
                    data-change-id={change.changeId}
                    className={`${decisionClass(decision)} ${activeChange?.changeId === change.changeId ? "active-row" : ""}`}
                    onClick={() => setCurrentChangeIndex(index)}
                  >
                    <span className="change-kind">{change.type}</span>
                    <span className="change-text">
                      {change.sourceText || "∅"} {"->"} {change.fixedText || "∅"}
                    </span>
                    <span>{decision}</span>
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
              <button onClick={copyMergedText}>Copy</button>
              <button onClick={exportMergedText}>Export .txt</button>
              <button onClick={exportSession}>Export session .json</button>
              <button onClick={() => importInputRef.current?.click()}>Import session .json</button>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={smartQuotesOutput}
                  onChange={(event) => setSmartQuotesOutput(event.target.checked)}
                />
                Smart curly quotes in output
              </label>
            </div>
            <div className="bulk-actions">
              <span className="bulk-actions-label">Bulk actions</span>
              <button className="btn-accept" onClick={() => setAllUndecidedTo("accepted")} disabled={visibleDecisionCounts.undecided === 0}>
                Accept all remaining
              </button>
              <button className="btn-reject" onClick={() => setAllUndecidedTo("rejected")} disabled={visibleDecisionCounts.undecided === 0}>
                Reject all remaining
              </button>
            </div>
            <input ref={importInputRef} type="file" accept=".json,application/json" className="hidden" onChange={importSession} />
            <textarea ref={outputRef} className="output-area" readOnly value={mergedOutput?.text ?? ""} />
          </section>
        </div>
      )}
    </div>
  );
}

interface TokenViewProps {
  paragraph: string;
  side: "source" | "fixed";
  changes: Change[];
  decisions: Record<string, Decision>;
  activeChangeId: string;
}

function TokenView({ paragraph, side, changes, decisions, activeChangeId }: TokenViewProps) {
  const tokenized = tokenizeWithOffsets(paragraph);
  const tokenClasses: string[][] = tokenized.tokens.map(() => []);

  changes.forEach((change) => {
    const span = side === "source" ? change.sourceSpan : change.fixedSpan;
    const decision = decisions[change.changeId];
    for (let i = span.start; i < span.end; i += 1) {
      tokenClasses[i]?.push(change.type, decisionClass(decision));
      if (change.changeId === activeChangeId) {
        tokenClasses[i]?.push("active-token");
      }
    }
  });

  return (
    <p className="token-view">
      {tokenized.tokens.map((token, index) => (
        <span key={`${index}-${tokenized.offsets[index]?.start ?? 0}`} className={tokenClasses[index].join(" ")}>
          {token}
        </span>
      ))}
    </p>
  );
}

export default App;
