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
});
