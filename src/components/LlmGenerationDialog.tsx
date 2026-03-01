import { useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { OLLAMA_MODELS } from "../lib/llm/providers";
import type { LlmFailedChunk, LlmSettings } from "../types";

export type LlmDialogTab = "setup" | "style" | "progress";

interface LlmRunStateView {
  status: string;
  totalChunks: number;
  completedChunks: number;
  runningChunks: number;
  warnings: string[];
  failedChunks: LlmFailedChunk[];
}

interface LlmGenerationDialogProps {
  isOpen: boolean;
  isBusy: boolean;
  isLlmGenerating: boolean;
  canRun: boolean;
  llmSettings: LlmSettings;
  llmRunState: LlmRunStateView;
  llmEtaSeconds: number | null;
  ollamaProbeStatus: string;
  isOllamaProbeBusy: boolean;
  activeTab: LlmDialogTab;
  onTabChange: (tab: LlmDialogTab) => void;
  onClose: () => void;
  onRun: () => void;
  onCancel: () => void;
  onProbeOllama: () => void;
  onSettingsChange: Dispatch<SetStateAction<LlmSettings>>;
  onApplyFailedCandidate: (chunkIndex: number, candidateText: string) => void;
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

export function LlmGenerationDialog({
  isOpen,
  isBusy,
  isLlmGenerating,
  canRun,
  llmSettings,
  llmRunState,
  llmEtaSeconds,
  ollamaProbeStatus,
  isOllamaProbeBusy,
  activeTab,
  onTabChange,
  onClose,
  onRun,
  onCancel,
  onProbeOllama,
  onSettingsChange,
  onApplyFailedCandidate,
}: LlmGenerationDialogProps) {
  const [chunkTargetDraft, setChunkTargetDraft] = useState(() => String(llmSettings.chunkTargetChars));

  useEffect(() => {
    setChunkTargetDraft(String(llmSettings.chunkTargetChars));
  }, [llmSettings.chunkTargetChars, isOpen]);

  if (!isOpen) {
    return null;
  }

  const isGoogle = llmSettings.provider === "google";
  const progressPercent =
    llmRunState.totalChunks > 0
      ? Math.max(0, Math.min(100, Math.round((llmRunState.completedChunks / llmRunState.totalChunks) * 100)))
      : 0;

  const commitChunkTargetChars = () => {
    const parsed = Number(chunkTargetDraft.trim());
    if (!Number.isFinite(parsed) || parsed < 1) {
      setChunkTargetDraft(String(llmSettings.chunkTargetChars));
      return;
    }
    const nextValue = Math.floor(parsed);
    onSettingsChange((previous) => ({
      ...previous,
      chunkTargetChars: nextValue,
    }));
    setChunkTargetDraft(String(nextValue));
  };

  return (
    <div className="modal-backdrop ai-fix-backdrop" role="presentation" onClick={() => !isBusy && onClose()}>
      <section
        className="modal-panel ai-fix-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-fix-dialog-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="panel-header ai-fix-header">
          <h2 id="ai-fix-dialog-title">Generate Fixed Text</h2>
          <button type="button" onClick={onClose} disabled={isBusy}>
            Close
          </button>
        </div>

        <div className="ai-fix-tabs" role="tablist" aria-label="AI fix settings tabs">
          <button
            type="button"
            role="tab"
            id="ai-fix-tab-setup"
            aria-controls="ai-fix-panel-setup"
            aria-selected={activeTab === "setup"}
            className={`ai-fix-tab ${activeTab === "setup" ? "active" : ""}`}
            onClick={() => onTabChange("setup")}
          >
            Setup
          </button>
          <button
            type="button"
            role="tab"
            id="ai-fix-tab-style"
            aria-controls="ai-fix-panel-style"
            aria-selected={activeTab === "style"}
            className={`ai-fix-tab ${activeTab === "style" ? "active" : ""}`}
            onClick={() => onTabChange("style")}
          >
            Style
          </button>
          <button
            type="button"
            role="tab"
            id="ai-fix-tab-progress"
            aria-controls="ai-fix-panel-progress"
            aria-selected={activeTab === "progress"}
            className={`ai-fix-tab ${activeTab === "progress" ? "active" : ""}`}
            onClick={() => onTabChange("progress")}
          >
            Progress
          </button>
        </div>

        <div className="ai-fix-body">
          {activeTab === "setup" && (
            <section id="ai-fix-panel-setup" role="tabpanel" aria-labelledby="ai-fix-tab-setup" className="ai-fix-section">
              <div className="ai-fix-grid">
                <label className="ai-fix-field">
                  <span>Provider</span>
                  <select
                    value={llmSettings.provider}
                    onChange={(event) =>
                      onSettingsChange((previous) => ({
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

                {isGoogle ? (
                  <label className="ai-fix-field">
                    <span>Google model</span>
                    <input
                      value={llmSettings.googleModel}
                      onChange={(event) =>
                        onSettingsChange((previous) => ({
                          ...previous,
                          googleModel: event.target.value,
                        }))
                      }
                      disabled={isBusy}
                    />
                  </label>
                ) : (
                  <label className="ai-fix-field">
                    <span>Ollama model</span>
                    <select
                      value={llmSettings.ollamaModel}
                      onChange={(event) =>
                        onSettingsChange((previous) => ({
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
                )}

              </div>

              <details className="ai-fix-section ai-fix-details">
                <summary>Credentials and connection</summary>
                {isGoogle ? (
                  <div className="ai-fix-details-body">
                    <label className="ai-fix-field">
                      <span>Google API key</span>
                      <input
                        type="password"
                        value={llmSettings.googleApiKey}
                        onChange={(event) =>
                          onSettingsChange((previous) => ({
                            ...previous,
                            googleApiKey: event.target.value,
                          }))
                        }
                        placeholder="AIza..."
                        disabled={isBusy}
                      />
                    </label>

                    <div className="ai-fix-mini-grid">
                      <label className="ai-fix-field ai-fix-field-compact">
                        <span>Google RPM</span>
                        <input
                          type="number"
                          min={1}
                          value={llmSettings.googleRateLimits.rpm}
                          onChange={(event) =>
                            onSettingsChange((previous) => ({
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
                      <label className="ai-fix-field ai-fix-field-compact">
                        <span>Google TPM</span>
                        <input
                          type="number"
                          min={1}
                          value={llmSettings.googleRateLimits.tpm}
                          onChange={(event) =>
                            onSettingsChange((previous) => ({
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
                      <label className="ai-fix-field ai-fix-field-compact">
                        <span>Google RPD</span>
                        <input
                          type="number"
                          min={1}
                          value={llmSettings.googleRateLimits.rpd}
                          onChange={(event) =>
                            onSettingsChange((previous) => ({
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
                  </div>
                ) : (
                  <div className="ai-fix-details-body">
                    <label className="ai-fix-field">
                      <span>Ollama base URL</span>
                      <input
                        value={llmSettings.ollamaBaseUrl}
                        onChange={(event) =>
                          onSettingsChange((previous) => ({
                            ...previous,
                            ollamaBaseUrl: event.target.value,
                          }))
                        }
                        placeholder="http://localhost:11434"
                        disabled={isBusy}
                      />
                    </label>

                    <label className="checkbox-row ai-fix-checkbox-row">
                      <input
                        type="checkbox"
                        checked={llmSettings.ollamaDisableThinking}
                        onChange={(event) =>
                          onSettingsChange((previous) => ({
                            ...previous,
                            ollamaDisableThinking: event.target.checked,
                          }))
                        }
                        disabled={isBusy}
                      />
                      Disable thinking (if supported)
                    </label>

                    <div className="ai-fix-inline-actions">
                      <button type="button" onClick={onProbeOllama} disabled={isBusy || isOllamaProbeBusy}>
                        {isOllamaProbeBusy ? "Probing..." : "Probe Ollama"}
                      </button>
                      <span className="busy-text">{ollamaProbeStatus}</span>
                    </div>
                  </div>
                )}
              </details>

              <details className="ai-fix-section ai-fix-details">
                <summary>Advanced generation</summary>
                <div className="ai-fix-details-body">
                  <div className="ai-fix-mini-grid">
                    <label className="ai-fix-field ai-fix-field-compact">
                      <span>Chunk target chars</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={chunkTargetDraft}
                        onChange={(event) => setChunkTargetDraft(event.target.value)}
                        onBlur={commitChunkTargetChars}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            commitChunkTargetChars();
                          }
                        }}
                        disabled={isBusy || !llmSettings.enableChunkTargetGrouping}
                      />
                    </label>

                    <label className="ai-fix-field ai-fix-field-compact">
                      <span>Context chunks/side</span>
                      <input
                        type="number"
                        min={0}
                        max={4}
                        value={llmSettings.contextWindowChunks}
                        onChange={(event) =>
                          onSettingsChange((previous) => ({
                            ...previous,
                            contextWindowChunks: Number.isFinite(Number(event.target.value))
                              ? Math.max(0, Math.min(4, Number(event.target.value)))
                              : previous.contextWindowChunks,
                          }))
                        }
                        disabled={isBusy}
                      />
                    </label>

                    <label className="ai-fix-field ai-fix-field-compact">
                      <span>Request concurrency</span>
                      <input
                        type="number"
                        min={1}
                        max={8}
                        value={llmSettings.requestConcurrency}
                        onChange={(event) =>
                          onSettingsChange((previous) => ({
                            ...previous,
                            requestConcurrency: Number.isFinite(Number(event.target.value))
                              ? Math.max(1, Math.min(8, Number(event.target.value)))
                              : previous.requestConcurrency,
                          }))
                        }
                        disabled={isBusy}
                      />
                    </label>

                    <label className="ai-fix-field ai-fix-field-compact">
                      <span>Retries per chunk</span>
                      <input
                        type="number"
                        min={0}
                        max={8}
                        value={llmSettings.maxChunkRetries}
                        onChange={(event) =>
                          onSettingsChange((previous) => ({
                            ...previous,
                            maxChunkRetries: Number.isFinite(Number(event.target.value))
                              ? Math.max(0, Math.min(8, Number(event.target.value)))
                              : previous.maxChunkRetries,
                          }))
                        }
                        disabled={isBusy}
                      />
                    </label>

                    <label className="ai-fix-field ai-fix-field-compact">
                      <span>Prompt mode</span>
                      <select
                        value={llmSettings.promptMode}
                        onChange={(event) =>
                          onSettingsChange((previous) => ({
                            ...previous,
                            promptMode: event.target.value === "minimal" ? "minimal" : "standard",
                          }))
                        }
                        disabled={isBusy}
                      >
                        <option value="standard">Standard</option>
                        <option value="minimal">Minimal</option>
                      </select>
                    </label>

                    <label className="ai-fix-field ai-fix-field-compact">
                      <span>Prompt format</span>
                      <select
                        value={llmSettings.promptFormat}
                        onChange={(event) =>
                          onSettingsChange((previous) => ({
                            ...previous,
                            promptFormat: event.target.value === "json" ? "json" : "plaintext",
                          }))
                        }
                        disabled={isBusy}
                      >
                        <option value="plaintext">Plain text</option>
                        <option value="json">JSON</option>
                      </select>
                    </label>
                  </div>
                  <div className="ai-fix-guard-stack">
                    <label className="checkbox-row ai-fix-guard-toggle">
                      <input
                        type="checkbox"
                        checked={llmSettings.enableChunkTargetGrouping}
                        onChange={(event) =>
                          onSettingsChange((previous) => ({
                            ...previous,
                            enableChunkTargetGrouping: event.target.checked,
                          }))
                        }
                        disabled={isBusy}
                      />
                      Group short paragraphs by char target
                    </label>
                    <label className="checkbox-row ai-fix-guard-toggle">
                      <input
                        type="checkbox"
                        checked={llmSettings.enforceStrictnessChecks}
                        onChange={(event) =>
                          onSettingsChange((previous) => ({
                            ...previous,
                            enforceStrictnessChecks: event.target.checked,
                          }))
                        }
                        disabled={isBusy}
                      />
                      Enforce strictness checks
                    </label>
                    <label className="checkbox-row ai-fix-guard-toggle">
                      <input
                        type="checkbox"
                        checked={llmSettings.enforceHtmlChecks}
                        onChange={(event) =>
                          onSettingsChange((previous) => ({
                            ...previous,
                            enforceHtmlChecks: event.target.checked,
                          }))
                        }
                        disabled={isBusy}
                      />
                      Enforce HTML integrity checks
                    </label>
                  </div>
                </div>
              </details>
            </section>
          )}

          {activeTab === "style" && (
            <section id="ai-fix-panel-style" role="tabpanel" aria-labelledby="ai-fix-tab-style" className="ai-fix-section">
              <div className="ai-fix-style-stack">
                <div className="ai-fix-option-row">
                  <label className="checkbox-row ai-fix-checkbox-row">
                    <input
                      type="checkbox"
                      checked={llmSettings.instructions.enableStrictness}
                      onChange={(event) =>
                        onSettingsChange((previous) => ({
                          ...previous,
                          instructions: {
                            ...previous.instructions,
                            enableStrictness: event.target.checked,
                          },
                        }))
                      }
                      disabled={isBusy}
                    />
                    Strictness instructions
                  </label>
                  <select
                    value={llmSettings.instructions.strictness}
                    onChange={(event) =>
                      onSettingsChange((previous) => ({
                        ...previous,
                        instructions: {
                          ...previous.instructions,
                          strictness:
                            event.target.value === "low" || event.target.value === "high" ? event.target.value : "medium",
                        },
                      }))
                    }
                    disabled={isBusy || !llmSettings.instructions.enableStrictness}
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                  </select>
                </div>

                <div className="ai-fix-option-row">
                  <label className="checkbox-row ai-fix-checkbox-row">
                    <input
                      type="checkbox"
                      checked={llmSettings.instructions.enableSpelling}
                      onChange={(event) =>
                        onSettingsChange((previous) => ({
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
                      onSettingsChange((previous) => ({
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

                <div className="ai-fix-option-row">
                  <label className="checkbox-row ai-fix-checkbox-row">
                    <input
                      type="checkbox"
                      checked={llmSettings.instructions.enablePunctuation}
                      onChange={(event) =>
                        onSettingsChange((previous) => ({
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
                      onSettingsChange((previous) => ({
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

                <div className="ai-fix-option-row">
                  <label className="checkbox-row ai-fix-checkbox-row">
                    <input
                      type="checkbox"
                      checked={llmSettings.instructions.enableUnits}
                      onChange={(event) =>
                        onSettingsChange((previous) => ({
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
                      onSettingsChange((previous) => ({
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
            </section>
          )}

          {activeTab === "progress" && (
            <section id="ai-fix-panel-progress" role="tabpanel" aria-labelledby="ai-fix-tab-progress" className="ai-fix-section ai-fix-progress">
              {llmRunState.totalChunks > 0 ? (
                <p className="ai-fix-progress-line">
                  Processed {llmRunState.completedChunks} / {llmRunState.totalChunks} | Running {llmRunState.runningChunks}
                  {llmRunState.completedChunks < llmRunState.totalChunks &&
                    ` | ETA ${llmEtaSeconds === null ? "estimating..." : `~${formatDurationShort(llmEtaSeconds)}`}`}
                </p>
              ) : (
                <p className="ai-fix-progress-line">No generation run yet.</p>
              )}

              <div className="ai-fix-progressbar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent}>
                <span style={{ width: `${progressPercent}%` }} />
              </div>

              {llmRunState.status && <p className="ai-fix-lifecycle-status">{llmRunState.status}</p>}

              {llmRunState.warnings.length > 0 && (
                <details className="ai-fix-disclosure">
                  <summary>Warnings ({llmRunState.warnings.length})</summary>
                  <ul className="ai-fix-warning-list">
                    {llmRunState.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </details>
              )}

              {llmRunState.failedChunks.length > 0 && (
                <details className="ai-fix-disclosure">
                  <summary>Failed/Fallback Chunks ({llmRunState.failedChunks.length})</summary>
                  <div className="ai-fix-failed-list">
                    {llmRunState.failedChunks.map((failed) => (
                      <details key={`failed-chunk-${failed.chunkIndex}`} className="ai-fix-failed-item">
                        <summary>
                          Chunk {failed.chunkIndex}: {failed.reason}
                        </summary>
                        <div className="ai-fix-failed-content">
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
                              <div className="ai-fix-candidate-actions">
                                <button
                                  type="button"
                                  onClick={() => onApplyFailedCandidate(failed.chunkIndex, failed.lastCandidateText ?? "")}
                                  disabled={isBusy}
                                >
                                  Use last candidate
                                </button>
                              </div>
                            </>
                          )}
                          {failed.attempts && failed.attempts.length > 0 && (
                            <details className="ai-fix-attempts">
                              <summary>Attempts ({failed.attempts.length})</summary>
                              <div className="ai-fix-attempt-list">
                                {failed.attempts.map((attemptEntry, attemptIndex) => (
                                  <details
                                    key={`failed-chunk-${failed.chunkIndex}-attempt-${attemptEntry.attempt}-${attemptIndex}`}
                                    className="ai-fix-attempt-item"
                                  >
                                    <summary>
                                      Attempt {attemptEntry.attempt} [{attemptEntry.stage}] - {attemptEntry.reason}
                                    </summary>
                                    {attemptEntry.candidateText && (
                                      <>
                                        <pre>{attemptEntry.candidateText}</pre>
                                        <div className="ai-fix-candidate-actions">
                                          <button
                                            type="button"
                                            onClick={() => onApplyFailedCandidate(failed.chunkIndex, attemptEntry.candidateText ?? "")}
                                            disabled={isBusy}
                                          >
                                            Use this attempt
                                          </button>
                                        </div>
                                      </>
                                    )}
                                  </details>
                                ))}
                              </div>
                            </details>
                          )}
                        </div>
                      </details>
                    ))}
                  </div>
                </details>
              )}
            </section>
          )}
        </div>

        <div className="ai-fix-footer">
          <div className="ai-fix-footer-actions">
            <button type="button" onClick={onRun} disabled={isBusy || !canRun}>
              Fix with AI
            </button>
            {isLlmGenerating && (
              <button type="button" onClick={onCancel}>
                Cancel generation
              </button>
            )}
          </div>
          {!canRun && <span className="error-text">Complete provider credentials to run.</span>}
        </div>
      </section>
    </div>
  );
}
