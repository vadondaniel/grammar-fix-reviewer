import { describe, expect, it } from "vitest";
import { validateLlmOutput } from "./outputGuard";

describe("validateLlmOutput", () => {
  it("accepts clean plain-text output", () => {
    const result = validateLlmOutput("This are bad.", "This is bad.", "low");
    expect(result.ok).toBe(true);
  });

  it("rejects meta wrapper output", () => {
    const result = validateLlmOutput("This are bad.", "Corrected text: This is bad.", "low");
    expect(result.ok).toBe(false);
    expect(result.code).toBe("meta");
  });

  it("allows natural content that starts with 'Note:'", () => {
    const result = validateLlmOutput(
      "<p>Note: some people learn quickly.</p>",
      "<p>Note: some people learn quickly.</p>",
      "medium",
    );
    expect(result.ok).toBe(true);
  });

  it("still rejects explanatory note wrappers", () => {
    const result = validateLlmOutput("This are bad.", "Note: I corrected grammar and punctuation.", "medium");
    expect(result.ok).toBe(false);
    expect(result.code).toBe("meta");
  });

  it("blocks sentence boundary changes in low strictness", () => {
    const result = validateLlmOutput("One. Two.", "One, two.", "low");
    expect(result.ok).toBe(false);
    expect(result.code).toBe("boundary");
  });

  it("allows punctuation-only sentence boundary changes in medium strictness", () => {
    const result = validateLlmOutput("One. Two.", "One, Two.", "medium");
    expect(result.ok).toBe(true);
  });

  it("allows local rewrites in medium strictness", () => {
    const result = validateLlmOutput("One. Two.", "One and two.", "medium");
    expect(result.ok).toBe(true);
  });

  it("rejects very large rewrites by strictness limits", () => {
    const source = "The quick brown fox jumps over the lazy dog.";
    const candidate = "I completely rewrote this sentence into something entirely unrelated and much longer.";
    const result = validateLlmOutput(source, candidate, "medium");
    expect(result.ok).toBe(false);
    expect(result.code).toBe("strictness");
  });

  it("allows large rewrites when strictness checks are disabled", () => {
    const source = "The quick brown fox jumps over the lazy dog.";
    const candidate = "I completely rewrote this sentence into something entirely unrelated and much longer.";
    const result = validateLlmOutput(source, candidate, "medium", { enforceStrictnessChecks: false });
    expect(result.ok).toBe(true);
  });
});
