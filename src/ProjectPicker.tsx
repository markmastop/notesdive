import { useEffect, useMemo, useRef, useState } from "react";
import { Check, FolderKanban, Plus } from "lucide-react";
import type { Project } from "./projects";
import { ProjectIcon } from "./ProjectIcon";

/** Quick switcher behind the top bar's + button and ⌘P. */
export function ProjectPicker({ projects, openIds, busy, select, manage }: {
  projects: Project[];
  openIds: string[];
  busy: boolean;
  select: (id: string) => void;
  manage: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  useEffect(() => {
    if (!open) return;
    setQuery(""); setActive(0);
    requestAnimationFrame(() => input.current?.focus());
    const dismiss = (event: Event) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault(); setOpen(false); trigger.current?.focus();
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("pointerdown", dismiss); window.removeEventListener("keydown", escape); };
  }, [open]);

  const matches = useMemo(() => {
    const term = query.trim().toLowerCase();
    return projects
      .filter((project) => !project.archived && `${project.name} ${project.description}`.toLowerCase().includes(term))
      .sort((a, b) => Number(openIds.includes(a.id)) - Number(openIds.includes(b.id)) || a.name.localeCompare(b.name));
  }, [projects, openIds, query]);
  const close = (focusTrigger = true) => { setOpen(false); if (focusTrigger) trigger.current?.focus(); };
  const choose = (project: Project | undefined) => { if (!project) return; close(false); select(project.id); };

  return <div ref={root} className="project-picker">
    <button ref={trigger} className="topbar-add" aria-label="Open another project (⌘P)" title="Open a project · ⌘P" aria-haspopup="dialog"
      aria-expanded={open} disabled={busy} onClick={() => setOpen((value) => !value)}><Plus size={15} /></button>
    {open && <section className="project-picker-panel" role="dialog" aria-label="Open a project">
      <input ref={input} role="combobox" aria-expanded="true" aria-controls="project-picker-list" aria-autocomplete="list"
        aria-activedescendant={matches[active] ? `project-picker-${matches[active].id}` : undefined}
        aria-label="Find a project" placeholder="Find a project…" value={query}
        onChange={(event) => { setQuery(event.target.value); setActive(0); }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") { event.preventDefault(); setActive((value) => Math.min(matches.length - 1, value + 1)); }
          else if (event.key === "ArrowUp") { event.preventDefault(); setActive((value) => Math.max(0, value - 1)); }
          else if (event.key === "Enter") { event.preventDefault(); choose(matches[active]); }
        }} />
      <ul id="project-picker-list" role="listbox" aria-label="Projects">
        {matches.map((project, index) => <li key={project.id} id={`project-picker-${project.id}`} role="option" aria-selected={index === active}
          className={`project-${project.color}`} onMouseEnter={() => setActive(index)} onMouseDown={(event) => event.preventDefault()}
          onClick={() => choose(project)}>
          <span className="topbar-tab-dot" aria-hidden="true"><ProjectIcon icon={project.icon} size={12} /></span>
          <span className="project-picker-name">{project.name}</span>
          {openIds.includes(project.id) && <span className="project-picker-open" title="Already open"><Check size={13} aria-hidden="true" /> open</span>}
        </li>)}
        {!matches.length && <li className="project-picker-empty" aria-disabled="true">No projects match “{query}”.</li>}
      </ul>
      <button className="project-picker-manage" onClick={() => { close(false); manage(); }}><FolderKanban size={14} /> Manage projects</button>
    </section>}
  </div>;
}
