import { describe, expect, it } from "vitest";
import { createSessionFromTexts } from "./diffEngine";
import { buildMergedOutput } from "./merge";

describe("merged output", () => {
  it("applies accepted changes and keeps rejected", () => {
    const source = "I has a apple.";
    const fixed = "I have an apple.";
    const session = createSessionFromTexts(source, fixed);

    expect(session.changes.length).toBeGreaterThan(0);
    const first = session.changes[0];
    session.decisions[first.changeId] = "accepted";

    const merged = buildMergedOutput(session);
    expect(merged.text.length).toBeGreaterThan(0);
    expect(merged.acceptedCount).toBe(1);
  });

  it("preserves underscores in HTML attributes", () => {
    const source =
      "<img src=\"../Images/66_ex_innaug.jpg\" width=\"100%\"/>\n\n<h3 id=\"sigil_toc_id_20\"><u>Nimbus Weekly</u></h3>";
    const session = createSessionFromTexts(source, source);

    const merged = buildMergedOutput(session);
    expect(merged.text).toBe(source);
  });

  it("applies accepted move changes", () => {
    const source = "<p>cold wind blew</p>";
    const fixed = "<p>wind cold blew</p>";
    const session = createSessionFromTexts(source, fixed);

    expect(session.changes).toHaveLength(1);
    expect(session.changes[0].type).toBe("move");
    session.decisions[session.changes[0].changeId] = "accepted";

    const merged = buildMergedOutput(session);
    expect(merged.text).toBe(fixed);
  });

  it("does not create extra blank separators for rejected inserted paragraphs", () => {
    const source = "<p>A</p>\n\n<p>B</p>";
    const fixed = "<p>A</p>\n\n<p>X</p>\n\n<p>B</p>";
    const session = createSessionFromTexts(source, fixed);
    const insertedPairIndex = session.paragraphPairs.findIndex(
      (pair) => pair.sourceParagraph === "" && pair.fixedParagraph === "<p>X</p>",
    );
    expect(insertedPairIndex).toBeGreaterThan(-1);

    const merged = buildMergedOutput(session);
    expect(merged.text).toBe(source);
    expect(merged.pairOutputIndexes).toHaveLength(session.paragraphPairs.length);
    expect(merged.pairOutputIndexes[insertedPairIndex]).toBeNull();
  });

  it("maps accepted inserted paragraphs to concrete output indexes", () => {
    const source = "<p>A</p>\n\n<p>B</p>";
    const fixed = "<p>A</p>\n\n<p>X</p>\n\n<p>B</p>";
    const session = createSessionFromTexts(source, fixed);
    const insertedPair = session.paragraphPairs.find(
      (pair) => pair.sourceParagraph === "" && pair.fixedParagraph === "<p>X</p>",
    );
    expect(insertedPair).toBeTruthy();
    const insertionChange = session.changes.find(
      (change) => change.pairId === insertedPair?.pairId && change.type === "insert",
    );
    expect(insertionChange).toBeTruthy();
    if (!insertionChange || !insertedPair) {
      return;
    }
    session.decisions[insertionChange.changeId] = "accepted";

    const merged = buildMergedOutput(session);
    expect(merged.text).toBe(fixed);
    const insertedPairIndex = session.paragraphPairs.findIndex((pair) => pair.pairId === insertedPair.pairId);
    expect(merged.pairOutputIndexes[insertedPairIndex]).toBe(1);
  });
});
