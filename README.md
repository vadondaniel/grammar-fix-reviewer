# Grammar Fix Reviewer

Browser-based review tool for comparing an original text against a corrected version, inspecting token-level edits, and exporting a selectively merged result.

The app is useful when an editor, proofreader, or LLM produces a "fixed" version of a document, but you still want to approve or reject each change before accepting it.

## Features

- Token-level diffing across paragraph pairs
- Accept, reject, or revisit each detected change
- Inline, stacked, and side-by-side diff views
- Focus mode for fast keyboard-driven review
- Bulk actions for remaining undecided edits
- Session export/import as JSON
- Optional AI-assisted fixed-text generation through Google AI Studio or Ollama
- HTML shell handling and validation guards for markup-heavy text

## Stack

- React 19
- TypeScript
- Vite
- Vitest
- Zustand

## Local Development

Requirements:

- Node.js 20 or newer
- npm

Install dependencies:

```bash
npm install
```

Start the dev server:

```bash
npm run dev
```

Create a production build:

```bash
npm run build
```

Run tests:

```bash
npm test
```

## How It Works

1. Paste the original text and a corrected version.
2. Review the generated changes one by one.
3. Accept or reject individual edits.
4. Export the merged output once the review is complete.

You can also export the review session as JSON and import it later to continue where you left off.

## AI Generation Notes

The app can generate a corrected draft with:

- Google AI Studio via a direct browser request to the Generative Language API
- Ollama via a local or remote `/api/generate` endpoint

Important:

- Google API keys entered in the UI are stored in the browser's IndexedDB as part of the saved session settings.
- No backend is included in this repository.
- If you deploy this publicly, review the security implications before using browser-side API keys.
