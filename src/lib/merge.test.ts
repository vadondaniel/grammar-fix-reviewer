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
});
