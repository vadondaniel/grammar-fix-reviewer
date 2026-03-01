import { describe, expect, it } from "vitest";
import { validateHtmlStructure } from "./htmlGuard";

describe("validateHtmlStructure", () => {
  it("accepts matching HTML structures", () => {
    const source = "<p>Hello <em>world</em>.</p>";
    const candidate = "<p>Hello <em>World</em>!</p>";
    const result = validateHtmlStructure(source, candidate);
    expect(result.ok).toBe(true);
  });

  it("allows inline tag changes when structural layout is preserved", () => {
    const source = "<p>Hello <em>world</em>.</p>";
    const candidate = "<p>Hello <strong>world</strong>.</p>";
    const result = validateHtmlStructure(source, candidate);
    expect(result.ok).toBe(true);
  });

  it("rejects structural layout changes", () => {
    const source = "<p>Hello <em>world</em>.</p>";
    const candidate = "Hello <em>world</em>.";
    const result = validateHtmlStructure(source, candidate);
    expect(result.ok).toBe(false);
  });

  it("rejects unbalanced HTML in candidate output", () => {
    const source = "<p>Hello <em>world</em>.</p>";
    const candidate = "<p>Hello <em>world.</p>";
    const result = validateHtmlStructure(source, candidate);
    expect(result.ok).toBe(false);
  });

  it("accepts matching partial/unbalanced source fragments", () => {
    const source = "<div class=\"info-box\"><p>Hello</p>";
    const candidate = "<div class=\"info-box\"><p>Hello!</p>";
    const result = validateHtmlStructure(source, candidate);
    expect(result.ok).toBe(true);
  });

  it("rejects added closing tags in partial source fragments", () => {
    const source = "<div class=\"info-box\"><p>Hello</p>";
    const candidate = "<div class=\"info-box\"><p>Hello!</p></div>";
    const result = validateHtmlStructure(source, candidate);
    expect(result.ok).toBe(false);
  });
});
