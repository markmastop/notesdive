import { describe, expect, it } from "vitest";
import { researchMarkdown, researchPrompt, researchSource } from "./research";

describe("research provenance", () => {
  it("preserves supplied URLs and excerpts without treating links as retrieved evidence", () => {
    const source = researchSource("Evidence [original]", "https://example.com/paper?q=one&v=2", "Exact supplied excerpt");
    const prompt = researchPrompt("Explain", [source]);
    expect(prompt).toContain(source.url);
    expect(prompt).toContain("Exact supplied excerpt");
    expect(prompt).toContain("not retrieved or verified");
    expect(prompt).not.toContain("note context");
    expect(researchPrompt("Explain", [source], "Private note")).toContain("Private note");
    const text = researchMarkdown("Draft answer", "test/model:free", [source], new Date("2026-11-02T10:00:00Z"));
    expect(text).toContain("[Evidence \\[original\\]](<https://example.com/paper?q=one&v=2>)");
    expect(text).toContain("Added 2026-11-02");
    expect(text).toContain("not been independently verified");
  });
  it("marks truncated answers in saved Markdown", () => {
    const text = researchMarkdown("Partial text", "test/model:free", [], new Date("2026-11-02T10:00:00Z"), true);
    expect(text).toContain("> Partial AI answer: generation stopped or reached its output limit.");
    expect(text).toContain("Partial text");
  });
  it("labels local model provenance without attributing it to a cloud service", () => {
    const text = researchMarkdown("Lokaal antwoord", "qwen3-4b", [], new Date("2026-11-19T10:00:00Z"), false, "local");
    expect(text).toContain("AI draft · Local Qwen / qwen3-4b");
    expect(text).not.toContain("OpenRouter");
  });
  it("rejects executable and local source URLs", () => {
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,test", "relative/path"]) {
      expect(() => researchSource("Source", url, "")).toThrow();
    }
    expect(researchSource("", "https://example.com", "").title).toBe("example.com");
  });
});

describe("research prompt with web results", () => {
  it("numbers Tavily results, dates them and asks the model to cite them", () => {
    const prompt = researchPrompt("What changed in NIS2?", [], undefined, {
      date: "2026-11-27", answer: "A short summary.",
      results: [{ title: "First", url: "https://example.com/1", excerpt: "One" }, { title: "Second", url: "https://example.org/2", excerpt: "" }],
    });
    expect(prompt).toContain("retrieved through Tavily on 2026-11-27");
    expect(prompt).toContain("cite them as [1], [2]");
    expect(prompt).toContain("Search summary: A short summary.");
    expect(prompt).toContain("[1] First\nURL: https://example.com/1\nExcerpt: One");
    expect(prompt).toContain("[2] Second\nURL: https://example.org/2\nExcerpt: No excerpt.");
  });
});
