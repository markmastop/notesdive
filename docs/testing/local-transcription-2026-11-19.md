# Local transcription validation — 19 November 2026

Release: NotesDive 0.19.0, macOS Apple Silicon. Installed locally in `/Applications/NotesDive.app`; not published to GitHub.

## Installed components

- Homebrew whisper.cpp 1.9.5 (formula revision 1.9.5_2), providing `whisper-cli`.
- Existing local FFmpeg installation.
- Multilingual `ggml-small.bin`, downloaded from the [upstream model repository](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-small.bin).
- Verified model SHA256: `1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b`.
- Local NotesDive transcription configuration points to the installed executables and model. No audio was uploaded.

These components are installed separately and are not bundled in the DMG.

## Actual audio processing

The opt-in Rust integration test calls the same `transcribe` function as the desktop command, including conversion to temporary mono 16 kHz PCM WAV, local inference, result validation and cleanup.

| Fixture | Result |
| --- | --- |
| Known Dutch speech generated with the built-in Xander voice | 32 words, 12.7 seconds processing; expected phrase “De vergadering begint om drie uur” recognized. |
| User-supplied Dutch MP3, 4,152.504 seconds (69m 12.5s), 66,440,064 bytes | Entire recording processed successfully in 251.1 seconds, producing 11,427 words. |

The long recording and resulting transcript remain outside the source repository. TXT and Markdown copies were saved in the user's NotesDive workspace. No private transcript content is included in this report.

The known reference demonstrates a remaining accuracy limit: “NotesDive” was rendered as “Noodsdiver”. Technical completion is verified; this is not a manual accuracy audit of the full meeting.

## Installed desktop app

- Built and packaged with `npm run release:mac`.
- DMG mounted and app signature, bundled notices and licenses checked by the packaging script.
- Installed app executable SHA256 matched the executable inside the tested DMG.
- Installed app reports version 0.19.0 and contains `NSMicrophoneUsageDescription` and the audio-input entitlement.
- Opened the installed app and confirmed **Transcription setup · configured** with Dutch selected.
- Imported the Dutch reference AIFF through the native file picker and transcribed it successfully in the app.
- Saved the displayed result through **Save as Markdown** and checked the resulting file on disk.
- Previous installed app retained in the local NotesDive app-backups directory.

Real microphone capture and the macOS microphone permission prompt were not exercised in this run. Their UI lifecycle is covered by mocked Chromium and WebKit tests.

## Automated checks

- `npm run check`: 146 frontend tests passed; production build passed.
- `cargo test --manifest-path src-tauri/Cargo.toml`: 66 passed; two opt-in tests ignored by default (live OpenRouter and local audio transcription).
- The local audio integration test was explicitly run twice with the real fixtures above; both passed.
- Targeted Playwright transcription tests: eight passed across Chromium and WebKit.
- `npm run test:release`: three passed, including version and release-note alignment.

To repeat the actual local audio check, set `NOTESDIVE_TRANSCRIPTION_CONFIG` to a JSON file containing absolute `whisper`, `ffmpeg` and `model` paths, `NOTESDIVE_TRANSCRIPTION_AUDIO` to the audio input, and `NOTESDIVE_TRANSCRIPTION_OUTPUT` to the destination TXT file. Optionally set `NOTESDIVE_TRANSCRIPTION_EXPECT` to a known phrase. Then run:

```sh
cargo test --manifest-path src-tauri/Cargo.toml transcription::tests::local_recording_smoke -- --ignored --nocapture
```

The test runs only when explicitly selected with `--ignored`; ordinary tests never process personal audio or require a model installation.


## Subsequent quality finding

The later Small/Large v3 comparison exposed extensive repetition in the original Small output and silence-related output in both initial runs. The earlier success above establishes technical completion, not useful transcription quality; the original 11,427-word count is inflated by repeated output. The original transcript is retained with a warning. NotesDive 0.19.1 resets decoded text context and enables local Silero VAD when installed; the model comparison is rerun with identical settings for both models.
