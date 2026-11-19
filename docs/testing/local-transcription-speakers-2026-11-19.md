# Timed speaker transcripts and save confirmation — 19 November 2026

NotesDive 0.20.0, local Apple Silicon macOS release. No push or publication.

## Verified behavior

- Current-step progress uses engine callbacks. Loading/preparation can be indeterminate; percentages are not a whole-job ETA.
- Timestamp ranges and per-recording speaker labels are optional. A known speaker count from 1 to 20 is accepted; names are entered manually and preserve transcript edits.
- Automatic saves show persistent filename/path confirmation and Open saved transcript. Edited content updates the same file with revision conflict checks. Exporting a copy is explicit.
- Names use `transcribt-YYYYMMDD-HHMM.md`: recording time from recognizable filenames, otherwise local save time. Calendar validation, collisions and folder traversal are covered.

## Local runtime

Python 3.11 with sherpa-onnx 1.13.8 and SoundFile 0.14.0 is installed separately from the app. Official k2-fsa sherpa-onnx release assets supply the pyannote segmentation export and WeSpeaker embedding model. The following SHA256 values record downloaded local files; upstream release metadata did not supply independent digests:

- segmentation.onnx: `220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079`
- embedding.onnx: `e9848563da86f263117134dfd7ad63c92355b37de492b55e325400c9d9c39012`

The optional runtime and weights are not bundled. The app embeds only its own Python bridge. Inference uses local files; no reusable voice identity database is created.

## Real-engine checks and limitations

A controlled 34-second synthetic fixture contains two recurring macOS voices in A/B/A/B order, with three seconds of leading silence. Final settings (window shift 0.5, clustering threshold 0.5, known count 2), Large v3 and Silero VAD produced 83 words in 6.6 seconds. The four turns received labels 1/2/1/2 with the expected text and original-recording timing (first start 2,980 ms).

An earlier full 69-minute recording run retained all 4,338 recognized words and timestamps within the original duration. Automatic clustering overestimated speaker groups (21 at threshold 0.35; a speaker-only rerun at final threshold 0.5 estimated 12). These are algorithmic clusters, not verified people. The user subsequently confirmed two speakers for this recording; a final known-count rerun is recorded below. No diarization error rate or word error rate is established without a manually annotated reference. Similar voices, background speech and overlap remain material limitations. Whisper segment times can span long pauses; invalid compressed word timings fall back to original segment timing.

## App checks and installation

- `npm run check`: 149 tests passed, production frontend built.
- Serial Rust suite: 71 passed, two explicit integration tests ignored. Three loopback test-server cases required execution outside the sandbox; rerun passed. The real-engine smoke test also required Metal GPU access outside the sandbox.
- Targeted Playwright suite: 14 passed across Chromium and WebKit. Covered progress, structured results, optional-runtime absence, names, existing-file edits/opening, saved confirmation, collisions and failed-save retry. Screenshots visually inspected.
- `npm run test:release`: three passed.
- `npm run release:mac`: 0.20.0 DMG built and package verified. Installed executable hash matched the DMG; signature verified. Previous 0.19.1 app retained in app-backups.
- Opened installed app and verified version 0.20.0, Large v3 selected, timestamps and speaker labels enabled, and editable known-count control.
- Physical microphone capture was not exercised during this change.

## Final original-recording result with two known speakers

The end-to-end Large v3 + VAD run with known count 2 completed in 469.3 seconds: 4,338 words, 153 formatted segments, two returned speaker IDs, 16 unassigned/mixed segments. All normalized recognized words were retained and all times were within the 4,152,504 ms original duration. However, 136 segments received Speaker 1 and only one received Speaker 2. This is a failed diarization-quality check, despite technical completion and the successful controlled two-voice fixture. The resulting sample is explicitly marked unsuitable for reliable speaker attribution. Timestamps and text remain available; a known count is not a guarantee of correct separation on this recording. Do not present this as verified who-said-what output.

A denser-window (0.1) speaker-only diagnostic was stopped after approximately 90 seconds at 9% callback progress; it did not establish an improvement and did not change the installed configuration. Speaker attribution for the long recording remains explicitly unverified.
