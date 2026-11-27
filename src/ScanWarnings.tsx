import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CloudDownload, FolderX, LoaderCircle, TriangleAlert } from "lucide-react";
import { desktop } from "./api";

export const CLOUD_ONLY = "This file is stored in the cloud. Download it in Finder to include its contents.";
const MISSING = [/no longer available/i, /Folder unavailable/i, /Folder location changed/i, /No such file or directory/i];

type Group =
  | { kind: "cloud"; root: string; paths: string[] }
  | { kind: "missing"; root: string; message: string }
  | { kind: "other"; root: string; items: string[] };

const name = (path: string) => path.replace(/\/$/, "").split("/").pop() || path;

/**
 * Turns raw scan warnings ("<root>: <path>: <message>") into one entry per folder and reason,
 * counting each file once even when nested linked folders report it twice.
 */
export function groupWarnings(warnings: string[], roots: string[]): Group[] {
  const sorted = [...new Set(roots.map((root) => root.replace(/\/$/, "")))].sort((a, b) => b.length - a.length);
  const outermost = (absolute: string) => [...sorted].reverse().find((root) => absolute === root || absolute.startsWith(`${root}/`));
  const cloud = new Map<string, Set<string>>();
  const missing = new Map<string, string>();
  const other = new Map<string, Set<string>>();
  for (const warning of warnings) {
    const root = sorted.find((candidate) => warning.startsWith(`${candidate}: `) || warning.startsWith(`${candidate}/`));
    if (!root) { other.set("", (other.get("") ?? new Set()).add(warning)); continue; }
    const rest = warning.slice(root.length).replace(/^\/|^: /, "");
    if (MISSING.some((pattern) => pattern.test(rest)) && !rest.includes(CLOUD_ONLY)) { missing.set(root, rest); continue; }
    if (rest.endsWith(CLOUD_ONLY)) {
      const relative = rest.slice(0, -CLOUD_ONLY.length).replace(/: $/, "");
      const absolute = `${root}/${relative}`;
      const owner = outermost(absolute) ?? root;
      cloud.set(owner, (cloud.get(owner) ?? new Set()).add(absolute.slice(owner.length + 1)));
      continue;
    }
    other.set(root, (other.get(root) ?? new Set()).add(rest));
  }
  // A missing outer folder hides the same folder reported again through a nested link.
  return [
    ...[...missing].map(([root, message]) => ({ kind: "missing" as const, root, message })),
    ...[...cloud].map(([root, paths]) => ({ kind: "cloud" as const, root, paths: [...paths].sort() })).sort((a, b) => b.paths.length - a.paths.length),
    ...[...other].map(([root, items]) => ({ kind: "other" as const, root, items: [...items] })),
  ];
}

export function warningCount(groups: Group[]) {
  return groups.reduce((sum, group) => sum + (group.kind === "cloud" ? group.paths.length : group.kind === "missing" ? 1 : group.items.length), 0);
}

export function ScanWarnings({ warnings, roots, workspaceFolders, projectFor, removeFolder, fixProject, refresh, notify }: {
  warnings: string[];
  roots: string[];
  workspaceFolders: string[];
  projectFor: (folder: string) => { id: string; name: string } | undefined;
  removeFolder: (folder: string) => Promise<unknown>;
  fixProject: (id: string) => void;
  refresh: () => void;
  notify?: (message: string) => void;
}) {
  const groups = useMemo(() => groupWarnings(warnings, roots), [warnings, roots]);
  const [working, setWorking] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  if (!groups.length) return null;
  const download = async (root: string, paths: string[]) => {
    setWorking(root); setError(""); setNotice("");
    try {
      const report = await invoke<{ downloaded: number; failed: string[] }>("download_cloud_files", { folder: root, paths });
      const message = `${report.downloaded} of ${paths.length} files from ${name(root)} downloaded.${report.failed.length ? ` ${report.failed.length} could not be downloaded.` : ""}`;
      setNotice(message); notify?.(message);
      refresh();
    } catch (reason) { setError(String(reason)); }
    finally { setWorking(""); }
  };
  return <div className="scan-warnings">
    <p className="scan-warnings-intro">These sources could not be checked, so their tasks and files may be missing. Nothing is changed or downloaded unless you choose an action.</p>
    {notice && <p className="web-notice" role="status">{notice}</p>}
    {error && <p className="web-error" role="alert">{error}</p>}
    <ul>
      {groups.map((group) => {
        const project = projectFor(group.root);
        return <li key={`${group.kind}:${group.root}`} className={`scan-warning scan-${group.kind}`}>
          {group.kind === "cloud" ? <CloudDownload size={15} aria-hidden="true" /> : group.kind === "missing" ? <FolderX size={15} aria-hidden="true" /> : <TriangleAlert size={15} aria-hidden="true" />}
          <div>
            <strong title={group.root}>{name(group.root) || "Other"}</strong>
            {group.kind === "cloud" && <>
              <p>{group.paths.length} {group.paths.length === 1 ? "note is" : "notes are"} stored in the cloud only (iCloud Drive or OneDrive).</p>
              <details><summary>Show files</summary><ul>{group.paths.slice(0, 60).map((path) => <li key={path}>{path}</li>)}{group.paths.length > 60 && <li>…and {group.paths.length - 60} more</li>}</ul></details>
              <p className="scan-tip">Tip: in Finder, choose “Keep Downloaded” (iCloud) or “Always keep on this device” (OneDrive) on this folder.</p>
              <button className="quiet-button" disabled={!desktop || !!working} onClick={() => void download(group.root, group.paths)}>
                {working === group.root ? <><LoaderCircle size={13} className="spin" /> Downloading…</> : <>Download {group.paths.length} {group.paths.length === 1 ? "file" : "files"}</>}
              </button>
            </>}
            {group.kind === "missing" && <>
              <p>This linked folder no longer exists at <code>{group.root}</code>. It may have been renamed, moved or removed.</p>
              <div className="scan-actions">
                {project && <button className="quiet-button" onClick={() => fixProject(project.id)}>Reconnect in {project.name}</button>}
                {workspaceFolders.includes(group.root) && <button className="quiet-button" disabled={!!working}
                  onClick={() => { setWorking(group.root); void removeFolder(group.root).then(() => { const message = `${name(group.root)} removed from NotesDive. Its files were not touched.`; setNotice(message); notify?.(message); }, (reason) => setError(String(reason))).finally(() => setWorking("")); }}>
                  Remove from NotesDive</button>}
              </div>
            </>}
            {group.kind === "other" && <ul className="scan-other">{group.items.slice(0, 20).map((item) => <li key={item}>{item}</li>)}</ul>}
          </div>
        </li>;
      })}
    </ul>
  </div>;
}
