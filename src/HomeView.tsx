import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight, ChevronRight, Plus, Radio, X } from "lucide-react";
import type { RemarkableScopeData } from "./useRemarkableScope";
import { folderName, type ProjectTodo, type Projects } from "./projects";
import { selectedProject } from "./projectScope";
import { localToday } from "./todos";
import { dayOverview, isTemplateTask, readStreams, saveStreams, streamData, type DayGroupId, type Stream } from "./cockpit";
import { recentDocuments, recentEntries, type HomeData, type HomeEntry, type HomeTask } from "./home";

const groupLabels: Record<DayGroupId, string> = { overdue: "Overdue", doing: "In progress", today: "Today", upcoming: "Next 7 days" };
const stageLabels: Record<string, string> = { doing: "Doing", review: "Review", blocked: "Blocked" };
const display = (path: string) => path.split("/").pop()!.replace(/\.(md|markdown)$/i, "");
const dayLabel = (day: string, today: string) => {
  const [year, month, date] = day.split("-").map(Number);
  const value = new Date(year, month - 1, date);
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  if (day === today) return "Today";
  if (day === localToday(tomorrow)) return "Tomorrow";
  return value.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
};
const timeLabel = (time: number) => {
  if (!time) return "";
  const value = new Date(time);
  const now = new Date();
  if (value.toDateString() === now.toDateString()) return value.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const yesterday = new Date(); yesterday.setDate(now.getDate() - 1);
  if (value.toDateString() === yesterday.toDateString()) return "Yesterday";
  if (now.getTime() - value.getTime() < 6 * 86_400_000) return value.toLocaleDateString(undefined, { weekday: "long" });
  return value.toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

export function HomeView({ config, cloud, data, loading, busy, open, toggle, showTasks }: {
  config: Projects;
  cloud: RemarkableScopeData;
  data: HomeData;
  loading: boolean;
  busy: boolean;
  open: (folder: string, path: string, page?: number) => void;
  toggle: (task: ProjectTodo) => Promise<boolean>;
  showTasks: () => void;
}) {
  const scope = selectedProject(config);
  const library = config.library ?? null;
  const [clock, setClock] = useState(() => new Date());
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [streams, setStreams] = useState<Stream[]>(() => readStreams(library));
  const [streamId, setStreamId] = useState("recent");
  const [streamLimit, setStreamLimit] = useState(8);
  const [streamEditor, setStreamEditor] = useState(false);
  const [streamName, setStreamName] = useState("");
  const [streamProject, setStreamProject] = useState("");
  const [streamTag, setStreamTag] = useState("");
  const [streamValidation, setStreamValidation] = useState("");
  const [streamsOpen, setStreamsOpen] = useState(() => { try { return localStorage.getItem("notesdive:home-streams-open") === "true"; } catch { return false; } });
  useEffect(() => {
    setStreams(readStreams(library)); setStreamId("recent"); setStreamEditor(false);
    setStreamName(""); setStreamProject(""); setStreamTag(""); setStreamValidation("");
  }, [library]);
  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 60_000);
    const update = () => { if (!document.hidden) { setClock(new Date()); setHistoryVersion((value) => value + 1); } };
    window.addEventListener("focus", update);
    window.addEventListener("document-files-changed", update);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", update); window.removeEventListener("document-files-changed", update); };
  }, []);

  const today = localToday(clock);
  const activeProjects = config.projects.filter((project) => !project.archived);
  const project = (ids: string[], folder: string) => ids.map((id) => config.projects.find((item) => item.id === id)).find(Boolean)
    ?? activeProjects.find((item) => item.folders.includes(folder));
  const overview = useMemo(() => dayOverview(data.tasks, today), [data.tasks, today]);
  const planned = overview.groups.reduce((sum, group) => sum + group.tasks.length, 0);
  const overdue = overview.groups.find((group) => group.id === "overdue")!.tasks.length;
  const recent = useMemo(() => {
    const opened = recentEntries(data.entries, recentDocuments());
    const changed = [...data.entries].filter((entry) => !opened.includes(entry)).sort((a, b) => b.modified - a.modified);
    const history = new Map(recentDocuments().map((item) => [`${item.folder}/${item.path}`, item.openedAt]));
    return [...opened, ...changed].slice(0, 8).map((entry) => ({ entry, time: history.get(`${entry.folder}/${entry.path}`) ?? entry.modified }));
  }, [data.entries, historyVersion]);

  const complete = async (task: HomeTask) => {
    if (task.readOnly || working || busy) return;
    setWorking(true); setError("");
    try { await toggle(task); } catch (reason) { setError(String(reason)); } finally { setWorking(false); }
  };

  const streamChoices = [
    { id: "recent", name: "Recent work" },
    { id: "week", name: "This week" },
    ...activeProjects.slice(0, 3).map((item) => ({ id: `project:${item.id}`, name: item.name })),
    ...streams.filter((stream) => !stream.projectId || activeProjects.some((item) => item.id === stream.projectId)),
  ];
  const selectedStreamId = streamChoices.some((choice) => choice.id === streamId) ? streamId : "recent";
  const customStream = streams.find((stream) => stream.id === selectedStreamId);
  const streamProjectId = customStream?.projectId || (selectedStreamId.startsWith("project:") ? selectedStreamId.slice(8) : undefined);
  const feed = streamsOpen ? streamData({ ...data, tasks: data.tasks.filter((task) => !task.checked && !isTemplateTask(task.path)),
    entries: [...data.entries].sort((a, b) => b.modified - a.modified) },
  { projectId: streamProjectId, tag: customStream?.tag, week: selectedStreamId === "week" }, clock) : { tasks: [], entries: [] };
  const feedRows = [...feed.tasks.map((task) => ({ kind: "task" as const, task })), ...feed.entries.map((entry) => ({ kind: "document" as const, entry }))];
  const updateStreams = (next: Stream[]) => {
    try { saveStreams(library, next); setStreams(next); return true; }
    catch { setError("Streams could not be saved on this device. Please try again."); return false; }
  };
  const addStream = (event: React.FormEvent) => {
    event.preventDefault();
    const name = streamName.trim();
    const tag = streamTag.trim().replace(/^#/, "");
    if (!name || streams.length >= 30) return;
    if (tag && !/^[\p{L}\p{N}_-]+$/u.test(tag)) { setStreamValidation("Use one tag with letters, numbers, dashes or underscores."); return; }
    setStreamValidation("");
    const stream = { id: `saved:${crypto.randomUUID()}`, name, projectId: streamProject, tag };
    if (updateStreams([...streams, stream])) {
      setStreamId(stream.id); setStreamLimit(8); setStreamEditor(false); setStreamName(""); setStreamProject(""); setStreamTag("");
    }
  };

  const projectTag = (ids: string[], folder: string) => {
    const owner = project(ids, folder);
    return <span className={`home-project${owner ? ` project-${owner.color}` : ""}`} title={owner?.name ?? folderName(folder)}>
      <span className="home-project-dot" aria-hidden="true" />{owner?.name ?? folderName(folder)}
    </span>;
  };
  const renderTask = (task: HomeTask, group?: DayGroupId) => {
    const status = task.stage && stageLabels[task.stage] && group !== "overdue" ? stageLabels[task.stage] : null;
    const date = task.due ?? task.start;
    return <li className="home-task" key={JSON.stringify([task.folder, task.path, task.offset])}>
      <input type="checkbox" aria-label={`Complete ${task.text}`} checked={false} disabled={busy || working || task.readOnly} onChange={() => void complete(task)} />
      <span className="home-task-title" title={task.text}>{task.text}</span>
      <button className="home-file-chip" disabled={busy} title={`${task.folder}/${task.path}`} onClick={() => open(task.folder, task.path, task.page)}>
        ↳ {display(task.path)}
      </button>
      {projectTag(task.projectIds, task.folder)}
      <span className={`home-task-when${group === "overdue" ? " overdue" : status ? ` stage-${task.stage}` : ""}`}>
        {group === "overdue" && date ? dayLabel(date, today) : status ?? (date ? dayLabel(date, today) : "")}
      </span>
    </li>;
  };

  return (
    <section className="workspace-page home-page home-day" aria-label="Home">
      <div className="home-day-inner">
        <header className="home-day-heading">
          <h1>{clock.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</h1>
          <p>
            {loading ? "Checking your work…" : <>{planned} planned · {overdue ? <span className="overdue">{overdue} overdue</span> : "nothing overdue"}</>}
            {scope && <> · {scope.name}</>}
            {data.warnings.length > 0 && <> · <details className="home-warnings"><summary>{data.warnings.length} not checked</summary>
              <div>{data.warnings.slice(0, 50).map((warning, index) => <p key={index}>{warning}</p>)}{data.warnings.length > 50 && <p>…and {data.warnings.length - 50} more</p>}</div>
            </details></>}
          </p>
        </header>
        {error && <p className="home-error" role="alert">{error}<button className="icon-button" aria-label="Dismiss" onClick={() => setError("")}><X size={13} /></button></p>}
        <div className="home-day-columns">
          <section className="home-day-tasks" aria-label="Day overview">
            {overview.groups.filter((group) => group.tasks.length || group.id === "doing" || group.id === "upcoming").map((group) => (
              <section key={group.id} className={`home-group home-group-${group.id}`} aria-label={groupLabels[group.id]}>
                <h2>{groupLabels[group.id]} <span>{group.tasks.length}</span></h2>
                {group.tasks.length ? <ul>{group.tasks.slice(0, 30).map((task) => renderTask(task, group.id))}</ul>
                  : <p className="home-empty">{loading ? "Checking…" : group.id === "doing" ? "Nothing marked as doing." : "Nothing scheduled."}</p>}
                {group.tasks.length > 30 && <button className="home-more" onClick={showTasks}>{group.tasks.length - 30} more in All tasks <ArrowUpRight size={13} /></button>}
              </section>
            ))}
            {overview.later.length > 0 && <button className="home-later" onClick={showTasks}>
              <span>Later or no date</span><span>{overview.later.length} tasks</span><ChevronRight size={15} aria-hidden="true" />
            </button>}
            {cloud.loading && <p className="home-empty">Checking reMarkable…</p>}
          </section>
          <aside className="home-day-side">
            <section aria-label="Continue">
              <h2>Continue</h2>
              <ul className="home-recent">
                {recent.map(({ entry, time }) => <li key={`${entry.folder}/${entry.path}`}>
                  <button disabled={busy} title={`${entry.folder}/${entry.path}`} onClick={() => open(entry.folder, entry.path)}>
                    <span className={`home-project-dot${project(entry.projectIds, entry.folder) ? ` project-${project(entry.projectIds, entry.folder)!.color}` : ""}`} aria-hidden="true" />
                    <span className="home-recent-name">{display(entry.path)}</span>
                    <span className="home-recent-time">{timeLabel(time)}</span>
                  </button>
                </li>)}
              </ul>
              {!recent.length && <p className="home-empty">{loading ? "Checking…" : "Open or create a note to start working."}</p>}
            </section>
            <details className="home-streams" open={streamsOpen} onToggle={(event) => {
              const value = event.currentTarget.open; setStreamsOpen(value);
              try { localStorage.setItem("notesdive:home-streams-open", String(value)); } catch { /* Layout preference only. */ }
            }}>
              <summary><Radio size={13} aria-hidden="true" /> Streams</summary>
              {streamsOpen && <>
                <div className="home-stream-tabs" role="group" aria-label="Choose a stream">
                  {streamChoices.map((choice) => <button key={choice.id} aria-pressed={selectedStreamId === choice.id}
                    onClick={() => { setStreamId(choice.id); setStreamLimit(8); }}>{choice.name}</button>)}
                  <button aria-expanded={streamEditor} aria-label="Add stream" onClick={() => setStreamEditor(!streamEditor)}><Plus size={13} /></button>
                </div>
                {streamEditor && <form className="cockpit-stream-editor" onSubmit={addStream}>
                  <label>Name<input aria-label="Stream name" value={streamName} maxLength={60} onChange={(event) => setStreamName(event.target.value)} required placeholder="e.g. Decisions" /></label>
                  <label>Project<select aria-label="Stream project" value={streamProject} onChange={(event) => setStreamProject(event.target.value)}><option value="">All projects</option>{activeProjects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
                  <label>Task tag (optional)<input aria-label="Stream task tag" value={streamTag} maxLength={60} onChange={(event) => setStreamTag(event.target.value)} placeholder="#decisions" /></label>
                  {streamValidation && <p role="alert">{streamValidation}</p>}
                  <div><button className="dashboard-create" type="submit" disabled={streams.length >= 30}>Save stream</button><button type="button" className="quiet-button" onClick={() => setStreamEditor(false)}>Cancel</button></div>
                </form>}
                {customStream && <button className="home-more" onClick={() => updateStreams(streams.filter((stream) => stream.id !== customStream.id))}>Remove this stream</button>}
                <ul className="home-recent home-stream-list">
                  {feedRows.slice(0, streamLimit).map((row) => row.kind === "task"
                    ? <li key={`t:${row.task.folder}/${row.task.path}:${row.task.offset}`}><button disabled={busy} onClick={() => open(row.task.folder, row.task.path, row.task.page)}>
                      <span className="home-stream-kind">Task</span><span className="home-recent-name">{row.task.text}</span></button></li>
                    : <li key={`d:${row.entry.folder}/${row.entry.path}`}><button disabled={busy} onClick={() => open(row.entry.folder, row.entry.path)}>
                      <span className="home-stream-kind">Note</span><span className="home-recent-name">{display((row.entry as HomeEntry).path)}</span><span className="home-recent-time">{timeLabel(row.entry.modified)}</span></button></li>)}
                </ul>
                {!feedRows.length && <p className="home-empty">No work matches this stream.</p>}
                {feedRows.length > streamLimit && <button className="home-more" onClick={() => setStreamLimit((limit) => limit + 20)}>Show more</button>}
              </>}
            </details>
          </aside>
        </div>
      </div>
    </section>
  );
}
