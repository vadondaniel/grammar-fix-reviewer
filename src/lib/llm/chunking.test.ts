import { describe, expect, it } from "vitest";
import { buildLlmChunks } from "./chunking";

describe("buildLlmChunks", () => {
  it("groups short neighboring paragraphs within the target size", () => {
    const source = "One.\n\nTwo words.\n\nThird.";
    const chunks = buildLlmChunks(source, 30);

    expect(chunks).toHaveLength(1);
    expect(chunks[0].mainText).toBe("One.\n\nTwo words.\n\nThird.");
  });

  it("keeps an oversized paragraph unsplit", () => {
    const bigParagraph = `<p>${"x".repeat(360)}</p>`;
    const source = `${bigParagraph}\n\n<p>Tail.</p>`;
    const chunks = buildLlmChunks(source, 300);

    expect(chunks).toHaveLength(2);
    expect(chunks[0].mainText).toBe(bigParagraph);
    expect(chunks[0].mainText.length).toBeGreaterThan(300);
  });

  it("attaches previous and next chunk text as context", () => {
    const source = "A.\n\nB.\n\nC.";
    const chunks = buildLlmChunks(source, 3);

    expect(chunks).toHaveLength(3);
    expect(chunks[1].contextBefore).toBe("A.");
    expect(chunks[1].contextAfter).toBe("C.");
  });

  it("supports a larger context window size", () => {
    const source = "A.\n\nB.\n\nC.\n\nD.\n\nE.";
    const chunks = buildLlmChunks(source, 1, 2);

    expect(chunks).toHaveLength(5);
    expect(chunks[2].contextBefore).toBe("A.\n\nB.");
    expect(chunks[2].contextAfter).toBe("D.\n\nE.");
  });

  it("keeps structural boundary paragraphs in separate chunks", () => {
    const source =
      "<p>Before.</p>\n\n" +
      "</div>\n\n" +
      "<div class=\"info-box\">\n  <h4>Title</h4>\n\n" +
      "<p>After.</p>";

    const chunks = buildLlmChunks(source, 1000);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks.some((chunk) => chunk.mainText.includes("<h4>Title</h4>"))).toBe(true);
    const mixed = chunks.find(
      (chunk) => chunk.mainText.includes("<p>Before.</p>") && chunk.mainText.includes("<h4>Title</h4>"),
    );
    expect(mixed).toBeUndefined();
  });

  it("can disable target grouping and keep one paragraph per chunk", () => {
    const source = "One.\n\nTwo words.\n\nThird.";
    const chunks = buildLlmChunks(source, 300, 1, false);

    expect(chunks).toHaveLength(3);
    expect(chunks[0].mainText).toBe("One.");
    expect(chunks[1].mainText).toBe("Two words.");
    expect(chunks[2].mainText).toBe("Third.");
  });
});
