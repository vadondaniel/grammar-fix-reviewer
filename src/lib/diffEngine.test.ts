import { describe, expect, it } from "vitest";
import { createSessionFromTexts } from "./diffEngine";

describe("session creation", () => {
  it("keeps trailing paragraphs aligned after HTML table blocks", () => {
    const source =
      "<p>Intro paragraph.</p>\n\n" +
      "<table class=\"message-window\">\n" +
      "  <tbody>\n" +
      "    <tr>\n" +
      "      <td><strong>Level</strong></td>\n\n" +
      "      <td>1076+180</td>\n" +
      "    </tr>\n" +
      "  </tbody>\n" +
      "</table>\n\n" +
      "<p>After table paragraph.</p>";

    const fixed =
      "<p>Intro paragraph.</p>\n\n" +
      "<table class=\"message-window\">\n" +
      "  <tbody>\n" +
      "    <tr>\n" +
      "      <td><strong>Level</strong></td>\n\n" +
      "      <td>1076+181</td>\n" +
      "    </tr>\n" +
      "  </tbody>\n" +
      "</table>\n\n" +
      "<p>After table paragraph.</p>";

    const session = createSessionFromTexts(source, fixed);
    expect(session.paragraphPairs).toHaveLength(3);

    const afterPair = session.paragraphPairs[2];
    expect(afterPair.sourceParagraph).toBe("<p>After table paragraph.</p>");
    expect(afterPair.fixedParagraph).toBe("<p>After table paragraph.</p>");

    const changesInAfterPair = session.changes.filter((change) => change.pairId === afterPair.pairId);
    expect(changesInAfterPair).toHaveLength(0);
  });

  it("merges neighboring edits separated only by unchanged whitespace", () => {
    const source = "<p>Bulky CEO.</p>\n\n<p>. Physical</p>";
    const fixed = "<p>The bulky CEO.</p>\n\n<p>— physical</p>";

    const session = createSessionFromTexts(source, fixed);
    expect(session.paragraphPairs).toHaveLength(2);

    const firstPairChanges = session.changes.filter((change) => change.pairId === session.paragraphPairs[0].pairId);
    expect(firstPairChanges).toHaveLength(1);
    expect(firstPairChanges[0].sourceText).toBe("Bulky ");
    expect(firstPairChanges[0].fixedText).toBe("The bulky ");

    const secondPairChanges = session.changes.filter((change) => change.pairId === session.paragraphPairs[1].pairId);
    expect(secondPairChanges).toHaveLength(1);
    expect(secondPairChanges[0].sourceText).toBe(". Physical");
    expect(secondPairChanges[0].fixedText).toBe("— physical");
  });
});
