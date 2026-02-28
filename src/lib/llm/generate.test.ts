import { describe, expect, it } from "vitest";
import type { LlmSettings } from "../../types";
import { generateFixedTextFromLlm } from "./generate";

function createSettings(): LlmSettings {
  return {
    provider: "google",
    googleApiKey: "test-key",
    googleModel: "gemma-3-27b-it",
    googleRateLimits: {
      rpm: 30,
      tpm: 15_000,
      rpd: 14_400,
    },
    ollamaBaseUrl: "http://localhost:11434",
    ollamaModel: "gemma3",
    ollamaDisableThinking: false,
    chunkTargetChars: 120,
    contextWindowChunks: 1,
    requestConcurrency: 1,
    maxChunkRetries: 2,
    instructions: {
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

describe("generateFixedTextFromLlm", () => {
  it("processes chunks in order and emits progress", async () => {
    const source = `${"a".repeat(80)}.\n\n${"b".repeat(80)}.`;
    const statuses: string[] = [];
    let callIndex = 0;

    const result = await generateFixedTextFromLlm(
      {
        sourceText: source,
        settings: createSettings(),
        onProgress: (progress) => statuses.push(progress.status),
      },
      {
        runPrompt: async () => {
          callIndex += 1;
          return callIndex === 1 ? `${"a".repeat(80)}!` : `${"b".repeat(80)}!`;
        },
      },
    );

    expect(result.text).toBe(`${"a".repeat(80)}!\n\n${"b".repeat(80)}!`);
    expect(statuses).toContain("started");
    expect(statuses).toContain("chunk-complete");
    expect(statuses[statuses.length - 1]).toBe("completed");
  });

  it("retries once for a failed chunk request before succeeding", async () => {
    const source = `${"a".repeat(130)}.`;
    let calls = 0;

    const result = await generateFixedTextFromLlm(
      {
        sourceText: source,
        settings: createSettings(),
      },
      {
        runPrompt: async () => {
          calls += 1;
          if (calls === 1) {
            throw new Error("Temporary network issue");
          }
          return `${"a".repeat(130)}!`;
        },
      },
    );

    expect(calls).toBe(2);
    expect(result.text).toBe(`${"a".repeat(130)}!`);
  });

  it("fails the run when a chunk keeps failing after retry", async () => {
    const source = `${"a".repeat(130)}.`;

    await expect(
      generateFixedTextFromLlm(
        {
          sourceText: source,
          settings: createSettings(),
        },
        {
          runPrompt: async () => {
            throw new Error("Permanent failure");
          },
        },
      ),
    ).rejects.toThrow("failed after");
  });

  it("falls back to original chunk when html keeps failing validation", async () => {
    const source = "<div><span>Alpha</span><span>Beta</span></div>";
    let calls = 0;

    const result = await generateFixedTextFromLlm(
      {
        sourceText: source,
        settings: createSettings(),
      },
      {
        runPrompt: async () => {
          calls += 1;
          return "<span>Alpha</span><em>Beta</em>";
        },
      },
    );

    expect(calls).toBe(3);
    expect(result.warnings.length).toBe(1);
    expect(result.text).toBe(source);
  });

  it("keeps outer html shell stable while allowing inner edits", async () => {
    const source = "<div class=\"info-box\"><p>It are fine.</p></div>";
    const settings = createSettings();
    settings.chunkTargetChars = 500;

    const result = await generateFixedTextFromLlm(
      {
        sourceText: source,
        settings,
      },
      {
        runPrompt: async () => "It is fine.",
      },
    );

    expect(result.text).toBe("<div class=\"info-box\"><p>It is fine.</p></div>");
  });

  it("supports concurrent chunk processing while preserving output order", async () => {
    const settings = createSettings();
    settings.requestConcurrency = 3;
    const source = `${"a".repeat(80)}.\n\n${"b".repeat(80)}.\n\n${"c".repeat(80)}.`;
    let inFlight = 0;
    let maxInFlight = 0;

    const result = await generateFixedTextFromLlm(
      {
        sourceText: source,
        settings,
      },
      {
        runPrompt: async (_settings, prompt) => {
          const match = /MAIN_CHUNK:\n([\s\S]*?)\n\nCONTEXT_AFTER:/.exec(prompt);
          const mainChunk = (match?.[1] ?? "").trim();
          inFlight += 1;
          if (inFlight > maxInFlight) {
            maxInFlight = inFlight;
          }
          await new Promise((resolve) => setTimeout(resolve, 15));
          inFlight -= 1;
          return mainChunk;
        },
      },
    );

    expect(maxInFlight).toBeGreaterThan(1);
    expect(result.text).toBe(source);
  });

  it("cancels generation when signal is aborted", async () => {
    const source = `${"a".repeat(80)}.\n\n${"b".repeat(80)}.`;
    const statuses: string[] = [];
    const controller = new AbortController();

    const promise = generateFixedTextFromLlm(
      {
        sourceText: source,
        settings: createSettings(),
        signal: controller.signal,
        onProgress: (progress) => statuses.push(progress.status),
      },
      {
        runPrompt: async (_settings, _prompt, signal) => {
          await new Promise((resolve, reject) => {
            const timeoutId = setTimeout(resolve, 60);
            signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timeoutId);
                reject(new Error("Aborted by user"));
              },
              { once: true },
            );
          });
          return "unreachable";
        },
      },
    );

    setTimeout(() => controller.abort(), 10);

    await expect(promise).rejects.toThrow("Generation cancelled.");
    expect(statuses).toContain("failed");
  });

  it("drops context blocks on retry attempts to reduce context bleed", async () => {
    const source = `${"a".repeat(80)}.\n\n${"b".repeat(80)}.`;
    const prompts: string[] = [];
    let calls = 0;

    const result = await generateFixedTextFromLlm(
      {
        sourceText: source,
        settings: createSettings(),
      },
      {
        runPrompt: async (_settings, prompt) => {
          calls += 1;
          prompts.push(prompt);
          const mainMatch = /MAIN_CHUNK:\n([\s\S]*?)\n\nCONTEXT_AFTER:/.exec(prompt);
          const mainChunk = (mainMatch?.[1] ?? "").trim();
          if (calls === 1) {
            return "CONTEXT_AFTER:\nInjected context";
          }
          return mainChunk;
        },
      },
    );

    expect(result.text).toBe(source);
    expect(prompts[0]).not.toContain("CONTEXT_AFTER:\n[none]");
    expect(prompts[1]).toContain("CONTEXT_AFTER:\n[none]");
  });
});
