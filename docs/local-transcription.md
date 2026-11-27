# Local transcription

Available in the local macOS Apple Silicon build of NotesDive 0.20.1. Check GitHub Releases for publicly published installers.

Open **Local transcription** with the microphone in the AI strip on the right, with `> transcribe` in ⌘K, or from Settings. It opens as the Whisper tab of the AI panel and does not block the rest of the app: you can collapse the panel and keep working while it records or transcribes. Import a recording or record your microphone, choose a language, then select **Transcribe locally**. Dutch is the default. You can review and edit the result, save it as a Markdown file, or add it to the editable Markdown note currently open in the workspace. The destination note is named on the button.

## QuickTime recordings

Choose recording accepts `.m4a` audio and `.mov` video, plus `.qt` and `.qta` filenames from version 0.21.5. FFmpeg detects the actual media contents and extracts the audio track before local transcription. A supported filename does not guarantee a decodable recording: the file must contain audio in a format supported by the installed FFmpeg. Original files are preserved.

## Create a transcript in the current project folder

In a project overview, use the audio icon beside New note, New todo and New link. The selected local folder (including its subfolder) is captured as the destination and shown in the transcription window. Choose a recording or record your microphone, then choose **Transcribe into folder**. NotesDive creates a Markdown transcript there when processing finishes, even if the transcription window has been closed. It does not change the destination when you navigate elsewhere during processing.

New Markdown files use `transcribt-YYYYMMDD-HHMM.md` (the requested spelling). The recording date/time is used when recognizable in its filename, for example `2026_11_18 15∶00∶07.mp3` becomes `transcribt-20261118-1500.md`. Otherwise NotesDive uses the local save date/time. Collisions receive `-2`, `-3`, etc., preserving existing files. If saving fails, the text remains available and **Save transcript in selected folder** retries the write without repeating inference. A persistent **Transcript saved automatically** confirmation displays the filename and path, with **Open saved transcript**. Edited text shows an unsaved-changes warning and **Save changes**, which updates that same file with conflict detection. **Export a Markdown copy…** is a separate, deliberate action. Closing and reopening the window keeps this destination; **Save manually instead** returns to manual Markdown export. This action requires a writable local project folder and is disabled for reMarkable folders.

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

Opening the navigation voice icon captures the current local folder and subfolder as the default for **Save as Markdown**. The transcription panel displays this location; the native save dialog opens there with the suggested transcript filename. Switching to manual save from a project audio action retains its folder as the suggested location. Running jobs retain their captured destination.

## Progress, timestamps and speakers

Progress reports the current processing step: audio preparation, speaker analysis, transcription, and formatting/saving. Percentages come from engine callbacks, apply to the current step, and can restart when the step changes. Preparation, model loading and final clustering may be indeterminate. They are not a percentage-based time estimate for the whole job. Completion reaches 100% after the requested processing and automatic save finish.

**Timestamps** use Whisper's offsets in the original recording, including silence removed for recognition. The Markdown output includes ranges such as `[00:00:03–00:00:07]`. Word timing is used to split text at detected speaker changes where available; otherwise original segment timing is retained. Timing is approximate.

**Speaker labels** uses optional local sherpa-onnx speaker analysis on the prepared mono audio, rather than treating stereo channels as people. It groups recurring voices as Speaker 1, Speaker 2, etc., per recording. **Number of speakers** can be left empty for automatic estimation, or set to a known count from 1 to 20. Overlap and unmatched speech can remain unassigned. Speaker count and attribution need review, especially with noise, short turns, similar voices, music or background speech.

Names are entered manually in the result's speaker-name fields. Renaming preserves edits to the transcript text. Names are not inferred from voice identity, and no reusable voice-profile database is created. Save those edits with **Save changes** when the transcript was automatically written to a folder.

### Optional local speaker-analysis setup

The tested runtime uses Python 3.11, `sherpa-onnx==1.13.8` and `soundfile==0.14.0`. On macOS, create a virtual environment at `~/Library/Application Support/app.notesdive.desktop/diarization-venv` and install [the pinned requirements](../scripts/requirements-diarization.txt).

Place these separately downloaded model files in `~/Library/Application Support/app.notesdive.desktop/diarization-models/`:

- `segmentation.onnx`: the float `model.onnx` from the [official pyannote segmentation export](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-segmentation-models). Retain its license alongside the model.
- `embedding.onnx`: `wespeaker_en_voxceleb_resnet34_LM.onnx` from the [official speaker model release](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models).

NotesDive detects these files and the virtual environment. The runtime and weights are not bundled in the installer. Without them, ordinary transcription and timestamps remain available, and the speaker-label option is disabled. Setup requires internet; runtime processing uses local models only.

## Speech detection and repetition

NotesDive disables reuse of prior decoded text between audio windows. If `ggml-silero-v6.2.0.bin` is installed beside the selected Whisper model, it also enables local Silero voice activity detection with a maximum 30-second speech segment. The VAD model can be obtained from the [official whisper.cpp VAD repository](https://huggingface.co/ggml-org/whisper-vad). It is not a transcription model and is excluded from the model selector.

This reduces silence-related hallucinations and runaway repetition in long recordings. It cannot guarantee accuracy or perfect speech detection, especially for quiet speech. A transcript containing excessive repeated phrases shows a review warning; the original output remains available to edit or save.

## Results and limits

The window keeps its recording and transcript during the current app session, including when closed and reopened. Microphone audio is held in a temporary local file. Save the recording and/or Markdown transcript to keep them after quitting. A failed or cancelled transcription leaves the previous transcript available.

Transcription runs in the background and can take substantial time. The elapsed-time indicator is not a percentage estimate. Imported recordings are limited by available disk space and memory; each conversion/transcription process has a six-hour limit.

Speech recognition can mishear names, dates and technical vocabulary. Review the result against the recording. This implementation provides plain text transcription without speaker identification, live captions or timestamps. Microphone support depends on the OS and webview; importing a recording is available when microphone recording is unsupported.

## Validation

Unit tests cover Markdown generation, setup validation, subprocess success/failure, cancellation, filenames containing spaces and shell metacharacters, and output preservation. Browser integration tests use mocked native dialogs, transcription processes and microphone capture in Chromium and WebKit. The 0.19.0 local build was also tested with real whisper.cpp inference on a known Dutch reference and an entire 69-minute MP3, and with import, transcription and Markdown export in the installed app. See the [validation report](testing/local-transcription-2026-11-19.md). Real microphone capture and the macOS permission prompt were not exercised in that run; recognition accuracy still needs review against the audio.
