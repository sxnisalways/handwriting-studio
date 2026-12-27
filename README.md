# Handwriting Studio — สตูดิโอลายมือ (Phase 1 MVP Core)

An iPad-first Progressive Web App (PWA) for recording your own Thai & English handwriting with Apple Pencil (up to 5 variations per character), composing long multi-paragraph documents with natural Thai grapheme shaping and jitter randomization, and exporting crisp multi-page **A4 Vector PDFs** ready for GoodNotes.

## Key Features

- **Tab 1 — Train Studio (Apple Pencil Stroke-Bank):**
  - Filterable packs: Thai Consonants (44), Thai Vowels/Tones/Marks (22), Digits & Punctuation (18), English (52).
  - Up to 5 variations per character (default target: 3), High-DPI HTML5 Canvas with 4 guides (Ascender, x-height, Baseline, Descender), `PointerEvent` pressure capture, and Palm Rejection toggle.
  - `perfect-freehand` variable-width ink, normalized relative to baseline & x-height.
  - **Load Sample Strokes (Demo)** generator, Undo, Clear Slot, Save & Next, IndexedDB persistence, and JSON backup Export/Import.
- **Core Engine (`src/engine/`):**
  - `thaiShaper.ts`: Grapheme clustering, tall-ascender left shift (`ป ฝ ฟ ฬ`), deep-descender lower vowel drop (`ฎ ฏ`), stacked upper vowel + tone mark lift (`ที่`, `ขึ้น`, `น้ำ`), Sara Am (`ำ`) decomposition, and `Intl.Segmenter('th', { granularity: 'word' })` word wrapping.
  - `humanizer.ts`: Deterministic seeded PRNG (`Mulberry32`), anti-repeat variation picker, Size/Tilt/Spacing jitter, and smooth sinusoidal baseline drift.
  - `pdfExporter.ts`: Client-side multi-page A4 (`595.28 x 841.89 pt`) Vector PDF generation via `pdf-lib` `drawSvgPath`, with iPadOS Web Share API + `.pdf` download fallback.
- **Tab 2 — Studio Writer:**
  - GoodNotes paper templates (Lined Cream, Lined White, Grid A4, Blank A4), ink presets (Blue `#1A3C8B`, Black `#1E1E1E`, Red `#C62828`), Snap to Paper Lines, auto-pagination, untrained character badges, and 1-click Thai sample paragraph loader.

## Scripts

```bash
npm run dev        # Start local Vite dev server
npm run typecheck  # Run TypeScript strict typecheck (tsc --noEmit)
npm test           # Run Vitest unit tests
npm run build      # Build production bundle to dist/
npm run preview    # Preview production bundle locally
```