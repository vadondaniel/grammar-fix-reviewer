import { describe, expect, it } from "vitest";
import type { LlmSettings } from "../../types";
import { createGoogleRateLimiter } from "./googleRateLimiter";

function createSettings(overrides?: Partial<LlmSettings["googleRateLimits"]>): LlmSettings {
  return {
    provider: "google",
    googleApiKey: "test-key",
    googleModel: "gemma-3-27b-it",
    googleRateLimits: {
      rpm: overrides?.rpm ?? 30,
      tpm: overrides?.tpm ?? 15_000,
      rpd: overrides?.rpd ?? 14_400,
    },
    ollamaBaseUrl: "http://localhost:11434",
    ollamaModel: "gemma3",
    ollamaDisableThinking: false,
    chunkTargetChars: 300,
    contextWindowChunks: 1,
    enableChunkTargetGrouping: true,
    requestConcurrency: 1,
    maxChunkRetries: 2,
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

describe("google rate limiter", () => {
  it("waits when RPM would be exceeded", async () => {
    let now = 0;
    const sleeps: number[] = [];
    const limiter = createGoogleRateLimiter({
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
      minuteMs: 60_000,
    });

    const settings = createSettings({ rpm: 2, tpm: 100_000, rpd: 100_000 });
    await limiter.acquire(settings, "a");
    await limiter.acquire(settings, "b");
    await limiter.acquire(settings, "c");

    expect(sleeps.length).toBe(1);
    expect(sleeps[0]).toBeGreaterThanOrEqual(60_000);
  });

  it("waits when TPM would be exceeded", async () => {
    let now = 0;
    const sleeps: number[] = [];
    const limiter = createGoogleRateLimiter({
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
      minuteMs: 60_000,
    });

    const settings = createSettings({ rpm: 100, tpm: 1_000, rpd: 100_000 });
    const prompt = "x".repeat(4_000); // approx 1000 tokens
    await limiter.acquire(settings, prompt);
    await limiter.acquire(settings, prompt);

    expect(sleeps.length).toBe(1);
    expect(sleeps[0]).toBeGreaterThanOrEqual(60_000);
  });

  it("waits when RPD would be exceeded", async () => {
    let now = 0;
    const sleeps: number[] = [];
    const limiter = createGoogleRateLimiter({
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
      minuteMs: 100,
      dayMs: 1_000,
    });

    const settings = createSettings({ rpm: 100, tpm: 100_000, rpd: 2 });
    await limiter.acquire(settings, "a");
    await limiter.acquire(settings, "b");
    await limiter.acquire(settings, "c");

    expect(sleeps.length).toBe(1);
    expect(sleeps[0]).toBeGreaterThanOrEqual(1_000);
  });
});
