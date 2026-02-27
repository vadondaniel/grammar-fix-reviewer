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

  it("merges delete+insert punctuation moves around quotes into a single change", () => {
    const source = "<p>“No!”</p>";
    const fixed = "<p>“No”!</p>";
    const session = createSessionFromTexts(source, fixed);

    expect(session.paragraphPairs).toHaveLength(1);
    expect(session.changes).toHaveLength(1);
    expect(session.changes[0].type).toBe("move");
    expect(session.changes[0].sourceText).toBe("!”");
    expect(session.changes[0].fixedText).toBe("”!");
  });

  it("merges delete+insert word moves into a single change", () => {
    const source = "<p>cold wind blew</p>";
    const fixed = "<p>wind cold blew</p>";
    const session = createSessionFromTexts(source, fixed);

    expect(session.paragraphPairs).toHaveLength(1);
    expect(session.changes).toHaveLength(1);
    expect(session.changes[0].type).toBe("move");
    expect(session.changes[0].sourceText).toBe("cold wind ");
    expect(session.changes[0].fixedText).toBe("wind cold ");
  });

  it("merges 'for but a moment' to 'but for a moment' as a move", () => {
    const source = "<p>His water shield held for but a moment.</p>";
    const fixed = "<p>His water shield held but for a moment.</p>";
    const session = createSessionFromTexts(source, fixed);

    expect(session.paragraphPairs).toHaveLength(1);
    expect(session.changes).toHaveLength(1);
    expect(session.changes[0].type).toBe("move");
    expect(session.changes[0].sourceText).toBe("for but ");
    expect(session.changes[0].fixedText).toBe("but for ");
  });

  it("merges moved phrase around 'imprinting ... as law' as a move", () => {
    const source = "<p>A giant sigil captured the magic, imprinting upon the world her word as law.</p>";
    const fixed = "<p>A giant sigil captured the magic, imprinting her word upon the world as law.</p>";
    const session = createSessionFromTexts(source, fixed);

    expect(session.paragraphPairs).toHaveLength(1);
    expect(session.changes).toHaveLength(1);
    expect(session.changes[0].type).toBe("move");
    expect(session.changes[0].sourceText).toBe("upon the world her word ");
    expect(session.changes[0].fixedText).toBe("her word upon the world ");
  });

  it("merges across whitespace but not unchanged punctuation gaps", () => {
    const source = "<p>Beast Tamer, Level</p>";
    const fixed = "<p>beast tamer, level</p>";
    const session = createSessionFromTexts(source, fixed);

    expect(session.paragraphPairs).toHaveLength(1);
    expect(session.changes).toHaveLength(2);
    expect(session.changes.every((change) => change.type === "replace")).toBe(true);
    expect(session.changes.map((change) => change.sourceText)).toEqual(["Beast Tamer", "Level"]);
    expect(session.changes.map((change) => change.fixedText)).toEqual(["beast tamer", "level"]);
  });

  it("merges numeric reformat chunks across unchanged punctuation", () => {
    const source = "<p>battle power is: 7590, while</p>";
    const fixed = "<p>battle power is 7,590, while</p>";
    const session = createSessionFromTexts(source, fixed);

    expect(session.paragraphPairs).toHaveLength(1);
    expect(session.changes).toHaveLength(1);
    expect(session.changes[0].type).toBe("replace");
    expect(session.changes[0].sourceText).toBe(": 7590");
    expect(session.changes[0].fixedText).toBe(" 7,590");
  });
});
