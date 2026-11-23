# QuickTime filename acceptance — 23 November 2026

NotesDive 0.21.5 adds `.qta` and `.qt` to the native recording picker. `.m4a` and `.mov` were already accepted. FFmpeg continues to inspect media contents and extract the audio track; no forced input format or extension-based decoder is introduced.

## Real-engine validation

A short synthetic macOS Samantha speech recording was encoded as AAC audio in an M4A container and as AAC plus H.264 video in a QuickTime MOV container. The M4A was also copied to a `.qta` filename to test extension-independent content detection. This is a controlled fixture, not the user's rejected file.

All three were processed through the actual Rust local-transcription function, using the configured Large v3 model and Silero VAD. Each produced 22 words and contained the expected phrase “meeting starts tomorrow”. Observed inference times were 3.6 s for M4A, 2.7 s for MOV, and 3.3 s for QTA. All three opt-in integration tests passed. FFprobe identified the QTA fixture's AAC audio and QuickTime-family container from its contents.

`npm run check`: 153 frontend tests passed; production frontend built. Release validation: three passed. No new dependencies or models were added. A filename alone does not guarantee decodable audio; the user's own recording was not used for these controlled end-to-end tests.

## Local rollout

`npm run release:mac` built and verified the 0.21.5 DMG. Installed executable SHA256 matched the DMG executable; signature verified. Previous 0.21.4 app retained as a backup. No unsaved transcript or active transcription was present before the update.

In the installed 0.21.5 native picker, the user's QuickTime Audio file `Onderwijsboulevard 215 2.qta` was visible. During verification the user took control and selected/started that recording; NotesDive showed it as the current recording and advanced past audio conversion into speaker analysis. This verifies acceptance and conversion of that actual file, not completion or transcript accuracy. The running user job was left untouched. Nothing was pushed or published.
