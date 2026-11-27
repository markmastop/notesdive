import { useEffect, useRef, type ReactNode } from "react";
import { Plus, Search, Settings, X } from "lucide-react";
import type { Page, ViewContext } from "./navigation";
import type { Project } from "./projects";
import { ProjectIcon } from "./ProjectIcon";
import { ProjectPicker } from "./ProjectPicker";

type Badge = { count: number | null; partial: boolean };
type Sub = { page: Page; label: string; name?: string; badge?: Badge };
export type TopBarCounts = Record<"projects" | "notes" | "todos" | "remarkable" | "projectNotes" | "projectTodos", Badge>;
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const badgeText = (badge: Badge) => badge.count === null ? "…" : `${compact.format(badge.count)}${badge.partial ? "+" : ""}`;
const badgeTitle = (badge: Badge | undefined, label: string) => !badge ? label : badge.count === null ? `${label}: counting…`
  : `${label}: ${badge.count}${badge.partial ? " or more; some sources are unavailable or not fully read." : ""}`;


export function TopBar({ logo, page, context, projects, allProjects, activeId, busy, scopeLabel, counts, navigate, selectProject, closeProject,
  openSearch, newNote, canNewNote, extras }: {
  logo: string;
  page: Page;
  context: ViewContext;
  projects: Project[];
  allProjects: Project[];
  activeId: string | null;
  busy: boolean;
  scopeLabel: string;
  counts: TopBarCounts;
  navigate: (page: Page, context: ViewContext) => void;
  selectProject: (id: string) => void;
  closeProject: (id: string) => void;
  openSearch: () => void;
  newNote: () => void;
  canNewNote: boolean;
  extras: ReactNode;
}) {
  const homeActive = context === "all";
  const tabsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    tabsRef.current?.querySelector<HTMLElement>('[aria-label="Selected project"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, projects.length, homeActive]);
  const homeSubs: Sub[] = [
    { page: "projects", label: "Projects", badge: counts.projects },
    { page: "notes", label: "All files", badge: counts.notes },
    { page: "todos", label: "All tasks", badge: counts.todos },
    { page: "remarkable", label: "reMarkable", badge: counts.remarkable },
  ];
  const projectSubs: Sub[] = [
    { page: "projects", label: "Overview", name: "Project overview" },
    { page: "notes", label: "Files", name: "Project files", badge: counts.projectNotes },
    { page: "todos", label: "Tasks", name: "Project tasks", badge: counts.projectTodos },
  ];
  const subs = (items: Sub[], ctx: ViewContext) => <span className="topbar-subs" role="group" aria-label="Views">
    {items.map((item) => <button key={item.page} aria-label={item.name ?? item.label} aria-description={item.badge ? badgeTitle(item.badge, item.name ?? item.label) : undefined}
      title={badgeTitle(item.badge, item.name ?? item.label)} aria-current={page === item.page ? "page" : undefined} disabled={busy}
      onClick={() => navigate(item.page, ctx)}>{item.label}{item.badge && <small className="topbar-badge" aria-hidden="true">{badgeText(item.badge)}</small>}</button>)}
  </span>;

  return <header className="app-topbar" data-tauri-drag-region>
    <span className="window-controls-space" data-tauri-drag-region aria-hidden="true" />
    <button className="topbar-logo" aria-label="NotesDive Home" title="Home" disabled={busy} onClick={() => navigate("home", "all")}>
      <img src={logo} alt="" width="22" height="22" />
    </button>
    <nav ref={tabsRef} className="topbar-tabs" aria-label="Main navigation">
      <div className={`topbar-tab${homeActive ? " active" : ""}`}>
        <button className="topbar-tab-name" aria-current={homeActive && page === "home" ? "page" : homeActive ? "true" : undefined} disabled={busy}
          onClick={() => navigate("home", "all")}>Home</button>
        {homeActive && subs(homeSubs, "all")}
      </div>
      {projects.map((project) => {
        const active = !homeActive && project.id === activeId;
        return <div key={project.id} className={`topbar-tab project-${project.color}${active ? " active" : ""}`} title={project.name}
          role="group" aria-label={project.id === activeId ? "Selected project" : `Project tab ${project.name}`}>
          <button className="topbar-tab-name" aria-current={active ? "true" : undefined} aria-label={`Open project ${project.name}`} disabled={busy}
            onClick={() => selectProject(project.id)}>
            <span className="topbar-tab-dot" aria-hidden="true"><ProjectIcon icon={project.icon} size={12} /></span>
            <span className="topbar-tab-label">{project.name}</span>
          </button>
          {active && subs(projectSubs, "project")}
          <button className="topbar-tab-close" aria-label={`Close project ${project.name}`} title="Close tab" disabled={busy}
            onClick={() => closeProject(project.id)}><X size={12} /></button>
        </div>;
      })}
    </nav>
    <ProjectPicker projects={allProjects} openIds={projects.map((project) => project.id)} busy={busy}
      select={selectProject} manage={() => navigate("projects", "all")} />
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
