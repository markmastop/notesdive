# Transcript folder action and model comparison — 19 November 2026

NotesDive 0.19.1, locally installed on Apple M5 with 16 GiB RAM. No GitHub publication or push.

## Changes verified

- The audio icon appears beside New note, New todo and New link in the project toolbar.
- It captures the currently selected local root and subfolder, shows that destination in the transcription window and automatically creates a Markdown note after inference.
- The captured destination survives navigation and closing/reopening the transcription window. Save manually instead returns to manual export.
- Transcript names are sanitized for portable filenames. Atomic creation preserves existing files and adds numbered suffixes on collision.
- A failed save retains the recognized text for retry without rerunning inference.
- The model selector lists installed Small and Large v3 models, excluding Silero VAD weights.
- Decoded text context is reset between audio windows. A local Silero VAD model beside the Whisper model enables speech detection with 30-second maximum speech segments.
- Excessive repeated output produces a review warning and is retained for inspection.

## Components and provenance

- whisper.cpp 1.9.5, existing Homebrew installation.
- `ggml-small.bin`: 487,601,967 bytes; SHA256 `1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b`.
- [Upstream Large v3 model](https://huggingface.co/ggerganov/whisper.cpp/blob/c521a4b02f422512d734391fdf08bb08c0862f68/ggml-large-v3.bin): 3,095,033,483 bytes; SHA256 `64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2`.
- [Official Silero VAD weights](https://huggingface.co/ggml-org/whisper-vad): `ggml-silero-v6.2.0.bin`, 885,098 bytes; SHA256 `2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987`.

Downloaded model checksums were verified before installation. Models and executables remain separate from the app installer. Audio processing uses local files and processes.

## Quality finding and revised comparison

The original 69-minute MP3 was used again. Initial runs without VAD/context reset completed technically but contained severe repetition: Small produced 11,427 words, with one exact line appearing 870 times. Large v3 produced 4,052 words but also included repetitive short output and non-speech markers. Word count and process exit status alone did not establish useful transcription quality. The original outputs are retained outside the source repository with warnings on their Markdown copies, and the earlier validation report has an addendum.

Both models were then rerun with the same original MP3, Dutch selected, identical 16 kHz mono conversion, `-mc 0 -sns`, and Silero VAD with `--vad-max-speech-duration-s 30`. No transcript words were removed or corrected after inference. These raw improved outputs form the side-by-side comparison.

| Model / settings | Words | Processing time |
| --- | ---: | ---: |
| Small + VAD/context reset | 4,326 | 170.0 s |
| Large v3 + VAD/context reset | 4,338 | 426.6 s |

Times are observations from this development session, not an isolated benchmark: app builds and tests ran in the background, and an initial parallel VAD run was stopped to reduce resource contention. The final Large v3 VAD run was started after Small had finished. The VAD diagnostics inspected during testing retained roughly 35.4% of the original samples for recognition; that is a detector decision, not a human annotation of speech duration.

Both revised outputs have no exact line occurring more than three times in this fixture; this detects the earlier runaway repetition pattern, not arbitrary recognition errors.

The transcript files and a local HTML comparison with marked word differences remain in the user's NotesDive workspace, outside Git. There is no manually annotated reference transcript or word-error-rate score. Differences between models must be checked against the audio before declaring one version correct.

## Checks and installed app

- `npm run check`: 147 frontend tests passed; production build passed.
- `cargo test --manifest-path src-tauri/Cargo.toml -- --test-threads=1`: 67 passed, two explicit integration tests ignored by default. An existing local reMarkable server test timed out under peak concurrent test load; the serial rerun passed.
- Targeted Playwright tests: ten passed across Chromium and WebKit, including subfolder output, navigation while running, model selection, filename collisions, failed-save retry and returning to manual export.
- `npm run test:release`: three passed; release versions and notes aligned.
- `npm run release:mac`: final 0.19.1 DMG built and verified.
- Installed app signature verified; its executable SHA256 matched the executable inside the tested DMG. Version 0.19.0 was retained in the local app-backups directory.
- Opened the installed 0.19.1 app and used its actual project audio button. The displayed destination matched the selected subfolder, and the model menu contained only Small and Large v3, with no VAD model listed.

Real microphone capture and the macOS permission prompt were not exercised in this run. The actual full-recording tests call the same Rust transcription function used by the app.
