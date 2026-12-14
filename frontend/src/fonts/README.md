# Self-hosted fonts

Variable WOFF2 files, declared in `src/styles/fonts.css` and bundled by Next.js at build time. No request to
Google (or any external host) is made at build or run time.

| Family | Files | Weights | Licence |
|---|---|---|---|
| Red Hat Text | RedHatText-latin / -latin-ext | 600-700 | SIL Open Font License 1.1 |
| Instrument Sans | InstrumentSans-latin / -latin-ext | 400-700 | SIL Open Font License 1.1 |
| Source Code Pro | SourceCodePro-latin / -latin-ext | 400-600 | SIL Open Font License 1.1 |

Source: Latin files from Google Fonts (14 Dec 2026); Latin Extended files from the Fontsource variable packages
(`@fontsource-variable/*`), which redistribute the same upstream fonts. Licence texts are in `LICENSE-*.txt`.
The OFL permits bundling, self-hosting and commercial use; it does not allow selling the font files on their own.

`unicode-range` means the Latin Extended file is only downloaded when a page contains those characters
(for example Polish `ł`, Turkish `ş`, Czech `ř`). Cyrillic, Greek and Vietnamese still
fall back to the system font stack in `src/styles/globals.css`; to add them, copy the matching Fontsource subset
and add another `@font-face` block with its `unicode-range`.
