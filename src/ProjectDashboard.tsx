import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CalendarDays, ChevronRight, CircleDot, FolderOpen, Link2, Pin, Sun, Tablet } from "lucide-react";
import { desktop } from "./api";
import { DocumentActions } from "./DocumentActions";
import { dayOverview, isTemplateTask, type DayGroupId } from "./cockpit";
import type { HomeTask } from "./home";
import { localToday, type TodoMetadataChange } from "./todos";
import { resourceKey, type Project, type ProjectEntry, type ProjectLink, type ProjectTodo } from "./projects";

const groupLabels: Record<DayGroupId, string> = { overdue: "Overdue", doing: "In progress", today: "Today", upcoming: "Next 7 days" };
const stageLabels: Record<string, string> = { doing: "Doing", review: "Review", blocked: "Blocked" };
const display = (path: string) => path.split("/").pop()!.replace(/\.(md|markdown)$/i, "");
const day = 86_400_000;
const when = (time: number) => {
  if (!time) return "";
  const value = new Date(time), now = new Date();
  if (value.toDateString() === now.toDateString()) return value.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (now.getTime() - value.getTime() < 6 * day) return value.toLocaleDateString(undefined, { weekday: "short" });
  return value.toLocaleDateString(undefined, { day: "numeric", month: "short" });
};
const dayLabel = (iso: string, today: string) => {
  if (iso === today) return "Today";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
};

/** A project at a glance: key numbers, today's work, recent activity and where the open tasks live. */
export function ProjectDashboard({ project, entries, tasks, links, pins, unavailable, warnings, folderLabel, loading, busy,
  openFile, toggle, schedule, showFiles, showTasks }: {
  project: Project;
  entries: ProjectEntry[];
  tasks: ProjectTodo[];
  links: ProjectLink[];
  pins: string[];
  unavailable: string[];
  warnings: string[];
  folderLabel: (folder: string) => string;
  loading: boolean;
  busy: boolean;
  openFile: (folder: string, path: string, page?: number) => void;
  toggle: (task: ProjectTodo) => Promise<boolean>;
  schedule: (task: ProjectTodo, change: TodoMetadataChange) => Promise<boolean>;
  showFiles: () => void;
  showTasks: () => void;
}) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const now = Date.now();
  const today = localToday();
  const weekEnd = useMemo(() => {
    const date = new Date(), weekday = date.getDay();
    date.setDate(date.getDate() + (weekday < 5 ? 5 - weekday : weekday === 0 ? 0 : 7 - weekday));
    return localToday(date);
  }, [today]);
  const open = tasks.filter((task) => !task.checked && !isTemplateTask(task.path));
  const homeTasks: HomeTask[] = open.map((task) => ({ ...task, projectIds: [project.id] }));
  const overview = useMemo(() => dayOverview(homeTasks, today), [tasks, today]);
  const local = entries.filter((entry) => !entry.remarkableId);
  const cloud = entries.filter((entry) => !!entry.remarkableId);
  const recent = [...entries].sort((a, b) => b.modified - a.modified);
  const changedThisWeek = entries.filter((entry) => entry.modified > now - 7 * day).length;
  const overdue = overview.groups.find((group) => group.id === "overdue")!.tasks.length;
  const inProgress = overview.groups.find((group) => group.id === "doing")!.tasks.length;
  const modified = new Map(entries.map((entry) => [resourceKey(entry.folder, entry.path), entry.modified]));
  const upNext = overview.later
    .filter((task) => (modified.get(resourceKey(task.folder, task.path)) ?? 0) > now - 14 * day)
    .sort((a, b) => (modified.get(resourceKey(b.folder, b.path)) ?? 0) - (modified.get(resourceKey(a.folder, a.path)) ?? 0) || a.line - b.line)
    .slice(0, 6);
  const activity = useMemo(() => Array.from({ length: 14 }, (_, index) => {
    const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - (13 - index));
    const end = start.getTime() + day;
    return { label: start.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }), count: entries.filter((entry) => entry.modified >= start.getTime() && entry.modified < end).length };
  }), [entries]);
  const busiest = Math.max(1, ...activity.map((item) => item.count));
  const work = useMemo(() => {
    const counts = new Map<string, { folder: string; path: string; count: number; page?: number }>();
    for (const task of open) {
      const key = resourceKey(task.folder, task.path);
      const item = counts.get(key) ?? { folder: task.folder, path: task.path, count: 0, page: task.page };
      item.count += 1; counts.set(key, item);
    }
    return [...counts.values()].sort((a, b) => b.count - a.count || a.path.localeCompare(b.path)).slice(0, 6);
  }, [tasks]);
  const mostTasks = Math.max(1, ...work.map((item) => item.count));
  const pinned = entries.filter((entry) => pins.includes(resourceKey(entry.folder, entry.path)));

  const act = async (action: () => Promise<unknown>) => {
    if (working || busy) return;
    setWorking(true); setError("");
    try { await action(); } catch (reason) { setError(String(reason)); } finally { setWorking(false); }
  };
  const openLink = (url: string) => desktop
    ? void act(() => invoke("open_web_link", { url }))
    : window.open(url, "_blank", "noopener,noreferrer");

  const row = (task: HomeTask, group?: DayGroupId) => {
    const status = task.stage && stageLabels[task.stage] && group !== "overdue" ? stageLabels[task.stage] : null;
    const date = task.due ?? task.start;
    return <li className="home-task" key={`${task.folder}/${task.path}:${task.offset}`}>
      <input type="checkbox" aria-label={`Complete ${task.text}`} checked={false} disabled={busy || working || task.readOnly}
        onChange={() => void act(() => toggle(task))} />
      <button className="home-task-title" title={`${task.text} — open ${display(task.path)}`} disabled={busy} onClick={() => openFile(task.folder, task.path, task.page)}>{task.text}</button>
      <button className="home-file-chip" disabled={busy} title={`${task.folder}/${task.path}`} onClick={() => openFile(task.folder, task.path, task.page)}>↳ {display(task.path)}</button>
      {!task.readOnly && <span className="home-task-plan" role="group" aria-label={`Plan ${task.text}`}>
        {task.due !== today && <button disabled={busy || working} title="Due today" aria-label={`Due today: ${task.text}`} onClick={() => void act(() => schedule(task, { due: today }))}><Sun size={13} aria-hidden="true" /></button>}
        {task.due !== weekEnd && weekEnd !== today && <button disabled={busy || working} title="Due this week" aria-label={`Due this week: ${task.text}`} onClick={() => void act(() => schedule(task, { due: weekEnd }))}><CalendarDays size={13} aria-hidden="true" /></button>}
        {task.stage !== "doing" && <button disabled={busy || working} title="Mark as doing" aria-label={`Doing: ${task.text}`} onClick={() => void act(() => schedule(task, { stage: "doing" }))}><CircleDot size={13} aria-hidden="true" /></button>}
      </span>}
      <span className={`home-task-when${group === "overdue" ? " overdue" : status ? ` stage-${task.stage}` : ""}`}>
        {group === "overdue" && date ? dayLabel(date, today) : status ?? (date ? dayLabel(date, today) : "")}
      </span>
    </li>;
  };

  return <div className="project-dashboard">
    {error && <p className="home-error" role="alert">{error}</p>}
    <div className="dashboard-tiles" role="group" aria-label="Project at a glance">
      <button className="dashboard-tile" onClick={showTasks}><strong>{open.length}</strong><span>open tasks</span></button>
      <button className={`dashboard-tile${overdue ? " alert" : ""}`} onClick={showTasks}><strong>{overdue}</strong><span>overdue</span></button>
      <button className="dashboard-tile" onClick={showTasks}><strong>{inProgress}</strong><span>in progress</span></button>
      <button className="dashboard-tile" onClick={showFiles}><strong>{changedThisWeek}</strong><span>changed this week</span></button>
      <button className="dashboard-tile" onClick={showFiles}><strong>{local.length}</strong><span>files</span></button>
      {cloud.length > 0 && <button className="dashboard-tile" onClick={showFiles}><strong>{cloud.length}</strong><span>reMarkable</span></button>}
    </div>
    <div className="project-dashboard-columns">
      <div className="project-dashboard-main">
        <section className="dashboard-card" aria-label="Today in this project">
          <h3>Today in this project</h3>
          {overview.groups.filter((group) => group.tasks.length).map((group) => <section key={group.id} className={`home-group home-group-${group.id}`} aria-label={groupLabels[group.id]}>
            <h4>{groupLabels[group.id]} <span>{group.tasks.length}</span></h4>
            <ul>{group.tasks.slice(0, 8).map((task) => row(task, group.id))}</ul>
          </section>)}
          {upNext.length > 0 && <section className="home-group home-group-next" aria-label="Up next">
            <h4>Up next <span>from recently changed files</span></h4>
            <ul>{upNext.map((task) => row(task))}</ul>
          </section>}
          {!overview.groups.some((group) => group.tasks.length) && !upNext.length && <p className="home-empty">{loading ? "Checking tasks…" : open.length ? "Nothing planned. Use the buttons on a task to plan it." : "No open tasks in this project."}</p>}
          {open.length > 0 && <button className="home-later" onClick={showTasks}><span>All open tasks</span><span>{open.length}</span><ChevronRight size={15} aria-hidden="true" /></button>}
        </section>
        <section className="dashboard-card" aria-label="Recently changed">
          <div className="dashboard-card-heading">
            <h3>Recently changed</h3>
            <div className="dashboard-activity" role="img" aria-label={`Files changed per day over the last 14 days: ${activity.map((item) => item.count).join(", ")}`}>
              {activity.map((item) => <span key={item.label} title={`${item.label}: ${item.count} changed`} style={{ height: `${Math.max(8, (item.count / busiest) * 100)}%` }} className={item.count ? "" : "empty"} />)}
            </div>
          </div>
          <ul className="home-recent">
            {recent.slice(0, 8).map((entry) => <li key={resourceKey(entry.folder, entry.path)}>
              <DocumentActions folder={entry.remarkableId ? undefined : entry.folder} path={entry.path} disabled={busy}>
                <button disabled={busy} title={`${entry.folder}/${entry.path}`} onClick={() => openFile(entry.folder, entry.path)}>
                  {entry.remarkableId && <Tablet size={13} aria-hidden="true" />}
                  <span className="home-recent-name">{display(entry.path)}</span>
                  <span className="home-recent-project">{folderLabel(entry.folder)}</span>
                  <span className="home-recent-time">{when(entry.modified)}</span>
                </button>
              </DocumentActions>
            </li>)}
          </ul>
          {!recent.length && <p className="home-empty">{loading ? "Checking files…" : "No files yet. Link a folder in Settings."}</p>}
          {recent.length > 8 && <button className="home-more" onClick={showFiles}>All {entries.length} files</button>}
        </section>
      </div>
      <aside className="project-dashboard-side">
        <section className="dashboard-card" aria-label="Where the work is">
          <h3>Where the work is</h3>
          <ul className="dashboard-work">
            {work.map((item) => <li key={resourceKey(item.folder, item.path)}>
              <button disabled={busy} title={`${item.folder}/${item.path}`} onClick={() => openFile(item.folder, item.path, item.page)}>
                <span className="dashboard-work-name">{display(item.path)}</span>
                <span className="dashboard-work-bar" aria-hidden="true"><span style={{ width: `${(item.count / mostTasks) * 100}%` }} /></span>
                <span className="dashboard-work-count">{item.count} open</span>
              </button>
            </li>)}
          </ul>
          {!work.length && <p className="home-empty">{loading ? "Checking tasks…" : "No open tasks."}</p>}
        </section>
        {links.length > 0 && <section className="dashboard-card" aria-label="Links">
          <h3><Link2 size={13} aria-hidden="true" /> Links <span>{links.length}</span></h3>
          <ul className="dashboard-links">{links.slice(0, 6).map((link) => <li key={resourceKey(link.folder, `${link.path}:${link.url}`)}>
            <a href={link.url} target="_blank" rel="noopener noreferrer" onClick={(event) => { event.preventDefault(); openLink(link.url); }}>
              <strong>{link.label}</strong><small>{link.url}</small>
            </a></li>)}</ul>
        </section>}
        {pinned.length > 0 && <section className="dashboard-card" aria-label="Pinned">
          <h3><Pin size={13} aria-hidden="true" /> Pinned</h3>
          <ul className="home-recent">{pinned.map((entry) => <li key={resourceKey(entry.folder, entry.path)}>
            <button disabled={busy} onClick={() => openFile(entry.folder, entry.path)}><span className="home-recent-name">{display(entry.path)}</span></button>
          </li>)}</ul>
        </section>}
        <section className="dashboard-card" aria-label="Linked folders">
          <h3><FolderOpen size={13} aria-hidden="true" /> Linked folders <span>{project.folders.length + (project.remarkableFolders?.length ?? 0)}</span></h3>
          <ul className="dashboard-folders">
            {project.folders.map((folder) => <li key={folder} title={folder}>
              <span>{folderLabel(folder)}</span>
              <span className={unavailable.includes(folder) ? "dashboard-folder-warning" : ""}>{unavailable.includes(folder) ? "Unavailable" : `${local.filter((entry) => entry.folder === folder).length} files`}</span>
            </li>)}
            {(project.remarkableFolders ?? []).map((link) => <li key={link.id}><span>reMarkable · {link.name}</span><span>{cloud.length} notes</span></li>)}
          </ul>
          {warnings.length > 0 && <details className="dashboard-warnings"><summary>{warnings.length} files or folders could not be read</summary>
            {warnings.slice(0, 40).map((warning, index) => <p key={index}>{warning}</p>)}</details>}
        </section>
      </aside>
    </div>
  </div>;
}
