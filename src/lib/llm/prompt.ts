import type { GrammarStrictness, LlmSettings } from "../../types";
import type { LlmChunk } from "./chunking";

interface BuildChunkPromptArgs {
  chunk: LlmChunk;
  settings: LlmSettings;
  retryReason?: string;
}

function strictnessInstructions(strictness: GrammarStrictness): string {
  if (strictness === "low") {
    return [
      "Strictness: LOW.",
      "Allowed edits: typo/spelling corrections, clear grammar agreement fixes, capitalization fixes, essential punctuation fixes.",
      "Disallowed edits: readability rewrites, sentence merge/split behavior, style rewording.",
    ].join("\n");
  }

  if (strictness === "medium") {
    return [
      "Strictness: MEDIUM.",
      "Allowed edits: all LOW edits plus local readability improvements (awkward local phrasing, article/preposition cleanup, punctuation flow).",
      "Sentence boundary guidance: prefer punctuation-driven boundary adjustments and avoid major sentence restructuring.",
      "Disallowed edits: full-sentence rewrites.",
    ].join("\n");
  }

  return [
    "Strictness: HIGH.",
    "Allowed edits: all MEDIUM edits plus consistency normalization (serial comma consistency, hyphenation consistency, capitalization consistency, number-format consistency).",
    "Sentence boundary guidance: prefer punctuation-driven boundary adjustments and avoid major sentence restructuring.",
    "Disallowed edits: full-sentence rewrites.",
  ].join("\n");
}

function optionalStyleInstructions(settings: LlmSettings): string[] {
  const lines: string[] = [];

  if (settings.instructions.enableSpelling) {
    lines.push(
      settings.instructions.spellingMode === "british"
        ? "Use British spelling conventions."
        : "Use American spelling conventions.",
    );
  }

  if (settings.instructions.enablePunctuation) {
    lines.push(
      settings.instructions.punctuationMode === "ascii"
        ? "Prefer ASCII punctuation."
        : "Prefer typographical punctuation when punctuation changes are needed.",
    );
  }

  if (settings.instructions.enableUnits) {
    lines.push(
      settings.instructions.unitsMode === "imperial"
        ? "Convert measurements to imperial units by recalculating numeric values if applicable (not just renaming units), and round to sensible precision. Never change a unit label without updating its number."
        : "Convert measurements to metric units by recalculating numeric values if applicable (not just renaming units), and round to sensible precision. Never change a unit label without updating its number.",
    );
  }

  return lines;
}

export function buildChunkPrompt({ chunk, settings, retryReason }: BuildChunkPromptArgs): string {
  const styleLines = optionalStyleInstructions(settings);
  const retryLine = retryReason
    ? `Previous response failed validation: ${retryReason}. Correct this by strictly following all rules below.`
    : "";

  return [
    "You are editing text for grammar and quality control.",
    retryLine,
    "Rules:",
    "1) Rewrite only MAIN_CHUNK.",
    "2) CONTEXT_BEFORE and CONTEXT_AFTER are reference-only and must not be rewritten.",
    "3) Preserve HTML structure exactly: tags, attributes, inline elements, and line breaks inside MAIN_CHUNK.",
    "4) Keep meaning unchanged. Do not add new facts or remove content.",
    "5) Respond with only corrected MAIN_CHUNK text.",
    "6) Do NOT include explanations, labels, markdown, bullet points, code fences, or metadata.",
    strictnessInstructions(settings.instructions.strictness),
    ...styleLines,
    "",
    "CONTEXT_BEFORE:",
    chunk.contextBefore || "[none]",
    "",
    "MAIN_CHUNK:",
    chunk.mainText,
    "",
    "CONTEXT_AFTER:",
    chunk.contextAfter || "[none]",
  ]
    .filter(Boolean)
    .join("\n");
}
