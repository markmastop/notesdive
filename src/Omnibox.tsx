import { useEffect, useMemo, useRef, useState } from "react";
import { CheckSquare, FilePlus2, FileText, Globe, ListPlus, Mic, Search, Sparkles } from "lucide-react";
import type { Project, ProjectEntry, ProjectTodo } from "./projects";

type Result =
  | { kind: "file"; key: string; title: string; detail: string; entry: ProjectEntry }
  | { kind: "task"; key: string; title: string; detail: string; task: ProjectTodo }
  | { kind: "action"; key: string; title: string; detail: string; icon: "qwen" | "whisper" | "task" | "note" | "web"; run: () => void };

const display = (path: string) => path.split("/").pop()!.replace(/\.(md|markdown)$/i, "");
const when = (modified: number) => {
  if (!modified) return "";
  const date = new Date(modified > 1e12 ? modified : modified * 1000);
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString([], { day: "numeric", month: "short" });
};

export function Omnibox({ open, close, project, projects, searchFiles, projectTasks, allTasks, openFile, openTask, askQwen, searchWeb, transcribe, addTask, newNote }: {
  open: boolean;
  close: () => void;
  project: Project | undefined;
  projects: Project[];
  searchFiles: (query: string) => Promise<(ProjectEntry & { projectIds?: string[] })[]>;
  projectTasks: ProjectTodo[];
  allTasks: ProjectTodo[];
  openFile: (entry: ProjectEntry) => void;
  openTask: (task: ProjectTodo) => void;
  askQwen: (question: string) => void;
  searchWeb: (query: string) => void;
  transcribe: () => void;
  addTask: ((text: string) => Promise<unknown>) | null;
  newNote: (() => void) | null;
}) {
  const [query, setQuery] = useState("");
  const [everywhere, setEverywhere] = useState(!project);
  const [files, setFiles] = useState<(ProjectEntry & { projectIds?: string[] })[]>([]);
  const [searching, setSearching] = useState(false);
  const [active, setActive] = useState(0);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    restoreFocus.current = document.activeElement as HTMLElement | null;
    setQuery(""); setActive(0); setError(""); setEverywhere(!project);
    requestAnimationFrame(() => input.current?.focus());
    return () => restoreFocus.current?.focus?.();
  }, [open]);

  const command = query.trimStart().startsWith(">");
  const text = command ? query.trimStart().slice(1).trim() : query.trim();
  const inScope = (folder: string) => everywhere || !project || project.folders.includes(folder);

  useEffect(() => {
    if (!open || command || text.length < 2) { setFiles([]); setSearching(false); return; }
    let alive = true;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void searchFiles(text).then((found) => { if (alive) setFiles(found); })
        .catch(() => { if (alive) setFiles([]); })
        .finally(() => { if (alive) setSearching(false); });
    }, 180);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [open, text, command]);

  const projectName = (folder: string) => projects.find((candidate) => !candidate.archived && candidate.folders.includes(folder))?.name ?? folder.split(/[\\/]/).pop() ?? "";

  const results = useMemo<Result[]>(() => {
    const out: Result[] = [];
    if (!command && text.length >= 2) {
      const needle = text.toLowerCase();
      files.filter((entry) => inScope(entry.folder)).slice(0, 8).forEach((entry) => {
        const titleMatch = display(entry.path).toLowerCase().includes(needle);
        out.push({ kind: "file", key: `f:${entry.folder}/${entry.path}`, title: display(entry.path), entry,
          detail: [titleMatch ? projectName(entry.folder) : `mentions “${text}”`, when(entry.modified)].filter(Boolean).join(" · ") });
      });
      const tasks = everywhere || !project ? allTasks : projectTasks;
      tasks.filter((task) => !task.checked && task.text.toLowerCase().includes(needle) && !/(^|\/)_templates\//.test(task.path)).slice(0, 6).forEach((task) => {
        out.push({ kind: "task", key: `t:${task.folder}/${task.path}:${task.line}`, title: task.text, task,
          detail: [task.stage === "doing" ? "Doing" : task.due ? `Due ${task.due}` : "", display(task.path)].filter(Boolean).join(" · ") });
      });
    }
    const subject = text || "";
    if (!command) out.push({ kind: "action", key: "a:qwen", icon: "qwen", title: subject ? `Ask Qwen: “${subject}”` : "Ask Qwen…", detail: "Tab", run: () => askQwen(subject) });
    const webQuery = command ? text.replace(/^web\s*/i, "") : subject;
    if (!command || /^w(e(b)?)?(\s|$)/i.test(text)) out.push({ kind: "action", key: "a:web", icon: "web", title: webQuery ? `Search the web: “${webQuery}”` : "Search the web…", detail: "> web", run: () => searchWeb(webQuery) });
    const wantsTranscribe = !command || "transcribe".startsWith(text.toLowerCase().split(" ")[0] ?? "");
    if (wantsTranscribe) out.push({ kind: "action", key: "a:whisper", icon: "whisper", title: "Record or transcribe audio", detail: "> transcribe", run: transcribe });
    if (addTask) {
      const taskText = command ? text.replace(/^task\s*/i, "") : subject;
      if (!command || /^t(a(s(k)?)?)?(\s|$)/i.test(text)) out.push({ kind: "action", key: "a:task", icon: "task",
        title: taskText ? `New task “${taskText}” in ${project?.name}` : `New task in ${project?.name}…`, detail: "> task",
        run: () => {
          if (!taskText) { setQuery("> task "); return; }
          void addTask(taskText).then(close).catch((reason) => setError(String(reason)));
        } });
    }
    if (newNote && (!command || /^n(o(t(e)?)?)?$/i.test(text))) out.push({ kind: "action", key: "a:note", icon: "note", title: "New note", detail: "⌘N", run: newNote });
    return out;
  }, [files, text, command, everywhere, project, projectTasks, allTasks, addTask, newNote, searchWeb]);

  useEffect(() => { setActive(0); }, [text, command, everywhere]);
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  if (!open) return null;
  const run = (result: Result | undefined) => {
    if (!result) return;
    if (result.kind === "file") { close(); openFile(result.entry); }
    else if (result.kind === "task") { close(); openTask(result.task); }
    else { const keepOpen = result.icon === "task"; if (!keepOpen) close(); result.run(); }
  };
  const groups: [string, Result["kind"]][] = [["Files", "file"], ["Tasks", "task"], ["Ask & do", "action"]];
  let index = -1;

  return <div className="omnibox-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div className="omnibox" role="dialog" aria-modal="true" aria-label="Search, ask or do">
      <div className="omnibox-input">
        <Search size={16} aria-hidden="true" />
        {project && <button className="omnibox-scope" aria-pressed={!everywhere} title="Toggle between this project and everywhere"
          onClick={() => { setEverywhere((value) => !value); input.current?.focus(); }}>{everywhere ? "Everywhere" : `@${project.name}`}</button>}
        <input ref={input} role="combobox" aria-expanded="true" aria-controls="omnibox-results" aria-autocomplete="list"
          aria-activedescendant={results[active] ? `omnibox-${active}` : undefined}
          placeholder={command ? "Command: transcribe, task, note, web" : "Search files and tasks, or ask Qwen…"} value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
            else if (event.key === "ArrowDown") { event.preventDefault(); setActive((value) => Math.min(results.length - 1, value + 1)); }
            else if (event.key === "ArrowUp") { event.preventDefault(); setActive((value) => Math.max(0, value - 1)); }
            else if (event.key === "Enter") { event.preventDefault(); run(results[active]); }
            else if (event.key === "Tab" && !event.shiftKey && !command) { event.preventDefault(); close(); askQwen(text); }
          }} />
        <kbd>esc</kbd>
      </div>
      <div className="omnibox-results" id="omnibox-results" role="listbox" ref={list}>
        {groups.map(([label, kind]) => {
          const items = results.filter((result) => result.kind === kind);
          if (!items.length) return null;
          return <div key={kind} role="group" aria-label={label}>
            <div className="omnibox-group">{label}</div>
            {items.map((result) => {
              index += 1;
              const current = index;
              const Icon = result.kind === "file" ? FileText : result.kind === "task" ? CheckSquare
                : result.icon === "qwen" ? Sparkles : result.icon === "web" ? Globe : result.icon === "whisper" ? Mic : result.icon === "task" ? ListPlus : FilePlus2;
              return <div key={result.key} id={`omnibox-${current}`} data-index={current} role="option" aria-selected={current === active}
                className="omnibox-option" onMouseEnter={() => setActive(current)} onMouseDown={(event) => event.preventDefault()} onClick={() => run(result)}>
                <Icon size={15} aria-hidden="true" className={`omnibox-icon ${result.kind === "action" ? result.icon : result.kind}`} />
                <span className="omnibox-title">{result.title}</span>
                <span className="omnibox-detail">{result.detail}</span>
              </div>;
            })}
          </div>;
        })}
        {!command && text.length >= 2 && searching && <p className="omnibox-status" role="status">Searching…</p>}
        {!command && text.length >= 2 && !searching && !results.some((result) => result.kind !== "action") && <p className="omnibox-status" role="status">No files or tasks match “{text}”.</p>}
        {error && <p className="omnibox-error" role="alert">{error}</p>}
      </div>
      <footer className="omnibox-help"><span>↵ open</span><span>tab ask Qwen</span><span>&gt; command</span><span>↑↓ navigate</span></footer>
    </div>
  </div>;
}
