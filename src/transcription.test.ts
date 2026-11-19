import { describe, expect, it } from "vitest";
import { hasRepetition, recordingExtension, transcriptMarkdown } from "./transcription";

describe("local transcription", () => {
  it("creates Markdown with the source title and preserves the reviewed transcript", () => {
    expect(transcriptMarkdown("/recordings/Team meeting.m4a", "  Hello.\n\nNext point.  "))
      .toBe("# Transcript — Team meeting\n\nHello.\n\nNext point.\n");
    expect(transcriptMarkdown("C:\\recordings\\[Meeting].mp4", "Text"))
      .toBe("# Transcript — \\[Meeting\\]\n\nText\n");
  });
  it("keeps filenames from injecting headings or links", () => {
    expect(transcriptMarkdown("/audio/#[click](example).mp3", "Text"))
      .toBe("# Transcript — \\#\\[click\\]\\(example\\)\n\nText\n");
  });
  it("matches microphone container extensions", () => {
    expect(recordingExtension("audio/mp4;codecs=mp4a.40.2")).toBe("mp4");
    expect(recordingExtension("audio/ogg;codecs=opus")).toBe("ogg");
    expect(recordingExtension("audio/webm;codecs=opus")).toBe("webm");
  });
});


it("flags repetitive inference without flagging normal short acknowledgements", () => {
  expect(hasRepetition("A phrase that loops.\n".repeat(30))).toBe(true);
  expect(hasRepetition("***\n".repeat(30))).toBe(true);
  expect(hasRepetition("Hoi.\n".repeat(30))).toBe(true);
  expect(hasRepetition("Ja.\n".repeat(20) + Array.from({ length: 60 }, (_, index) => `A distinct sentence ${index}.`).join("\n"))).toBe(false);
});

it("formats original recording times and stable speaker labels", async () => {
  const { formatTranscript, timestamp, renameSpeaker } = await import("./transcription");
  const result = { text: "Hello. Yes.", speakerCount: 2, warnings: [], segments: [
    { startMs: 3000, endMs: 6100, text: "Hello.", speaker: 1, overlap: false },
    { startMs: 6500, endMs: 8000, text: "Yes.", speaker: 2, overlap: false },
  ] };
  const text = formatTranscript(result, true, true);
  expect(text).toBe("[00:00:03–00:00:06] **Speaker 1:** Hello.\n\n[00:00:06–00:00:08] **Speaker 2:** Yes.");
  const edited = text.replace("Hello.", "Corrected text.");
  expect(renameSpeaker(edited, 1, "Mark")).toContain("**Mark (Speaker 1):** Corrected text.");
  expect(renameSpeaker(renameSpeaker(edited, 1, "Mark"), 1, "Alex")).toContain("**Alex (Speaker 1):** Corrected text.");
  expect(renameSpeaker(edited, 1, "$&\n**")).toContain("**$& \\*\\* (Speaker 1):**");
  expect(timestamp(3661000)).toBe("01:01:01");
  expect(formatTranscript(result, false, false)).toBe("Hello.\n\nYes.");
});

it("names Markdown transcripts from recording metadata with a local save-time fallback", async () => {
  const { transcriptFilename } = await import("./transcription");
  const now = new Date("2026-11-19T09:05:00Z");
  expect(transcriptFilename("/audio/2026_11_18 15∶00∶07.mp3", now, "Europe/Amsterdam")).toBe("transcribt-20261118-1500.md");
  expect(transcriptFilename("/audio/2026-11-18_143148.wav", now, "Europe/Amsterdam")).toBe("transcribt-20261118-1431.md");
  expect(transcriptFilename("/audio/meeting.mp3", now, "Europe/Amsterdam")).toBe("transcribt-20261119-1005.md");
  expect(transcriptFilename("2026_02_31 15∶00∶00.mp3", now, "Europe/Amsterdam")).toBe("transcribt-20261119-1005.md");
});
