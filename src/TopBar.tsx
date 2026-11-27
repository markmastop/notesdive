import type { ReactNode } from "react";
import { Plus, Search, Settings, X } from "lucide-react";
import type { Page, ViewContext } from "./navigation";
import type { Project } from "./projects";
import { ProjectIcon } from "./ProjectIcon";

type Sub = { page: Page; label: string; count?: number | null };

const homeSubs: Sub[] = [
  { page: "home", label: "Home" },
  { page: "projects", label: "Projects" },
  { page: "notes", label: "All files" },
  { page: "todos", label: "All tasks" },
  { page: "remarkable", label: "reMarkable" },
];

export function TopBar({ logo, page, context, projects, activeId, busy, scopeLabel, taskCount, navigate, selectProject, closeProject,
  openSearch, newNote, canNewNote, extras }: {
  logo: string;
  page: Page;
  context: ViewContext;
  projects: Project[];
  activeId: string | null;
  busy: boolean;
  scopeLabel: string;
  taskCount: number | null;
  navigate: (page: Page, context: ViewContext) => void;
  selectProject: (id: string) => void;
  closeProject: (id: string) => void;
  openSearch: () => void;
  newNote: () => void;
  canNewNote: boolean;
  extras: ReactNode;
}) {
  const homeActive = context === "all";
  const projectSubs: Sub[] = [
    { page: "projects", label: "Overview" },
    { page: "notes", label: "Files" },
    { page: "todos", label: "Tasks", count: taskCount },
  ];
  const subs = (items: Sub[], ctx: ViewContext) => <span className="topbar-subs" role="group" aria-label="Views">
    {items.map((item) => <button key={item.page} aria-current={page === item.page ? "page" : undefined} disabled={busy}
      onClick={() => navigate(item.page, ctx)}>{item.label}{!!item.count && <small>{item.count}</small>}</button>)}
  </span>;

  return <header className="app-topbar" data-tauri-drag-region>
    <span className="window-controls-space" data-tauri-drag-region aria-hidden="true" />
    <button className="topbar-logo" aria-label="NotesDive Home" title="Home" disabled={busy} onClick={() => navigate("home", "all")}>
      <img src={logo} alt="" width="22" height="22" />
    </button>
    <nav className="topbar-tabs" aria-label="Projects">
      <div className={`topbar-tab${homeActive ? " active" : ""}`}>
        <button className="topbar-tab-name" aria-current={homeActive ? "true" : undefined} disabled={busy}
          onClick={() => navigate(homeActive ? page : "home", "all")}>Home</button>
        {homeActive && subs(homeSubs, "all")}
      </div>
      {projects.map((project) => {
        const active = !homeActive && project.id === activeId;
        return <div key={project.id} className={`topbar-tab project-${project.color}${active ? " active" : ""}`} title={project.name}>
          <button className="topbar-tab-name" aria-current={active ? "true" : undefined} aria-label={`Open project ${project.name}`} disabled={busy}
            onClick={() => selectProject(project.id)}>
            <span className="topbar-tab-dot" aria-hidden="true"><ProjectIcon icon={project.icon} size={12} /></span>
            <span className="topbar-tab-label">{project.name}</span>
          </button>
          {active && subs(projectSubs, "project")}
          <button className="topbar-tab-close" aria-label={`Close project tab ${project.name}`} title="Close tab" disabled={busy}
            onClick={() => closeProject(project.id)}><X size={12} /></button>
        </div>;
      })}
      <button className="topbar-add" aria-label="Open another project" title="Projects" disabled={busy} onClick={() => navigate("projects", "all")}><Plus size={15} /></button>
    </nav>
    <span className="topbar-drag" data-tauri-drag-region aria-hidden="true" />
    <button className="omnibox-trigger" onClick={openSearch} aria-label="Search, ask or do (⌘K)">
      <Search size={14} aria-hidden="true" />
      <span className="omnibox-placeholder">Search, ask or do…</span>
      <span className="omnibox-scope">{scopeLabel}</span>
      <kbd>⌘K</kbd>
    </button>
    <span className="topbar-drag" data-tauri-drag-region aria-hidden="true" />
    <div className="topbar-end">
      {extras}
      <button className="topbar-new" disabled={!canNewNote || busy} onClick={newNote} title="New note · ⌘N"><Plus size={14} /> Note</button>
      <button className="icon-button" aria-label="App settings" title="Settings" aria-current={page === "settings" ? "page" : undefined}
        disabled={busy} onClick={() => navigate("settings", "all")}><Settings size={16} /></button>
    </div>
  </header>;
}
