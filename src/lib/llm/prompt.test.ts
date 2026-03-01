import { describe, expect, it } from "vitest";
import type { LlmSettings } from "../../types";
import { buildChunkPrompt } from "./prompt";

const baseSettings: LlmSettings = {
  provider: "google",
  googleApiKey: "test",
  googleModel: "gemma-3-27b-it",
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

describe("buildChunkPrompt", () => {
  it("includes core constraints and strictness instructions", () => {
    const prompt = buildChunkPrompt({
      chunk: {
        index: 0,
        paragraphStart: 0,
        paragraphEnd: 0,
        mainText: "<p>Main</p>",
        contextBefore: "<p>Before</p>",
        contextAfter: "<p>After</p>",
      },
      settings: baseSettings,
    });

    expect(prompt).toContain("Rewrite only MAIN_CHUNK.");
    expect(prompt).toContain("Preserve HTML structure exactly");
    expect(prompt).toContain("Allowed edits: all low edits plus local readability cleanup");
    expect(prompt).not.toContain("Strictness:");
    expect(prompt).not.toContain("Strictness=");
  });

  it("omits context labels when no context exists", () => {
    const prompt = buildChunkPrompt({
      chunk: {
        index: 0,
        paragraphStart: 0,
        paragraphEnd: 0,
        mainText: "<p>Main</p>",
        contextBefore: "",
        contextAfter: "",
      },
      settings: baseSettings,
    });

    expect(prompt).not.toContain("CONTEXT_BEFORE");
    expect(prompt).not.toContain("CONTEXT_AFTER");
    expect(prompt).not.toContain("CONTEXT_*");
  });

  it("injects optional style instructions only when enabled", () => {
    const withOptions: LlmSettings = {
      ...baseSettings,
      instructions: {
        ...baseSettings.instructions,
        enableSpelling: true,
        spellingMode: "british",
        enablePunctuation: true,
        punctuationMode: "ascii",
        enableUnits: true,
        unitsMode: "imperial",
      },
    };

    const prompt = buildChunkPrompt({
      chunk: {
        index: 0,
        paragraphStart: 0,
        paragraphEnd: 0,
        mainText: "Main",
        contextBefore: "",
        contextAfter: "",
      },
      settings: withOptions,
    });

    expect(prompt).toContain("Use British spelling conventions.");
    expect(prompt).toContain("Prefer ASCII punctuation.");
    expect(prompt).toContain("Convert measurements to imperial units");
  });

  it("supports minimal JSON prompt mode", () => {
    const prompt = buildChunkPrompt({
      chunk: {
        index: 0,
        paragraphStart: 0,
        paragraphEnd: 0,
        mainText: "<p>Main</p>",
        contextBefore: "",
        contextAfter: "",
      },
      settings: {
        ...baseSettings,
        promptMode: "minimal",
        promptFormat: "json",
      },
    });

    expect(prompt).toContain("\"task\": \"grammar_fix\"");
    expect(prompt).toContain("\"mode\": \"minimal\"");
    expect(prompt).not.toContain("\"context\":");
  });

  it("can omit strictness parameter from prompt when disabled", () => {
    const prompt = buildChunkPrompt({
      chunk: {
        index: 0,
        paragraphStart: 0,
        paragraphEnd: 0,
        mainText: "Main",
        contextBefore: "",
        contextAfter: "",
      },
      settings: {
        ...baseSettings,
        instructions: {
          ...baseSettings.instructions,
          enableStrictness: false,
        },
      },
    });

    expect(prompt).not.toContain("Allowed edits:");
    expect(prompt).not.toContain("Sentence boundary policy:");
  });

  it("omits strictness fields in json prompt when strictness is disabled", () => {
    const prompt = buildChunkPrompt({
      chunk: {
        index: 0,
        paragraphStart: 0,
        paragraphEnd: 0,
        mainText: "Main",
        contextBefore: "",
        contextAfter: "",
      },
      settings: {
        ...baseSettings,
        promptFormat: "json",
        instructions: {
          ...baseSettings.instructions,
          enableStrictness: false,
        },
      },
    });

    expect(prompt).not.toContain("\"strictness\"");
    expect(prompt).not.toContain("\"strictnessInstructions\"");
  });
});
