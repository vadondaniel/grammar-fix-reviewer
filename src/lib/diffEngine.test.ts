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
});
