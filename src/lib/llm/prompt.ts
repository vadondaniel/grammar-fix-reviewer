import type { GrammarStrictness, LlmSettings } from "../../types";
import type { LlmChunk } from "./chunking";

interface BuildChunkPromptArgs {
  chunk: LlmChunk;
  settings: LlmSettings;
  retryReason?: string;
}

function strictnessInstructionLines(strictness: GrammarStrictness, minimal: boolean): string[] {
  if (minimal) {
    if (strictness === "low") {
      return [
        "Only fix typos/spelling, clear grammar agreement, capitalization, and essential punctuation.",
        "Do not do readability rewrites. Keep sentence boundaries stable.",
      ];
    }
    if (strictness === "medium") {
      return [
        "Allow typo/spelling fixes, clear grammar fixes, capitalization fixes, essential punctuation fixes, and local readability cleanup (awkward phrasing, article/preposition, punctuation flow).",
        "Sentence merges/splits allowed only when punctuation-driven.",
      ];
    }
    return [
      "Allow typo/spelling fixes, clear grammar fixes, capitalization fixes, essential punctuation fixes, local readability cleanup, and consistency normalization (serial comma, hyphenation, capitalization, number format).",
      "No full-sentence rephrasing. Sentence merges/splits only punctuation-driven.",
    ];
  }

  if (strictness === "low") {
    return [
      "Keep edits minimal and local.",
      "Allowed edits: typo/spelling fixes, clear grammar agreement errors, capitalization fixes, essential punctuation fixes.",
      "Disallowed: readability rewrites and style rewording.",
      "Sentence boundary policy: keep stable.",
    ];
  }

  if (strictness === "medium") {
    return [
      "Keep edits minimal and local.",
      "Allowed edits: all low edits plus local readability cleanup (awkward local phrasing, article/preposition cleanup, punctuation flow).",
      "Sentence boundary policy: merges/splits allowed only when caused by punctuation boundary edits.",
      "Full sentence rewrites are disallowed.",
    ];
  }

  return [
    "Keep edits minimal and local.",
    "Allowed edits: all medium edits plus consistency normalization (serial-comma consistency, hyphenation consistency, capitalization consistency, number-format consistency).",
    "Sentence boundary policy: merges/splits allowed only when caused by punctuation boundary edits.",
    "Full sentence rewrites are disallowed.",
  ];
}

function optionalStyleInstructionLines(settings: LlmSettings, minimal: boolean): string[] {
  const lines: string[] = [];

  if (settings.instructions.enableSpelling) {
    lines.push(
      settings.instructions.spellingMode === "british"
        ? minimal
          ? "Use British spelling."
          : "Use British spelling conventions."
        : minimal
          ? "Use American spelling."
          : "Use American spelling conventions.",
    );
  }

  if (settings.instructions.enablePunctuation) {
    lines.push(
      settings.instructions.punctuationMode === "ascii"
        ? minimal
          ? "Prefer ASCII punctuation."
          : "Prefer ASCII punctuation."
        : minimal
          ? "Prefer typographical punctuation when editing punctuation."
          : "Prefer typographical punctuation when punctuation changes are needed.",
    );
  }

  if (settings.instructions.enableUnits) {
    lines.push(
      settings.instructions.unitsMode === "imperial"
        ? minimal
          ? "Convert to imperial by recalculating values; do not rename units without changing numbers; round sensibly."
          : "Convert measurements to imperial units by recalculating numeric values if applicable (not just renaming units), and round to sensible precision. Never change a unit label without updating its number."
        : minimal
          ? "Convert to metric by recalculating values; do not rename units without changing numbers; round sensibly."
          : "Convert measurements to metric units by recalculating numeric values if applicable (not just renaming units), and round to sensible precision. Never change a unit label without updating its number.",
    );
  }

  return lines;
}

function buildPlainTextPrompt(
  chunk: LlmChunk,
  settings: LlmSettings,
  retryReason: string | undefined,
  includeContext: boolean,
): string {
  const minimal = settings.promptMode === "minimal";
  const styleLines = optionalStyleInstructionLines(settings, minimal);
  const strictnessLines = settings.instructions.enableStrictness
    ? strictnessInstructionLines(settings.instructions.strictness, minimal)
    : [];

  const lines: string[] = [];
  lines.push(minimal ? "Grammar-fix MAIN_CHUNK only." : "You are editing text for grammar and quality control.");

  if (retryReason) {
    lines.push(
      minimal
        ? `Retry reason: ${retryReason}. Fix it.`
        : `Previous response failed validation: ${retryReason}. Correct this by strictly following all rules below.`,
    );
  }

  lines.push("Rules:");
  lines.push(minimal ? "1) Edit only MAIN_CHUNK." : "1) Rewrite only MAIN_CHUNK.");
  if (includeContext) {
    lines.push("2) CONTEXT_* is reference-only and must not be rewritten.");
  }
  lines.push(
    minimal
      ? "3) Preserve HTML structure in MAIN_CHUNK (tags, attributes, inline elements, line breaks)."
      : "3) Preserve HTML structure exactly: tags, attributes, inline elements, and line breaks inside MAIN_CHUNK.",
  );
  lines.push("4) Keep meaning unchanged. Do not add or remove content.");
  lines.push(minimal ? "5) Output only corrected MAIN_CHUNK text." : "5) Respond with only corrected MAIN_CHUNK text.");
  lines.push(
    minimal
      ? "6) No explanations/labels/markdown/metadata."
      : "6) Do NOT include explanations, labels, markdown, bullet points, code fences, or metadata.",
  );
  lines.push(...strictnessLines);
  lines.push(...styleLines);
  lines.push("");

  if (includeContext && chunk.contextBefore.trim().length > 0) {
    lines.push("CONTEXT_BEFORE:");
    lines.push(chunk.contextBefore);
    lines.push("");
  }

  lines.push("MAIN_CHUNK:");
  lines.push(chunk.mainText);

  if (includeContext && chunk.contextAfter.trim().length > 0) {
    lines.push("");
    lines.push("CONTEXT_AFTER:");
    lines.push(chunk.contextAfter);
  }

  return lines.join("\n");
}

function buildJsonPrompt(
  chunk: LlmChunk,
  settings: LlmSettings,
  retryReason: string | undefined,
  includeContext: boolean,
): string {
  const minimal = settings.promptMode === "minimal";
  const payload: Record<string, unknown> = {
    task: "grammar_fix",
    mode: settings.promptMode,
    output: "Return corrected mainChunk text only. No wrappers.",
    rules: minimal
      ? [
          "Edit only mainChunk.",
          "Preserve HTML structure (tags/attributes/inline/line breaks).",
          "Keep meaning unchanged.",
          "No explanations or metadata.",
        ]
      : [
          "Rewrite only mainChunk.",
          "Preserve HTML structure exactly: tags, attributes, inline elements, line breaks.",
          "Keep meaning unchanged. Do not add or remove content.",
          "Return corrected mainChunk text only. No labels/markdown/metadata.",
        ],
    styleInstructions: optionalStyleInstructionLines(settings, minimal),
    mainChunk: chunk.mainText,
  };

  if (settings.instructions.enableStrictness) {
    payload.strictness = settings.instructions.strictness;
    payload.strictnessInstructions = strictnessInstructionLines(settings.instructions.strictness, minimal);
  }

  if (retryReason) {
    payload.retryReason = retryReason;
  }

  if (includeContext) {
    const contextObject: Record<string, string> = {};
    if (chunk.contextBefore.trim().length > 0) {
      contextObject.before = chunk.contextBefore;
    }
    if (chunk.contextAfter.trim().length > 0) {
      contextObject.after = chunk.contextAfter;
    }
    if (Object.keys(contextObject).length > 0) {
      payload.context = contextObject;
      payload.contextPolicy = "Context is reference-only and must not be rewritten.";
    }
  }

  return `${minimal ? "Use the JSON instructions." : "Follow these JSON instructions exactly."}\n${JSON.stringify(payload, null, 2)}`;
}

export function buildChunkPrompt({ chunk, settings, retryReason }: BuildChunkPromptArgs): string {
  const includeContext = chunk.contextBefore.trim().length > 0 || chunk.contextAfter.trim().length > 0;
  if (settings.promptFormat === "json") {
    return buildJsonPrompt(chunk, settings, retryReason, includeContext);
  }
  return buildPlainTextPrompt(chunk, settings, retryReason, includeContext);
}
