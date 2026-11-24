# Research assistant (unreleased)

This describes version 0.21.1 development and its local installer; publishing is a separate step.

Choose the vertical **Research** tab on the right edge of any screen: Home, projects, tasks, files, reMarkable or settings. The assistant slides in as a full-height panel without navigating away from your current screen. Choose the tab again, the close button, or press Escape inside the panel to close it. The conversation and question draft remain available when you reopen it with the same context. The drawer overlays the workspace, so the same layout works in compact windows.

## Built-in local Qwen

Local mode is the default. Open **Settings → Local AI · Qwen → Configure AI**, or use the vertical **Research** tab. The assistant uses the saved local/online mode; choose **On this computer · Qwen** under its gear settings when needed. No Ollama, Python, system server, account or API key is required. The macOS 13.3+ Apple Silicon app bundles a pinned llama.cpp runtime.

Choose **Download Qwen3 4B** (about 2.5 GB) or **Download Qwen3 8B** (about 5.0 GB). Downloads explicitly contact the official Qwen Hugging Face repository, follow HTTPS redirects to its file delivery service, and include no note text. They are pinned to a repository revision, expected file size and SHA-256 digest. Alternatively choose **Import** and select the matching official `Qwen3-4B-Q4_K_M.gguf` or `Qwen3-8B-Q4_K_M.gguf` file; imports work without internet access. Files with a different digest are rejected. Temporary files are removed after failure or cancellation; interrupted downloads restart from the beginning.

Models are stored under the operating system app-data folder in `local-ai/models`, separately from notes and the app bundle. They survive app updates. **Remove** deletes the selected installed weights. No research conversation is persisted to disk. Approximate memory guidance: 8 GB minimum / 16 GB recommended for 4B, 16 GB minimum / 24 GB recommended for 8B. Context, other running apps and hardware affect available memory and speed; these are not performance guarantees.

The everyday assistant shows **Document** / **General question**, a conversation and an input fixed at the bottom. Provider choice, model management, source excerpts and explanatory text are behind the gear button. If no local model is installed, setup opens automatically.

In local mode, an available current Markdown document is included by default. Its filename is shown below **Document**. Use **Summarize**, **Action items** or **Rewrite** for a one-click request in the document's language, or type a custom question. These actions generate a draft and do not replace the source document. **General question** starts a fresh conversation without document context. Changing the local document context also starts fresh and cancels an old in-flight answer; stale completions are discarded. Merely closing and reopening the panel preserves the conversation when its document context remains the same. The General question choice stays independent of later document navigation.

Press Enter to send or Shift+Enter for a new line. Text appears as it is generated. **Copy** copies an answer; **Add to document** explicitly appends it to the current editable note. The header's plus button starts a new conversation. **Stop local AI** cancels a download or generation; a nonempty stopped answer is retained and marked partial. Questions that fail before an answer remain available to retry. Reviewed answers append using the existing note save/conflict handling and identify **Local Qwen** as their provider.

The native backend starts a private, temporary llama.cpp process with a downloaded file path, offline mode, tools disabled, a random loopback port and per-request authentication. It disables environment-based configuration, HTTP proxies and redirects for inference. It never retrieves remote models or falls back to OpenRouter. The process is stopped and reaped after each answer, on errors, on cancellation and on normal app exit, releasing model memory. This deliberately trades warm follow-up speed for predictable memory use.

Each request checks model integrity and measures the actual chat template's token count before inference. Local context is 8,192 tokens with 2,048 reserved for output and a small safety margin. Overlong input is rejected rather than silently truncated. The shared conversation limit of six questions / 64 KB also applies. Whole-library retrieval and embeddings are not implemented; only explicitly included note text and conversation context are used.

Local mode is saved natively. It blocks new OpenRouter and Serper requests, general browser links and automatic/manual update checks. Explicit model downloads and the reMarkable integration remain available, including the browser link to get a pairing code. Connecting reMarkable uses reMarkable Cloud while Qwen inference stays on your computer. Switching to **Online · OpenRouter** enables those online services; switching either direction clears conversation history, source excerpts and included-note selection. Requests already submitted before switching modes may already have reached the remote provider. Local mode does not disconnect unrelated operating system services or other applications. Existing local transcription still uses the configured whisper.cpp and FFmpeg tools.

## Build and validate the runtime

`npm run prepare:local-ai` downloads the official llama.cpp b12532 macOS ARM64 archive and verifies its pinned SHA-256 before extracting the executable and libraries into ignored `src-tauri/runtime/`. It records and checks hashes of prepared files on subsequent builds. Tauri's development and release build hooks run this preparation automatically. Runtime binaries, model files and installers are never committed. Runtime and Qwen licenses are bundled in the app and installer output.

Native unit tests cover pinned catalogue validation, rejected imports, stream parsing, job exclusion and cancellation. Browser tests cover model management, local note context, streaming, no cloud fallback and mode switching. For an explicit live test, place the official compact model in ignored `local-ai-test/Qwen3-4B-Q4_K_M.gguf`, then run `cargo test --manifest-path src-tauri/Cargo.toml live_qwen -- --ignored --nocapture`. This executes the real bundled engine, checks a Dutch summary, rejects overlong input and exercises process cancellation. It uses no cloud inference.

## Connect OpenRouter

Enter your own OpenRouter API key under the panel's settings, then choose **Connect**. NotesDive validates the key before storing it in the operating system keychain. The key is never stored in a note, library, browser storage or repository. Disconnect removes it from the keychain. Network requests are made by the native desktop backend; the browser preview does not support this connection.

The model selector loads the current OpenRouter catalogue and only offers `:free` text models whose listed pricing fields are all zero. Before every question the backend fetches the catalogue again, rejects models that are no longer verifiably free and sends zero price ceilings for prompt, completion and request, with provider fallbacks disabled. There is no paid model fallback, web search plugin, server tool or `:online` variant. A response is withheld if OpenRouter does not report numeric zero cost or returns a different model. Free model availability and rate limits depend on OpenRouter. If zero cost cannot be confirmed, inspect OpenRouter activity before retrying.

## Search the web

Expand **Web search** and enter search terms or reuse the research question. **Google ↗** and **DuckDuckGo ↗** open the search in your browser without an API key. To show Google results in NotesDive, save your own [Serper](https://serper.dev/) key under **Serper settings**, then choose **Search Google here**. The key is stored separately in the system keychain. Only the search terms go to Serper, and each successful search uses your Serper credits.

Each result shows the source link and search snippet. **Copy result** copies these as Markdown; **Add to note** appends them to the current editable note. Open the link to read the original page. Searches do not feed results into OpenRouter automatically.

## Ask and collect sources

1. Choose a local model or, in online mode, a free OpenRouter model, and enter a question.
2. In online mode, optionally enable the document checkbox (**Include this note as context**). It sends the complete current note with that question and is off by default; it resets whenever the current note changes. Local Document mode includes the current note automatically. Without an open Markdown note, this option and insertion are disabled; asking questions still works.
3. Optionally supply source titles, HTTP(S) URLs and pasted excerpts. Click **Add source** before asking. NotesDive does not retrieve the contents of these URLs. Source excerpts are treated as untrusted reference material in the assistant's instructions.
4. Choose **Ask local Qwen** or **Ask OpenRouter**. The **Google** button instead opens your question as a search in your normal browser; it does not import search results. Paid OpenRouter web search is disabled, including with free models.
5. Review the answer and its links. Model text and links are not verified research findings. **Edit text to insert** lets you keep just the portion you want.
6. **Add to document** (local) or **Append answer + sources to note** (online) appends the reviewed Markdown, supplied source links, model identity, date added and an AI-draft notice to the current note. The existing document session performs its normal autosave and conflict handling. Existing note text is preserved. Source links from previous turns are retained in follow-up provenance even if removed from the source form.

Follow-ups resend earlier conversation messages, including previously supplied note context, until **New conversation** clears that history. Editing the text to insert does not change the original answer in conversation history. A conversation supports six questions with a total input limit of 64 KB; the online output budget is 8,192 tokens, or 16,384 for North Mini Code with reasoning disabled (matching the Open Vibe Coder profile). A response that reaches the limit is shown as a partial answer instead of discarded, and inserted text retains that notice. If the model reaches its limit without returning any answer text, NotesDive suggests retrying or choosing another free model. While a request is pending, the panel shows elapsed waiting time next to the question. New answers scroll into view automatically, including follow-ups after long answers. Errors appear next to the question. Failed questions remain available to retry; an online model request times out after 90 seconds; local loading has a 120-second limit and local requests have a 600-second network timeout. In-flight responses remain available while navigating or hiding the panel and are never inserted automatically. The current destination note is shown in the panel; open a Markdown note and explicitly append to that note when ready.

Conversations are temporary and last until **New conversation** or quitting NotesDive. Closing the panel preserves questions, answers, sources and drafts. Online conversations also survive navigation; local conversations reset when their document context changes. Append anything you want to keep permanently to a note. **New conversation** retains the source form but clears conversation history. No research conversations are written to disk by NotesDive; providers may retain submitted data according to their policies.

## Next step

OpenAI is planned as a second provider and is not implemented or enabled in this step.
