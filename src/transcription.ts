export type TranscriptDestination = { folder: string; directory: string; label: string };
export const recordingMimeTypes = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"];
export function recordingExtension(mime: string): string {
  if (mime.includes("mp4")) return "mp4";
  if (mime.includes("ogg")) return "ogg";
  return "webm";
}
export function transcriptMarkdown(source: string, text: string): string {
  const name = source.split(/[\\/]/).pop() ?? source;
  const title = name.replace(/\.[^.]+$/, "").replace(/[\r\n]/g, " ").replace(/[\\`*_{}[\]<>()#!|]/g, "\\$&");
  return `# Transcript — ${title}\n\n${text.trim()}\n`;
}
export function audioData(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("Could not read microphone recording."));
    reader.readAsDataURL(blob);
  });
}

export function hasRepetition(text: string): boolean {
  const lines = text.split(/\r?\n/).map((line) => line.trim().toLowerCase()).filter(Boolean);
  const counts = new Map<string, number>();
  for (const line of lines) {
    const count = (counts.get(line) ?? 0) + 1;
    counts.set(line, count);
    const phrase = line.length >= 20 || /^[*_. -]{3,}$/.test(line);
    if (count >= (phrase ? 12 : 30) && count / lines.length > (phrase ? 0.1 : 0.5)) return true;
  }
  return false;
}
