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

export type TranscriptSegment = { startMs: number; endMs: number; text: string; speaker: number | null; overlap: boolean };
export type TranscriptResult = { text: string; segments: TranscriptSegment[]; speakerCount: number; warnings: string[] };
export type TranscriptionProgress = { phase: string; percent: number | null };
export function timestamp(milliseconds: number): string {
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map((value) => String(value).padStart(2, "0")).join(":");
}
function speakerLabel(id: number, name = ""): string {
  const safe = name.replace(/[\r\n]+/g, " ").trim().slice(0, 80).replace(/[\\`*_{}[\]<>]/g, "\\$&");
  return `**${safe ? `${safe} (Speaker ${id})` : `Speaker ${id}`}:**`;
}
export function formatTranscript(result: TranscriptResult, timestamps: boolean, speakers: boolean): string {
  if (!result.segments.length) return result.text;
  return result.segments.map((segment) => {
    const time = timestamps ? `[${timestamp(segment.startMs)}–${timestamp(segment.endMs)}] ` : "";
    const label = speakers ? segment.speaker !== null ? speakerLabel(segment.speaker) + " " : segment.overlap ? "**Multiple speakers:** " : "**Unknown speaker:** " : "";
    return `${time}${label}${segment.text.trim()}`;
  }).join("\n\n");
}
export function renameSpeaker(text: string, id: number, name: string): string {
  if (!Number.isInteger(id) || id < 1) return text;
  const pattern = new RegExp(`^(\\[[^\\]\\n]+\\]\\s*)?\\*\\*(?:[^\\n]*? \\()?Speaker ${id}\\)?:\\*\\*`, "gm");
  return text.replace(pattern, (_whole, time: string | undefined) => `${time ?? ""}${speakerLabel(id, name)}`);
}
export function readTranscriptionPreference(key: string, fallback: boolean): boolean {
  try { const value = localStorage.getItem(key); return value === null ? fallback : value === "true"; } catch { return fallback; }
}

export function transcriptFilename(source: string, now = new Date(), timeZone?: string): string {
  const name = source.split(/[\\/]/).pop() ?? source;
  const match = name.match(/(\d{4})[-_]?(\d{2})[-_]?(\d{2})[ T_-]+(\d{2})[:∶_-]?(\d{2})/);
  if (match) {
    const [, year, month, day, hour, minute] = match;
    const parsed = new Date(Date.UTC(+year, +month - 1, +day, +hour, +minute));
    if (parsed.getUTCFullYear() === +year && parsed.getUTCMonth() + 1 === +month && parsed.getUTCDate() === +day && +hour < 24 && +minute < 60) {
      return `transcribt-${year}${month}${day}-${hour}${minute}.md`;
    }
  }
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((part) => [part.type, part.value]));
  return `transcribt-${parts.year}${parts.month}${parts.day}-${parts.hour}${parts.minute}.md`;
}
