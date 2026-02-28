import { describe, expect, it } from "vitest";
import { extractOuterHtmlShell, reapplyOuterHtmlShell } from "./htmlShell";

describe("html shell extraction", () => {
  it("extracts nested outer wrappers and preserves inner content", () => {
    const source = "<div class=\"info-box\"><p>Hello <em>world</em>.</p></div>";
    const shell = extractOuterHtmlShell(source);

    expect(shell.depth).toBe(2);
    expect(shell.prefix).toBe("<div class=\"info-box\"><p>");
    expect(shell.inner).toBe("Hello <em>world</em>.");
    expect(shell.suffix).toBe("</p></div>");
    expect(reapplyOuterHtmlShell(shell, shell.inner)).toBe(source);
  });

  it("handles deeply wrapped chunk text", () => {
    const source = "<section><div><p>Alpha.</p><p>Beta.</p></div></section>";
    const shell = extractOuterHtmlShell(source);

    expect(shell.depth).toBe(2);
    expect(shell.inner).toBe("<p>Alpha.</p><p>Beta.</p>");
    expect(reapplyOuterHtmlShell(shell, shell.inner)).toBe(source);
  });

  it("leaves partial/unbalanced fragments unchanged", () => {
    const source = "<div><p>Hello</p>";
    const shell = extractOuterHtmlShell(source);

    expect(reapplyOuterHtmlShell(shell, shell.inner)).toBe(source);
  });

  it("peels trailing unmatched structural closers from editable inner chunk", () => {
    const source = "<p>Line.</p>\n    </div>";
    const shell = extractOuterHtmlShell(source);

    expect(shell.suffix).toContain("</div>");
    expect(shell.inner).toBe("Line.");
    expect(reapplyOuterHtmlShell(shell, shell.inner)).toBe(source);
  });

  it("peels leading unmatched structural openers from editable inner chunk", () => {
    const source = "<div class=\"info-box\">\n<p>Line.</p>";
    const shell = extractOuterHtmlShell(source);

    expect(shell.prefix).toContain("<div class=\"info-box\">");
    expect(shell.inner).toBe("Line.");
    expect(reapplyOuterHtmlShell(shell, shell.inner)).toBe(source);
  });
});
