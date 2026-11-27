import { useEffect, useMemo, useState } from "react";
import { DocumentActions } from "./DocumentActions";
import { ScanWarnings, groupWarnings, warningCount } from "./ScanWarnings";
import { ArrowUpRight, CalendarDays, ChevronRight, CircleDot, Plus, Radio, Sun, X } from "lucide-react";
import type { RemarkableScopeData } from "./useRemarkableScope";
import { folderName, type ProjectTodo, type Projects } from "./projects";
import { selectedProject } from "./projectScope";
import { localToday, type TodoMetadataChange } from "./todos";
import { dayOverview, isTemplateTask, readStreams, saveStreams, streamData, type DayGroupId, type Stream } from "./cockpit";
import { recentDocuments, type HomeData, type HomeEntry, type HomeTask } from "./home";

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

export function HomeView({ config, cloud, data, loading, busy, open, openInProject, toggle, schedule, showTasks, showProjectTasks, warningActions }: {
  config: Projects;
  cloud: RemarkableScopeData;
  data: HomeData;
  loading: boolean;
  busy: boolean;
  open: (folder: string, path: string, page?: number) => void;
  openInProject: (projectId: string, folder: string, path: string) => void;
  toggle: (task: ProjectTodo) => Promise<boolean>;
  schedule: (task: ProjectTodo, change: TodoMetadataChange) => Promise<boolean>;
  showTasks: () => void;
  showProjectTasks: (id: string) => void;
  warningActions: Omit<Parameters<typeof ScanWarnings>[0], "warnings">;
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
  const [streamsOpen, setStreamsOpen] = useState(() => { try { return localStorage.getItem("notesdive:home-streams-open") !== "false"; } catch { return true; } });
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
    // Strictly newest first: the later of when you last opened or last changed a file.
    const history = new Map(recentDocuments().map((item) => [`${item.folder}/${item.path}`, item.openedAt]));
    return data.entries
      .map((entry) => ({ entry, time: Math.max(history.get(`${entry.folder}/${entry.path}`) ?? 0, entry.modified || 0) }))
      .sort((a, b) => b.time - a.time || a.entry.name.localeCompare(b.entry.name))
      .slice(0, 30);
  }, [data.entries, historyVersion]);
  const fileKey = (folder: string, path: string) => `${folder}/${path}`;
  // "Up next": open, unplanned tasks from the files you worked in most recently.
  const upNext = useMemo(() => {
    const week = Date.now() - 7 * 86_400_000;
    const rank = new Map(recent.filter(({ time }) => time >= week).slice(0, 12).map(({ entry }, index) => [fileKey(entry.folder, entry.path), index]));
    return overview.later.filter((task) => rank.has(fileKey(task.folder, task.path)))
      .sort((a, b) => rank.get(fileKey(a.folder, a.path))! - rank.get(fileKey(b.folder, b.path))! || a.line - b.line)
      .slice(0, 8);
  }, [overview.later, recent]);
  const modified = useMemo(() => new Map(data.entries.map((entry) => [fileKey(entry.folder, entry.path), entry.modified])), [data.entries]);
  const byProject = useMemo(() => {
    const shown = new Set(upNext);
    const groups = new Map<string, { id: string | null; name: string; color?: string; tasks: HomeTask[] }>();
    for (const task of overview.later) {
      const owner = project(task.projectIds, task.folder);
      const key = owner?.id ?? "";
      if (!groups.has(key)) groups.set(key, { id: owner?.id ?? null, name: owner?.name ?? "Other folders", color: owner?.color, tasks: [] });
      groups.get(key)!.tasks.push(task);
    }
    return [...groups.values()].map((group) => ({ ...group,
      top: group.tasks.filter((task) => !shown.has(task))
        .sort((a, b) => (modified.get(fileKey(b.folder, b.path)) ?? 0) - (modified.get(fileKey(a.folder, a.path)) ?? 0) || a.line - b.line).slice(0, 3) }))
      .sort((a, b) => b.tasks.length - a.tasks.length);
  }, [overview.later, upNext, modified, config.projects]);
  const [scheduling, setScheduling] = useState(false);
  const weekEnd = useMemo(() => {
    const day = clock.getDay(); // 0 Sunday … 6 Saturday
    const end = new Date(clock);
    end.setDate(clock.getDate() + (day < 5 ? 5 - day : day === 0 ? 0 : 7 - day));
    return localToday(end);
  }, [today]);
  const plan = async (task: HomeTask, change: TodoMetadataChange) => {
    if (task.readOnly || scheduling || busy) return;
    setScheduling(true); setError("");
    try { await schedule(task, change); } catch (reason) { setError(String(reason)); } finally { setScheduling(false); }
  };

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
      <button className="home-task-title" title={`${task.text} — open ${display(task.path)}`} disabled={busy} onClick={() => open(task.folder, task.path, task.page)}>{task.text}</button>
      <button className="home-file-chip" disabled={busy} title={`${task.folder}/${task.path}`} onClick={() => open(task.folder, task.path, task.page)}>
        ↳ {display(task.path)}
      </button>
      {projectTag(task.projectIds, task.folder)}
      {!task.readOnly && <span className="home-task-plan" role="group" aria-label={`Plan ${task.text}`}>
        {task.due !== today && <button disabled={busy || scheduling} title="Due today" aria-label={`Due today: ${task.text}`} onClick={() => void plan(task, { due: today })}><Sun size={13} aria-hidden="true" /></button>}
        {task.due !== weekEnd && weekEnd !== today && <button disabled={busy || scheduling} title="Due this week" aria-label={`Due this week: ${task.text}`} onClick={() => void plan(task, { due: weekEnd })}><CalendarDays size={13} aria-hidden="true" /></button>}
        {task.stage !== "doing" && <button disabled={busy || scheduling} title="Mark as doing" aria-label={`Doing: ${task.text}`} onClick={() => void plan(task, { stage: "doing" })}><CircleDot size={13} aria-hidden="true" /></button>}
      </span>}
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
            {data.warnings.length > 0 && <> · <details className="home-warnings"><summary>{warningCount(groupWarnings(data.warnings, warningActions.roots))} not checked</summary>
              <div><ScanWarnings warnings={data.warnings} {...warningActions} /></div>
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
            {upNext.length > 0 && <section className="home-group home-group-next" aria-label="Up next">
              <h2>Up next <span>from files you worked on</span></h2>
              <ul>{upNext.map((task) => renderTask(task))}</ul>
            </section>}
            {byProject.length > 0 && <section className="home-projects" aria-label="Unplanned by project">
              <h2>Unplanned by project</h2>
              <div className="home-project-cards">
                {byProject.map((group) => <article key={group.id ?? "other"} className={`home-project-card${group.color ? ` project-${group.color}` : ""}`} aria-label={group.name}>
                  <button className="home-project-card-heading" disabled={busy || !group.id} onClick={() => group.id && showProjectTasks(group.id)}
                    title={group.id ? `Open the tasks of ${group.name}` : undefined}>
                    <span className="home-project-dot" aria-hidden="true" /><span className="home-project-card-name">{group.name}</span>
                    <span className="home-project-card-count">{group.tasks.length} open</span>{group.id && <ChevronRight size={14} aria-hidden="true" />}
                  </button>
                  {group.top.length > 0 && <ul>{group.top.map((task) => renderTask(task))}</ul>}
                </article>)}
              </div>
            </section>}
            {overview.later.length > 0 && <button className="home-later" onClick={showTasks}>
              <span>Later or no date</span><span>{overview.later.length} tasks</span><ChevronRight size={15} aria-hidden="true" />
            </button>}
            {cloud.loading && <p className="home-empty">Checking reMarkable…</p>}
          </section>
          <aside className="home-day-side">
            <section aria-label="Continue">
              <h2>Continue</h2>
              <ul className="home-recent">
                {recent.map(({ entry, time }) => {
                  const owner = entry.remarkableId ? undefined : project(entry.projectIds, entry.folder);
                  return <li key={`${entry.folder}/${entry.path}`}><DocumentActions folder={entry.remarkableId ? undefined : entry.folder} path={entry.path} disabled={busy}>
                    <button disabled={busy} title={owner ? `Open in ${owner.name}: ${entry.folder}/${entry.path}` : `${entry.folder}/${entry.path}`}
                      onClick={() => owner ? openInProject(owner.id, entry.folder, entry.path) : open(entry.folder, entry.path)}>
                      <span className={`home-project-dot${owner ? ` project-${owner.color}` : ""}`} aria-hidden="true" />
                      <span className="home-recent-name">{display(entry.path)}</span>
                      <span className="home-recent-project">{owner?.name ?? folderName(entry.folder)}</span>
                      <span className="home-recent-time">{timeLabel(time)}</span>
                    </button>
                  </DocumentActions></li>;
                })}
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
                    : <li key={`d:${row.entry.folder}/${row.entry.path}`}><DocumentActions folder={row.entry.remarkableId ? undefined : row.entry.folder} path={row.entry.path} disabled={busy}><button disabled={busy} onClick={() => open(row.entry.folder, row.entry.path)}>
                      <span className="home-stream-kind">Note</span><span className="home-recent-name">{display((row.entry as HomeEntry).path)}</span><span className="home-recent-time">{timeLabel(row.entry.modified)}</span></button></DocumentActions></li>)}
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
