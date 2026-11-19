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
