import { describe, expect, it } from "vitest";
import { alignParagraphs } from "./alignment";

describe("paragraph alignment", () => {
  it("aligns shifted paragraphs by similarity", () => {
    const source = ["The first line.", "The second line.", "The third line."];
    const fixed = ["The first line.", "The second revised line.", "The third line."];
    const pairs = alignParagraphs(source, fixed);

    expect(pairs).toHaveLength(3);
    expect(pairs[1].sourceParagraph).toBe("The second line.");
    expect(pairs[1].fixedParagraph).toBe("The second revised line.");
  });
});
