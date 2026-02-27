import { describe, expect, it } from "vitest";
import { normalizeQuotesToCurly, shouldEnableSmartQuotes, splitParagraphs, tokenizeWithOffsets } from "./text";

describe("text utilities", () => {
  it("splits paragraphs by blank lines", () => {
    const text = "One.\n\nTwo.\n\n\nThree.";
    expect(splitParagraphs(text)).toEqual(["One.", "Two.", "Three."]);
  });

  it("keeps table blocks intact even with internal blank lines", () => {
    const text =
      "<p>Intro</p>\n\n" +
      "<table>\n" +
      "  <tr>\n" +
      "    <td>Left</td>\n\n" +
      "    <td>Right</td>\n" +
      "  </tr>\n" +
      "</table>\n\n" +
      "<p>After</p>";
    expect(splitParagraphs(text)).toEqual([
      "<p>Intro</p>",
      "<table>\n  <tr>\n    <td>Left</td>\n\n    <td>Right</td>\n  </tr>\n</table>",
      "<p>After</p>",
    ]);
  });

  it("does not collapse long info-box divs into one paragraph", () => {
    const text =
      "<div class=\"info-box\">\n" +
      "  <h3>Title</h3>\n\n" +
      "  <p>First.</p>\n\n" +
      "  <p>Second.</p>\n" +
      "</div>\n\n" +
      "<p>After</p>";

    expect(splitParagraphs(text)).toEqual([
      "<div class=\"info-box\">\n  <h3>Title</h3>",
      "<p>First.</p>",
      "<p>Second.</p>\n</div>",
      "<p>After</p>",
    ]);
  });

  it("tokenizes words and punctuation separately", () => {
    const tokenized = tokenizeWithOffsets("Hello, world!");
    expect(tokenized.tokens).toEqual(["Hello", ",", " ", "world", "!"]);
  });

  it("keeps underscores inside alphanumeric tokens", () => {
    const tokenized = tokenizeWithOffsets("<h3 id=\"sigil_toc_id_20\">");
    expect(tokenized.tokens.join("")).toBe("<h3 id=\"sigil_toc_id_20\">");
  });

  it("normalizes straight quotes to curly quotes", () => {
    const text = "\"Hello,\" she said. It's fine.";
    expect(normalizeQuotesToCurly(text)).toBe("“Hello,” she said. It’s fine.");
  });

  it("keeps doubled opening and closing double-quotes in the correct order", () => {
    const text = "““No!””";
    expect(normalizeQuotesToCurly(text)).toBe("““No!””");
  });

  it("treats quote after sentence punctuation as opening", () => {
    const text = "”Read the terms. Out-loud,” the dwarf demanded. ”I don't want any misunderstandings.”";
    expect(normalizeQuotesToCurly(text)).toBe("“Read the terms. Out-loud,” the dwarf demanded. “I don’t want any misunderstandings.”");
  });

  it("treats quote after HTML tag boundary as opening", () => {
    const text = "<p>”Read the terms. Out-loud,” the <em>dwarf</em> demanded. “I don’t want any misunderstandings.”</p>";
    expect(normalizeQuotesToCurly(text)).toBe("<p>“Read the terms. Out-loud,” the <em>dwarf</em> demanded. “I don’t want any misunderstandings.”</p>");
  });

  it("resets quote alternation for each paragraph segment", () => {
    const text =
      "<p>“I, the signer, agree to keep the details of this transaction secret,” the hogmin read stiffly. “And to hold in confidence anything I learn about any organizations involved.</p>\n\n" +
      "<p>”This contract will stand until three favors have been paid. No favor may require more than a year of labor, in cash.“</p>";
    expect(normalizeQuotesToCurly(text)).toBe(
      "<p>“I, the signer, agree to keep the details of this transaction secret,” the hogmin read stiffly. “And to hold in confidence anything I learn about any organizations involved.</p>\n\n" +
        "<p>“This contract will stand until three favors have been paid. No favor may require more than a year of labor, in cash.”</p>",
    );
  });

  it("keeps apostrophes in words but fixes quoted single-word terms", () => {
    const text =
      "<p>Gavin’s finger swept the blue screen aside. Eyes of solid emerald, without a speck of white, turned up, capturing the cryptic numbers that hung on the edge of his ’HUD’. The ’gamers’, as they often referred to themselves, used these numerals to tell time.</p>";
    expect(normalizeQuotesToCurly(text)).toBe(
      "<p>Gavin’s finger swept the blue screen aside. Eyes of solid emerald, without a speck of white, turned up, capturing the cryptic numbers that hung on the edge of his ‘HUD’. The ‘gamers’, as they often referred to themselves, used these numerals to tell time.</p>",
    );
  });

  it("does not modify quote characters inside HTML tags or attributes", () => {
    const text = "<p style=\"text-align: center;\">”Read me.”</p>";
    expect(normalizeQuotesToCurly(text)).toBe("<p style=\"text-align: center;\">“Read me.”</p>");
  });

  it("enables smart quotes when curly quotes outnumber straight quotes", () => {
    expect(shouldEnableSmartQuotes("“Hello,” she said. ‘Fine.’")).toBe(true);
    expect(shouldEnableSmartQuotes("\"Hello,\" she said. 'Fine.'")).toBe(false);
  });
});
