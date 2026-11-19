# Local transcription

Available in the local macOS Apple Silicon build of NotesDive 0.19.1. Check GitHub Releases for publicly published installers.

Open **Local transcription** using the microphone icon in the navigation rail, or from Settings. Import a recording or record your microphone, choose a language, then select **Transcribe locally**. Dutch is the default. You can review and edit the result, save it as a Markdown file, or add it to the editable Markdown note currently open in the workspace. The destination note is named on the button.

## Create a transcript in the current project folder

In a project overview, use the audio icon beside New note, New todo and New link. The selected local folder (including its subfolder) is captured as the destination and shown in the transcription window. Choose a recording or record your microphone, then choose **Transcribe into folder**. NotesDive creates a Markdown transcript there when processing finishes, even if the transcription window has been closed. It does not change the destination when you navigate elsewhere during processing.

Names are based on the recording, for example `Team meeting - transcript.md`. Existing files are preserved; another transcript becomes `Team meeting - transcript (2).md`. If saving fails, the text remains available and **Save transcript in selected folder** retries the write without repeating inference. You can edit the text and save another copy. Closing and reopening the window keeps this destination; **Save manually instead** returns to manual Markdown export. This action requires a writable local project folder and is disabled for reMarkable folders.

The **Whisper model** selector lists the configured model and `.bin` files in the local NotesDive configuration's `models` directory. You can switch between installed models there, or choose a different GGML model through setup. Changing models affects subsequent jobs. Larger models use more memory and processing time; compare their output against the recording to judge accuracy.

## One-time setup

NotesDive uses a separately installed [whisper.cpp CLI](https://github.com/ggml-org/whisper.cpp) and [FFmpeg](https://ffmpeg.org/). These tools and model weights are not bundled with NotesDive.

On macOS with Homebrew:

```sh
brew install whisper.cpp ffmpeg
```

Download a GGML model using the [upstream instructions](https://github.com/ggml-org/whisper.cpp#quick-start). For Dutch and other languages, use a multilingual model such as `ggml-small.bin`; `.en` models are English-only. Larger models require more memory, disk space and processing time.

In **Transcription setup**, choose the `whisper-cli` and `ffmpeg` executable files if they were not detected, then choose the model `.bin` file. NotesDive checks common Homebrew locations and PATH. Settings are saved locally. Installation and the initial model download need internet; transcription uses local processes with local files and requires no cloud service or API key.

## Import and recording

- Import WAV, MP3, M4A, MP4, OGG, FLAC, WebM, AAC, MOV, AIFF or Opus files. Actual codec support depends on your FFmpeg installation. The original file is left untouched.
- **Record microphone** requests system microphone permission. On macOS, allow NotesDive in System Settings → Privacy & Security → Microphone if needed. Recording captures microphone input; it does not capture system audio.
- **Stop recording** makes the recording available for playback and transcription. **Save recording** saves the original recorded audio container. There is a 60-minute recording limit and a 100 MB transfer limit.
- Closing the transcription window stops the microphone. If a permission request is still pending, a late permission grant does not start recording after the window closes.
- FFmpeg converts the selected audio into a temporary mono 16 kHz WAV before whisper.cpp processes it. Temporary conversion and output files are removed when the job finishes or is cancelled. Only one transcription runs at a time. **Cancel transcription** stops the active process. Quitting NotesDive also stops the active process.

## Speech detection and repetition

NotesDive disables reuse of prior decoded text between audio windows. If `ggml-silero-v6.2.0.bin` is installed beside the selected Whisper model, it also enables local Silero voice activity detection with a maximum 30-second speech segment. The VAD model can be obtained from the [official whisper.cpp VAD repository](https://huggingface.co/ggml-org/whisper-vad). It is not a transcription model and is excluded from the model selector.

This reduces silence-related hallucinations and runaway repetition in long recordings. It cannot guarantee accuracy or perfect speech detection, especially for quiet speech. A transcript containing excessive repeated phrases shows a review warning; the original output remains available to edit or save.

## Results and limits

The window keeps its recording and transcript during the current app session, including when closed and reopened. Microphone audio is held in a temporary local file. Save the recording and/or Markdown transcript to keep them after quitting. A failed or cancelled transcription leaves the previous transcript available.

Transcription runs in the background and can take substantial time. The elapsed-time indicator is not a percentage estimate. Imported recordings are limited by available disk space and memory; each conversion/transcription process has a six-hour limit.

Speech recognition can mishear names, dates and technical vocabulary. Review the result against the recording. This implementation provides plain text transcription without speaker identification, live captions or timestamps. Microphone support depends on the OS and webview; importing a recording is available when microphone recording is unsupported.

## Validation

Unit tests cover Markdown generation, setup validation, subprocess success/failure, cancellation, filenames containing spaces and shell metacharacters, and output preservation. Browser integration tests use mocked native dialogs, transcription processes and microphone capture in Chromium and WebKit. The 0.19.0 local build was also tested with real whisper.cpp inference on a known Dutch reference and an entire 69-minute MP3, and with import, transcription and Markdown export in the installed app. See the [validation report](testing/local-transcription-2026-11-19.md). Real microphone capture and the macOS permission prompt were not exercised in that run; recognition accuracy still needs review against the audio.
