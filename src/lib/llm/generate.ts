import type { LlmChunkAttempt, LlmFailedChunk, LlmProgress, LlmSettings } from "../../types";
import { buildLlmChunks } from "./chunking";
import { validateHtmlStructure } from "./htmlGuard";
import { extractOuterHtmlShell, reapplyOuterHtmlShell } from "./htmlShell";
import { validateLlmOutput, type OutputValidationResult } from "./outputGuard";
import { buildChunkPrompt } from "./prompt";
import { GOOGLE_DEFAULT_MODEL, runProviderPrompt } from "./providers";

export interface GenerateFixedTextFromLlmArgs {
  sourceText: string;
  settings: LlmSettings;
  onProgress?: (progress: LlmProgress) => void;
  signal?: AbortSignal;
}

interface GenerateDependencies {
  runPrompt?: typeof runProviderPrompt;
  validateHtml?: typeof validateHtmlStructure;
}

export interface GenerateFixedTextResult {
  text: string;
  outputChunks: string[];
  warnings: string[];
  failedChunks: LlmFailedChunk[];
}

export function createDefaultLlmSettings(): LlmSettings {
  return {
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
    enableChunkTargetGrouping: true,
    requestConcurrency: 1,
    maxChunkRetries: 3,
    promptMode: "standard",
    promptFormat: "plaintext",
    enforceStrictnessChecks: true,
    enforceHtmlChecks: true,
    instructions: {
      enableStrictness: true,
      enableSpelling: false,
      spellingMode: "american",
      enablePunctuation: false,
      punctuationMode: "typographical",
      enableUnits: false,
      unitsMode: "metric",
      strictness: "medium",
    },
  };
}

export function normalizeLlmSettings(candidate: Partial<LlmSettings> | undefined | null): LlmSettings {
  const defaults = createDefaultLlmSettings();
  if (!candidate) {
    return defaults;
  }
  return {
    provider: candidate.provider === "ollama" ? "ollama" : "google",
    googleApiKey: candidate.googleApiKey ?? defaults.googleApiKey,
    googleModel: candidate.googleModel ?? defaults.googleModel,
    googleRateLimits: {
      rpm:
        typeof candidate.googleRateLimits?.rpm === "number" && Number.isFinite(candidate.googleRateLimits.rpm)
          ? Math.max(1, Math.floor(candidate.googleRateLimits.rpm))
          : defaults.googleRateLimits.rpm,
      tpm:
        typeof candidate.googleRateLimits?.tpm === "number" && Number.isFinite(candidate.googleRateLimits.tpm)
          ? Math.max(1, Math.floor(candidate.googleRateLimits.tpm))
          : defaults.googleRateLimits.tpm,
      rpd:
        typeof candidate.googleRateLimits?.rpd === "number" && Number.isFinite(candidate.googleRateLimits.rpd)
          ? Math.max(1, Math.floor(candidate.googleRateLimits.rpd))
          : defaults.googleRateLimits.rpd,
    },
    ollamaBaseUrl: candidate.ollamaBaseUrl ?? defaults.ollamaBaseUrl,
    ollamaModel: candidate.ollamaModel ?? defaults.ollamaModel,
    ollamaDisableThinking: candidate.ollamaDisableThinking ?? defaults.ollamaDisableThinking,
    chunkTargetChars:
      typeof candidate.chunkTargetChars === "number" && Number.isFinite(candidate.chunkTargetChars)
        ? candidate.chunkTargetChars
        : defaults.chunkTargetChars,
    contextWindowChunks:
      typeof candidate.contextWindowChunks === "number" && Number.isFinite(candidate.contextWindowChunks)
        ? Math.max(0, Math.min(4, Math.floor(candidate.contextWindowChunks)))
        : defaults.contextWindowChunks,
    enableChunkTargetGrouping:
      typeof candidate.enableChunkTargetGrouping === "boolean"
        ? candidate.enableChunkTargetGrouping
        : defaults.enableChunkTargetGrouping,
    requestConcurrency:
      typeof candidate.requestConcurrency === "number" && Number.isFinite(candidate.requestConcurrency)
        ? Math.max(1, Math.floor(candidate.requestConcurrency))
        : defaults.requestConcurrency,
    maxChunkRetries:
      typeof candidate.maxChunkRetries === "number" && Number.isFinite(candidate.maxChunkRetries)
        ? Math.max(0, Math.min(8, Math.floor(candidate.maxChunkRetries)))
        : defaults.maxChunkRetries,
    promptMode: candidate.promptMode === "minimal" ? "minimal" : "standard",
    promptFormat: candidate.promptFormat === "json" ? "json" : "plaintext",
    enforceStrictnessChecks:
      typeof candidate.enforceStrictnessChecks === "boolean"
        ? candidate.enforceStrictnessChecks
        : defaults.enforceStrictnessChecks,
    enforceHtmlChecks:
      typeof candidate.enforceHtmlChecks === "boolean" ? candidate.enforceHtmlChecks : defaults.enforceHtmlChecks,
    instructions: {
      enableStrictness: candidate.instructions?.enableStrictness ?? defaults.instructions.enableStrictness,
      enableSpelling: candidate.instructions?.enableSpelling ?? defaults.instructions.enableSpelling,
      spellingMode: candidate.instructions?.spellingMode === "british" ? "british" : "american",
      enablePunctuation: candidate.instructions?.enablePunctuation ?? defaults.instructions.enablePunctuation,
      punctuationMode: candidate.instructions?.punctuationMode === "ascii" ? "ascii" : "typographical",
      enableUnits: candidate.instructions?.enableUnits ?? defaults.instructions.enableUnits,
      unitsMode: candidate.instructions?.unitsMode === "imperial" ? "imperial" : "metric",
      strictness:
        candidate.instructions?.strictness === "low" || candidate.instructions?.strictness === "high"
          ? candidate.instructions.strictness
          : "medium",
    },
  };
}

function emit(
  onProgress: ((progress: LlmProgress) => void) | undefined,
  progress: Omit<LlmProgress, "warning"> & { warning?: string },
): void {
  onProgress?.(progress);
}

function retryReasonText(result: OutputValidationResult): string {
  return result.reason ?? "Response did not pass validation.";
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error("Generation cancelled.");
  }
}

function isAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if (error.name === "AbortError") {
    return true;
  }
  return /aborted|cancelled/i.test(error.message);
}

export async function generateFixedTextFromLlm(
  args: GenerateFixedTextFromLlmArgs,
  dependencies: GenerateDependencies = {},
): Promise<GenerateFixedTextResult> {
  const settings = normalizeLlmSettings(args.settings);
  const chunks = buildLlmChunks(
    args.sourceText,
    settings.chunkTargetChars,
    settings.contextWindowChunks,
    settings.enableChunkTargetGrouping,
  );
  if (chunks.length === 0) {
    return { text: args.sourceText, outputChunks: [], warnings: [], failedChunks: [] };
  }

  const runPrompt = dependencies.runPrompt ?? runProviderPrompt;
  const validateHtml = dependencies.validateHtml ?? validateHtmlStructure;
  const warnings: string[] = [];
  const failedChunks: LlmFailedChunk[] = [];
  const outputs = new Array<string>(chunks.length);
  const workerCount = Math.min(chunks.length, Math.max(1, Math.floor(settings.requestConcurrency)));
  const maxAttempts = Math.max(1, settings.maxChunkRetries + 1);
  let nextChunkIndex = 0;
  let firstFatalError: Error | null = null;

  emit(args.onProgress, {
    status: "started",
    chunkIndex: 0,
    totalChunks: chunks.length,
    attempt: 0,
    message: `Starting generation for ${chunks.length} chunk(s) at concurrency ${workerCount}.`,
  });

  const processChunk = async (chunkIndex: number): Promise<string> => {
    const chunk = chunks[chunkIndex];
    const shell = extractOuterHtmlShell(chunk.mainText);
    const modelMainChunk = shell.inner;
    assertNotAborted(args.signal);
    const chunkNumber = chunk.index + 1;
    let attempt = 1;
    let retryReason: string | undefined;
    let chunkOutput: string | null = null;
    const attemptHistory: LlmChunkAttempt[] = [];

    if (modelMainChunk.trim().length === 0) {
      emit(args.onProgress, {
        status: "chunk-complete",
        chunkIndex: chunkNumber,
        totalChunks: chunks.length,
        attempt: 1,
        message: `Chunk ${chunkNumber}/${chunks.length} complete (no editable inner text).`,
      });
      return chunk.mainText;
    }

    while (attempt <= maxAttempts) {
      assertNotAborted(args.signal);
      const status = attempt === 1 ? "chunk-running" : "chunk-retry";
      emit(args.onProgress, {
        status,
        chunkIndex: chunkNumber,
        totalChunks: chunks.length,
        attempt,
        message:
          attempt === 1
            ? `Processing chunk ${chunkNumber}/${chunks.length}...`
            : `Retrying chunk ${chunkNumber}/${chunks.length}...`,
      });

      const useContext = attempt === 1;
      const prompt = buildChunkPrompt({
        chunk: {
          ...chunk,
          mainText: modelMainChunk,
          contextBefore: useContext ? chunk.contextBefore : "",
          contextAfter: useContext ? chunk.contextAfter : "",
        },
        settings,
        retryReason,
      });

      try {
        const providerOutput = await runPrompt(settings, prompt, args.signal);
        const outputValidation = validateLlmOutput(modelMainChunk, providerOutput, settings.instructions.strictness, {
          enforceStrictnessChecks: settings.enforceStrictnessChecks,
        });
        if (!outputValidation.ok) {
          const outputFailureReason = retryReasonText(outputValidation);
          attemptHistory.push({
            attempt,
            stage: "output-validation",
            reason: outputFailureReason,
            candidateText: providerOutput,
          });
          if (attempt < maxAttempts) {
            retryReason = outputFailureReason;
            attempt += 1;
            continue;
          }
          failedChunks.push({
            chunkIndex: chunkNumber,
            reason: `Output validation failure: ${outputFailureReason}`,
            sourceText: chunk.mainText,
            lastCandidateText: providerOutput,
            attempts: attemptHistory,
          });
          chunkOutput = chunk.mainText;
          const warning = `Chunk ${chunkNumber}: kept original text after output validation failure (${outputFailureReason}).`;
          warnings.push(warning);
          emit(args.onProgress, {
            status: "chunk-warning",
            chunkIndex: chunkNumber,
            totalChunks: chunks.length,
            attempt,
            message: warning,
            warning,
          });
          break;
        }

        const outputWithShell = reapplyOuterHtmlShell(shell, outputValidation.text);
        if (settings.enforceHtmlChecks) {
          const htmlValidation = validateHtml(chunk.mainText, outputWithShell);
          if (!htmlValidation.ok) {
            const htmlFailureReason = htmlValidation.reason ?? "Output changed HTML structure.";
            attemptHistory.push({
              attempt,
              stage: "html-validation",
              reason: htmlFailureReason,
              candidateText: outputWithShell,
            });
            if (attempt < maxAttempts) {
              retryReason = htmlFailureReason;
              attempt += 1;
              continue;
            }
            failedChunks.push({
              chunkIndex: chunkNumber,
              reason: `HTML validation failure: ${htmlFailureReason}`,
              sourceText: chunk.mainText,
              lastCandidateText: outputWithShell,
              attempts: attemptHistory,
            });
            chunkOutput = chunk.mainText;
            const warning = `Chunk ${chunkNumber}: kept original text after HTML validation failure.`;
            warnings.push(warning);
            emit(args.onProgress, {
              status: "chunk-warning",
              chunkIndex: chunkNumber,
              totalChunks: chunks.length,
              attempt,
              message: warning,
              warning,
            });
            break;
          }
        }

        chunkOutput = outputWithShell;
        break;
      } catch (error) {
        if (args.signal?.aborted || isAbortError(error)) {
          throw new Error("Generation cancelled.");
        }
        const message = error instanceof Error ? error.message : "Unknown request error.";
        attemptHistory.push({
          attempt,
          stage: "request-error",
          reason: message,
        });
        if (attempt < maxAttempts) {
          retryReason = `Request failed: ${message}`;
          attempt += 1;
          continue;
        }
        throw new Error(`Chunk ${chunkNumber} failed after ${settings.maxChunkRetries} retr${settings.maxChunkRetries === 1 ? "y" : "ies"}: ${message}`);
      }
    }

    if (chunkOutput === null) {
      throw new Error(`Chunk ${chunkNumber} did not produce output.`);
    }

    emit(args.onProgress, {
      status: "chunk-complete",
      chunkIndex: chunkNumber,
      totalChunks: chunks.length,
      attempt,
      message: `Chunk ${chunkNumber}/${chunks.length} complete.`,
    });
    return chunkOutput;
  };

  const takeNextChunkIndex = (): number | null => {
    if (nextChunkIndex >= chunks.length) {
      return null;
    }
    const index = nextChunkIndex;
    nextChunkIndex += 1;
    return index;
  };

  const worker = async (): Promise<void> => {
    while (true) {
      if (firstFatalError) {
        return;
      }
      assertNotAborted(args.signal);
      const chunkIndex = takeNextChunkIndex();
      if (chunkIndex === null) {
        return;
      }
      try {
        const output = await processChunk(chunkIndex);
        outputs[chunkIndex] = output;
      } catch (error) {
        if (!firstFatalError) {
          firstFatalError = error instanceof Error ? error : new Error("Unknown generation error.");
        }
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (firstFatalError !== null) {
    const fatalError = firstFatalError as Error;
    emit(args.onProgress, {
      status: "failed",
      chunkIndex: Math.max(0, chunks.length),
      totalChunks: chunks.length,
      attempt: 1,
      message: fatalError.message || "Generation failed.",
    });
    throw fatalError;
  }

  for (let i = 0; i < outputs.length; i += 1) {
    if (typeof outputs[i] !== "string") {
      throw new Error("Generation completed with missing chunk output.");
    }
  }

  const text = outputs.join("\n\n");
  emit(args.onProgress, {
    status: "completed",
    chunkIndex: chunks.length,
    totalChunks: chunks.length,
    attempt: 1,
    message: "Generation completed.",
  });

  return { text, outputChunks: outputs.slice(), warnings, failedChunks };
}
