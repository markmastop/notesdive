import { useEffect, useRef, useState, type ReactNode } from "react";
import { Activity, ChevronsUpDown, FileText, FolderKanban, Home, LibraryBig, ListTodo, Mic, PanelLeftClose, PanelLeftOpen, Settings, Tablet, X } from "lucide-react";
import brandMark from "../src-tauri/app-icon.svg?url";
import { NavigationMemory } from "./NavigationMemory";
import { ProjectIcon } from "./ProjectIcon";
import type { Page, ViewContext } from "./navigation";
import type { Project } from "./projects";
import "./workspace-sidebar.css";

export type NavigationCount = { count: number | null; partial: boolean };

type Props = {
  page: Page;
  activeProject?: Project;
  openProjects: Project[];
  counts: Record<"notes" | "todos", NavigationCount>;
  projectCount: number;
  remarkableCount: NavigationCount;
  disabled: boolean;
  onNavigate: (page: Page, context?: ViewContext) => void;
  onSelectProject: (id: string) => Promise<boolean>;
  onCloseProject: (id: string) => Promise<boolean>;
  onTranscribe: () => void;
};

const storageKey = "notesdive:workspace-sidebar-collapsed";
const countFormat = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

function countDescription(label: string, { count, partial }: NavigationCount) {
  if (count === null) return `${label}: counting…`;
  if (!partial) return `${label}: ${count}`;
  return `${label}: ${count} or more. Some sources are unavailable${label.endsWith("tasks") ? " or reMarkable tasks have not been fully read" : ""}.`;
}

export function WorkspaceSidebar({ page, activeProject, openProjects, counts, projectCount, remarkableCount, disabled, onNavigate, onSelectProject, onCloseProject, onTranscribe }: Props) {
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(storageKey) === "true"; }
    catch { return false; }
  });
  const [panel, setPanel] = useState<"projects" | "status" | null>(null);
  const shell = useRef<HTMLElement>(null);
  const switcher = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLButtonElement>(null);
  const projectGroup = useRef<HTMLDivElement>(null);
  const libraryChoice = useRef<HTMLButtonElement>(null);
  const scope = activeProject ? "project" : "all";
  const scopeName = activeProject?.name ?? "Entire library";

  function toggleSidebar() {
    const next = !collapsed;
    setCollapsed(next);
    try { localStorage.setItem(storageKey, String(next)); }
    catch { /* Navigation still works if preferences cannot be saved. */ }
  }

  function dismiss(restoreFocus = false) {
    setPanel(null);
    if (restoreFocus) (panel === "projects" ? switcher : status).current?.focus();
  }

  useEffect(() => {
    if (!panel) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!shell.current?.contains(event.target as Node)) setPanel(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setPanel(null);
      (panel === "projects" ? switcher : status).current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [panel]);

  useEffect(() => {
    if (panel !== "projects" || disabled) return;
    const selected = projectGroup.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    (selected ?? libraryChoice.current)?.focus();
  }, [panel, disabled, activeProject?.id]);

  function link(target: Page, label: string, icon: ReactNode, context: ViewContext = "all", options: { name?: string; count?: NavigationCount; badge?: boolean } = {}) {
    const name = options.name ?? label;
    const tooltip = options.count ? countDescription(name, options.count) : name;
    return <button type="button" className="workspace-sidebar-link" aria-label={name} title={tooltip}
      aria-description={options.count ? tooltip : undefined} disabled={disabled}
      aria-current={page === target && scope === context ? "page" : undefined}
      onClick={() => { dismiss(); onNavigate(target, context); }}>
      {icon}<span className="workspace-sidebar-label">{label}</span>
      {options.badge && options.count && <span className={`workspace-sidebar-count${options.count.count || options.count.partial ? " has-tasks" : ""}`} aria-hidden="true">
        {options.count.count === null ? "…" : `${countFormat.format(options.count.count)}${options.count.partial ? "+" : ""}`}
      </span>}
    </button>;
  }

  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";
  return <nav ref={shell} className={`workspace-sidebar${collapsed ? " is-collapsed" : ""}`} aria-label="Main navigation">
    <div className="workspace-sidebar-inner">
      <div className="workspace-sidebar-brand">
        <img className="workspace-sidebar-label" src={brandMark} alt="" width="30" height="30" />
        <strong className="workspace-sidebar-label">NotesDive</strong>
        <button type="button" className="icon-button" aria-label={toggleLabel} title={toggleLabel}
          aria-pressed={collapsed} onClick={toggleSidebar}>{collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}</button>
      </div>
      <div className="workspace-sidebar-heading workspace-sidebar-label">Workspace</div>
      <button type="button" ref={switcher} className={`workspace-sidebar-switch${activeProject ? ` project-${activeProject.color}` : ""}`}
        aria-label={`Switch workspace · ${scopeName}`} title={`Switch workspace · ${scopeName}`} disabled={disabled} aria-expanded={panel === "projects"}
        aria-controls="workspace-project-picker" onClick={() => setPanel(panel === "projects" ? null : "projects")}>
        <span className="workspace-sidebar-symbol">{activeProject ? <ProjectIcon icon={activeProject.icon} size={15} /> : <LibraryBig size={15} />}</span>
        <span className="workspace-sidebar-label workspace-sidebar-name">{scopeName}</span>
        <ChevronsUpDown className="workspace-sidebar-label" size={14} aria-hidden="true" />
      </button>
      <div className="workspace-sidebar-links">
        {activeProject && link("projects", "Overview", <FolderKanban size={17} />, scope, { name: "Project overview" })}
        {link("notes", "Files", <FileText size={17} />, scope, { name: activeProject ? "Project files" : "All files", count: counts.notes })}
        {link("todos", "Tasks", <ListTodo size={17} />, scope, { name: activeProject ? "Project tasks" : "All tasks", count: counts.todos, badge: true })}
      </div>
      <div className="workspace-sidebar-general">
        <div className="workspace-sidebar-heading workspace-sidebar-label">General</div>
        <div className="workspace-sidebar-links">
          {link("home", "Home", <Home size={17} />)}
          {link("projects", "All projects", <FolderKanban size={17} />, "all", { name: "Projects", count: { count: projectCount, partial: false } })}
          {link("remarkable", "reMarkable", <Tablet size={17} />, "all", { count: remarkableCount })}
          <button type="button" className="workspace-sidebar-link" aria-label="Local transcription" title="Local transcription"
            onClick={() => { dismiss(); onTranscribe(); }}><Mic size={17} /><span className="workspace-sidebar-label">Transcribe</span></button>
        </div>
      </div>
      <div className="workspace-sidebar-bottom">
        <button type="button" className="workspace-sidebar-link" ref={status} aria-label="System status" title="System status"
          aria-expanded={panel === "status"} aria-controls="workspace-system-status"
          onClick={() => setPanel(panel === "status" ? null : "status")}>
          <Activity size={17} /><span className="workspace-sidebar-label">System status</span>
        </button>
        {link("settings", "Settings", <Settings size={17} />, "all", { name: "App settings" })}
      </div>
    </div>

    <div id="workspace-project-picker" className="workspace-sidebar-popover workspace-sidebar-picker" hidden={panel !== "projects"} aria-label="Switch workspace">
      <button ref={libraryChoice} type="button" className="workspace-sidebar-link" aria-pressed={!activeProject} disabled={disabled}
        onClick={() => { dismiss(true); if (activeProject) onNavigate(page === "notes" || page === "todos" ? page : "home"); }}>
        <LibraryBig size={17} /> Entire library
      </button>
      {openProjects.length > 0 && <div role="group" aria-label="Open projects" ref={projectGroup}>
        <div className="workspace-sidebar-heading">Open projects</div>
        {openProjects.map((project) => <div className={`workspace-sidebar-project project-${project.color}`} key={project.id}>
          <button type="button" className="workspace-sidebar-link" aria-label={`Open project ${project.name}`} aria-pressed={project.id === activeProject?.id}
            disabled={disabled} onClick={() => {
              dismiss(true);
              if (project.id !== activeProject?.id) void onSelectProject(project.id);
            }}>
            <span className="workspace-sidebar-symbol"><ProjectIcon icon={project.icon} size={15} /></span>{project.name}
          </button>
          <button type="button" className="icon-button" aria-label={`Close project ${project.name}`} title={`Close project ${project.name}`} disabled={disabled}
            onClick={async () => {
              if (!await onCloseProject(project.id)) return;
              const next = projectGroup.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
              (next ?? libraryChoice.current)?.focus();
            }}><X size={15} /></button>
        </div>)}
      </div>}
      <button type="button" className="workspace-sidebar-link workspace-sidebar-all-projects" disabled={disabled}
        onClick={() => { dismiss(true); onNavigate("projects"); }}><FolderKanban size={17} /> All projects</button>
    </div>

    <div id="workspace-system-status" className="workspace-sidebar-popover workspace-sidebar-status" hidden={panel !== "status"}>
      <strong>System status</strong>
      <NavigationMemory />
    </div>
  </nav>;
}
