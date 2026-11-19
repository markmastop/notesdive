import { describe, expect, it } from "vitest";
import { recordingExtension, transcriptMarkdown } from "./transcription";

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
