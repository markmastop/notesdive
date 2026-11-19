# Current-folder transcript saves — 19 November 2026

NotesDive 0.20.1, local Apple Silicon macOS build.

The Markdown save dialog now receives a validated known local root and selected subdirectory. The navigation voice action captures the current project/file-browser location; the panel displays it as Default save folder. Switching from automatic project saving to manual export retains that suggestion. Opening voice from another location refreshes the suggestion when no job is active. Active processing keeps its captured destination.

Validation:

- `npm run check`: 149 frontend tests passed and production build passed.
- Targeted Rust transcription suite: nine passed, one opt-in integration test ignored.
- Ten Playwright checks passed across Chromium and WebKit, including selected subfolder save arguments, changing to the root folder, automatic writes, manual-mode suggestion, names and timestamps. Existing navigation tests were updated to select their intended subfolder explicitly before starting a fresh project action.
- Release validation: three passed; 0.20.1 DMG built and package verified.
- Installed app signature verified and executable hash matched the DMG; previous 0.20.0 app retained as a backup.
- Before quitting, checked that the user's previous transcript showed saved status and no active job. In the installed 0.20.1 app, opened Summa's selected `AIMM/Partner Netwerk/het KOP` folder and then the navigation voice button: Default save folder displayed that exact local subfolder. The native save dialog was not exercised with a new real transcript in this patch; browser checks verify its arguments and Rust compilation validates the dialog integration.

No audio was retranscribed for this folder-selection change. Existing transcript files were preserved. Nothing was pushed or published.
