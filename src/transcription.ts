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
