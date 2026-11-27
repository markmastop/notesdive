import { invoke } from "@tauri-apps/api/core";
import { TopBar } from "./TopBar";
import { Omnibox } from "./Omnibox";
import { AiDock, type DockTab } from "./AiDock";
import { DiskSpace, refreshDiskSpace } from "./DiskSpace";
import { FreeMemory } from "./FreeMemory";
import { NoteFind } from "./NoteFind";
import { DocumentActionContext, DocumentActions, type DocumentAction } from "./DocumentActions";
import { useProjectTabs } from "./useProjectTabs";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  lazy,
  Suspense,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Mic,
  Search,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Check,
  ChevronRight,
  ChevronDown,
  FileType,
  Presentation,
  Circle,
  FilePlus2,
  Download,
  FileText,
  Folder as FolderIcon,
  FolderOpen,
  LoaderCircle,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  X,
} from "lucide-react";
import { api, desktop, knownFolderApi, type Asset, type Folder } from "./api";
import { fileKind } from "./fileTypes";
import { AssetViewer } from "./AssetViewer";
import { DocumentSession } from "./session";
import { watchFinderFiles } from "./finderFiles";
import { Editor } from "./Editor";
import type { TranscriptDestination } from "./transcription";
import { TranscriptionPanel, type TranscriptionStatus } from "./TranscriptionPanel";
import { ResearchPanel } from "./ResearchPanel";
import { WebSearchPanel } from "./WebSearchPanel";
import { RichEditor } from "./RichEditor";
import { DocumentPreview } from "./DocumentPreview";
import { exportPdf, suggestedMarkdownPdfOrientation, type PdfOrientation } from "./pdfExport";
import { renderMarkdown } from "./markdown";
import { isMarp } from "./isMarp";
import { openWebLink } from "./webLinks";
import { showLocalImages } from "./localImages";
import brandMark from "../src-tauri/app-icon.svg?url";
import { UpdateNotice } from "./UpdateNotice";

import { setTodoMetadata, toggleTodo, type Todo, type TodoMetadataChange } from "./todos";
import { TodosView } from "./WorkspaceViews";
import { HomeView } from "./HomeView";
import { rememberDocument, rememberProject, type HomeData } from "./home";

import { LibrarySettings } from "./LibrarySettings";
import { libraryApi, emptyLibraries, type Libraries } from "./libraries";
import { ProjectsView } from "./ProjectsView";
import { projectApi, type Project, type Projects, type ProjectTodo, type ProjectEntry } from "./projects";
import { allFolders, allWorkProject, contextFor, pageTitle, type Page, type ViewContext } from "./navigation";
import { scopeResources, selectedProject } from "./projectScope";
import { useProjectScope } from "./useProjectScope";
import { remarkableRoot } from "./remarkableScope";
import { useRemarkableScope } from "./useRemarkableScope";
import { RemarkableDocument } from "./RemarkableDocument";
import { syncFolder as runFolderSync } from "./remarkableFolderSync";
import { FolderSyncControl } from "./FolderSyncControl";
import { folderSyncTargets } from "./folderSync";

import { RemarkableView } from "./RemarkableView";

import { DocumentsView, FolderBrowser } from "./DocumentsView";

const MarpViewer = lazy(() => import("./MarpViewer").then((module) => ({ default: module.MarpViewer })));
const session = new DocumentSession(api);
let restore: Promise<boolean> | undefined;
const basename = (path: string) =>
  path
    .split("/")
    .pop()!
    .replace(/\.(md|markdown)$/i, "");

type ProjectLocation = {
  tab: "projects" | "notes" | "todos";
  folder: string | null;
  recent: boolean;
  query: string;
  focus: boolean;
  document: { folder: string; path: string; fragment?: string } | null;
  remarkable: (ProjectEntry & { page?: number }) | null;
};
const locationKey = (library: string | null | undefined, id: string) =>
  `notesdive:project-location:${JSON.stringify([library ?? null, id])}:workspace`;
const readLocation = (key: string): ProjectLocation | null => {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    return value && ["projects", "notes", "todos"].includes(value.tab) ? value : null;
  } catch { return null; }
};

export default function App() {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [tab, setTab] = useState<Page>("home");
  const [exporting, setExporting] = useState(false);
  const [pdfHeader, setPdfHeader] = useState<HTMLDivElement | null>(null);
  const documentExport = useRef<AbortController | null>(null);
  const [viewDocument, setViewDocument] = useState(false);
  const [noteDestination, setNoteDestination] = useState("");
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [treeSyncRequest, setTreeSyncRequest] = useState<{ path: string; id: number; trigger: HTMLElement } | null>(null);
  const [recentNotes, setRecentNotes] = useState(false);
  const [assetSelection, setAssetSelection] = useState<{ folder: string; path: string; fragment?: string } | null>(null);
  const [remarkableSelection, setRemarkableSelection] = useState<(ProjectEntry & { page?: number }) | null>(null);
  const [asset, setAsset] = useState<Asset | null>(null);
  const [assetLoading, setAssetLoading] = useState(false);
  const [assetError, setAssetError] = useState("");
  const [previewLinkError, setPreviewLinkError] = useState("");
  const previewRef = useRef<HTMLElement>(null);
  const [workspaces, setWorkspaces] = useState<Folder[]>([]);
  const [projects, setProjects] = useState<Projects>({ active: null, projects: [] });
  const [projectsReady, setProjectsReady] = useState(false);
  const [startupReady, setStartupReady] = useState(false);
  const [finderReveal, setFinderReveal] = useState<{ folder: string; path: string } | null>(null);
  const [requestedContext, setContext] = useState<ViewContext>("all");
  const selected = selectedProject(projects);
  const projectTabs = useProjectTabs(projects, projectsReady);
  const context = contextFor(tab, requestedContext, selected);
  const activeProject = context === "project" ? selected : undefined;
  const roots = allFolders(projects, workspaces, state.folder);
  const allProject = allWorkProject(roots);
  const resourceProject = activeProject ?? allProject;
  const scopeKey = JSON.stringify([projects.library, context, resourceProject.id, resourceProject.folders, resourceProject.remarkableFolders]);
  const title = pageTitle(tab, context);
  const [libraries, setLibraries] = useState<Libraries>(emptyLibraries);
  const [libraryEditing, setLibraryEditing] = useState(false);
  const reloadProjects = async () => {
    const locations = await libraryApi.list();
    setLibraries(locations);
    setProjectsReady(false);
    try {
      const context = await projectApi.load();
      setProjects(context);
      setProjectsReady(true);
      return context;
    } catch (error) {
      setProjects({ active: null, projects: [], library: locations.active });
      throw error;
    }
  };
  const libraryAction = async (action: () => Promise<boolean | void>) => {
    let changed = false;
    const ok = await session.close(async () => {
      if (await action() === false) return;
      await reloadProjects();
      setWorkspaces(await api.workspaces());
      session.clearError();
      changed = true;
    });
    return ok && changed;
  };
  const [pendingProjectFile, setPendingProjectFile] = useState<{ folder: string; path: string; inline?: boolean } | null>(null);
  const [locationRequest, setLocationRequest] = useState<{ id: string; location: ProjectLocation | null } | null>(null);
  const resumeProject = (id: string) => {
    const key = locationKey(projects.library, id);
    const previous = readLocation(key);
    const keepView = tab === "notes" || tab === "todos";
    const location = !keepView || previous?.tab === tab ? previous : readLocation(`${key}:${tab}`);
    setLocationRequest({ id, location });
    setContext("project");
    setTab(keepView ? tab : location?.tab ?? "projects");
  };
  const selectProject = async (id: string) => {
    if (projects.active !== id) return saveProjects({ ...projects, active: id }, true);
    return session.close(async () => { rememberProject(id); resumeProject(id); });
  };
  const saveProjects = async (next: Projects, activate = false) => {
    const ok = await session.close(async () => {
      const saved = await projectApi.save({ ...next, library: projects.library ?? null, revision: projects.revision ?? "" });
      setProjects(saved);
      if (!selectedProject(saved)) setContext("all");
      else if (activate) resumeProject(saved.active!);
      session.clearError();
    });
    if (ok && next.active !== projects.active && next.active) rememberProject(next.active);
    return ok;
  };
  const closeProjectTab = async (id: string) => {
    if (selected?.id === id) {
      const remaining = projectTabs.projects.filter((project) => project.id !== id);
      if (!await saveProjects({ ...projects, active: remaining.at(-1)?.id ?? null }, !!activeProject)) return;
    }
    projectTabs.close(id);
  };
  const chooseProjectFolder = async () => {
    let folder: Folder | null = null;
    await session.close(async () => {
      folder = await projectApi.choose();
      setWorkspaces(await api.workspaces());
    });
    return folder;
  };
  const openProjectFile = async (folder: string, path: string, page?: number, inline = false) => {
    if (folder.startsWith("remarkable:")) {
      const entry = remarkableScope.entries.find((entry) => entry.folder === folder && entry.path === path);
      if (!entry || !await session.closeDocument()) return;
      setRemarkableSelection({ ...entry, page }); setAssetSelection(null); setAsset(null);
      if (!inline) setTab("notes"); setViewDocument(true); setFocusDocument(false);
      return;
    }
    if (session.getSnapshot().folder?.path !== folder && !(await session.switchWorkspace(folder))) return;
    setRemarkableSelection(null);
    setWorkspaces(await api.workspaces());
    setPendingProjectFile({ folder, path, inline });
  };
  const createProjectNote = async (folder: string, prefix = "") => {
    if (session.getSnapshot().folder?.path !== folder && !(await session.switchWorkspace(folder))) return;
    setWorkspaces(await api.workspaces());
    setFilename(prefix); setModal("new");
  };
  const addProjectItem = async (folder: string, kind: "task" | "link", text: string, url: string) => {
    if (!text.trim()) throw new Error("Enter a title.");
    if (kind === "link" && !/^https?:\/\//i.test(url)) throw new Error("Use an http or https URL.");
    if (session.getSnapshot().folder?.path !== folder && !(await session.switchWorkspace(folder))) return false;
    let failure: unknown;
    const ok = await session.close(async () => {
      try {
        const label = text.replace(/[\r\n]+/g, " ").replace(/([\\\[\]])/g, "\\$1");
        const line = kind === "task"
          ? `- [ ] ${text.replace(/[\r\n]+/g, " ")}\n`
          : `- [${label}](<${new URL(url).href.replace(/>/g, "%3E")}>)\n`;
        const listing = await api.list(folder, "");
        const pattern = kind === "task" ? /^todo\.(md|markdown)$/i : /^links\.(md|markdown)$/i;
        const existing = listing.entries.find((entry) => pattern.test(entry.path));
        if (existing) {
          const note = await api.read(folder, existing.path);
          await api.save(folder, { ...note, content: note.content + (note.content.endsWith("\n") ? "" : "\n") + line });
        } else {
          await api.create(folder, kind === "task" ? "TODO.md" : "LINKS.md", `# ${kind === "task" ? "Todo" : "Links"}\n\n${line}`);
        }
      } catch (error) { failure = error; }
    });
    await session.syncExternal();
    refreshFiles();
    if (failure) throw failure;
    return ok;
  };
  const toggleProjectTask = async (task: ProjectTodo) => {
    if (task.readOnly || task.folder.startsWith("remarkable:")) return false;
    if (session.getSnapshot().folder?.path !== task.folder && !(await session.switchWorkspace(task.folder))) return false;
    let failure: unknown;
    const ok = await session.close(async () => {
      try { await toggleTodo(api, task.folder, task); }
      catch (error) { failure = error; }
    });
    await session.syncExternal();
    projectScope.refresh();
    navigationAll.refresh();
    navigationProject.refresh();
    if (failure) throw failure;
    return ok;
  };
  const scheduleProjectTask = async (task: ProjectTodo, change: TodoMetadataChange) => {
    if (task.readOnly || task.folder.startsWith("remarkable:")) return false;
    if (session.getSnapshot().folder?.path !== task.folder && !(await session.switchWorkspace(task.folder))) return false;
    let failure: unknown;
    const ok = await session.close(async () => {
      try { await setTodoMetadata(api, task.folder, task, change); }
      catch (error) { failure = error; }
    });
    await session.syncExternal();
    projectScope.refresh();
    navigationAll.refresh();
    navigationProject.refresh();
    if (failure) throw failure;
    return ok;
  };
  /** Opens a document inside its project, so the project's tab, scope and Files view come along. */
  const openInProject = (id: string, folder: string, path: string) => {
    const location: ProjectLocation = { tab: "notes", folder: null, recent: false, query: "", focus: false, document: { folder, path }, remarkable: null };
    try {
      const key = locationKey(projects.library, id);
      localStorage.setItem(key, JSON.stringify(location));
      localStorage.setItem(`${key}:notes`, JSON.stringify(location));
    } catch { /* Fall back to opening without the project. */ }
    rememberDocument(folder, path);
    void selectProject(id);
  };
  const [pendingProjectView, setPendingProjectView] = useState<{ id: string; page: Page } | null>(null);
  const browse = (
    folder: string | null = selectedFolder,
    recent = recentNotes,
  ) => {
    void session.close(async () => {
      setSelectedFolder(folder);
      setRecentNotes(recent);
      setViewDocument(false);
      setRemarkableSelection(null);
      setAssetSelection(null);
      setAsset(null);
      setFocusDocument(false);
    });
  };
  const [sidebar, setSidebar] = useState(true);
  const [transcriptionBusy, setTranscriptionBusy] = useState(false);
  const [transcriptDestination, setTranscriptDestination] = useState<TranscriptDestination | null>(null);
  const [projectTranscriptFolder, setProjectTranscriptFolder] = useState<TranscriptDestination | null>(null);
  const [transcriptSaveFolder, setTranscriptSaveFolder] = useState<TranscriptDestination | null>(null);
  const [dockOpen, setDockOpenState] = useState(() => { try { return localStorage.getItem("notesdive:ai-dock-open") === "true"; } catch { return false; } });
  const [dockTab, setDockTab] = useState<DockTab>(() => { try { return (["whisper", "web"] as const).find((tab) => tab === localStorage.getItem("notesdive:ai-dock-tab")) ?? "research"; } catch { return "research"; } });
  const setDockOpen = (value: boolean) => {
    setDockOpenState(value);
    try { localStorage.setItem("notesdive:ai-dock-open", String(value)); } catch { /* Layout preference only. */ }
  };
  useEffect(() => { try { localStorage.setItem("notesdive:ai-dock-tab", dockTab); } catch { /* Layout preference only. */ } }, [dockTab]);
  const [researchStarted, setResearchStarted] = useState(dockOpen && dockTab === "research");
  const [whisperStarted, setWhisperStarted] = useState(dockOpen && dockTab === "whisper");
  const [webStarted, setWebStarted] = useState(dockOpen && dockTab === "web");
  const [webRequest, setWebRequest] = useState<{ query: string; id: number } | null>(null);
  const researchOpen = dockOpen && dockTab === "research";
  const transcriptionOpen = dockOpen && dockTab === "whisper";
  const showDock = (next: DockTab) => {
    if (next === "research") setResearchStarted(true); else if (next === "web") setWebStarted(true); else setWhisperStarted(true);
    setDockTab(next); setDockOpen(true);
  };
  const setTranscriptionOpen = (value: boolean) => { if (value) showDock("whisper"); else setDockOpen(false); };
  const setResearchOpen = (value: boolean) => { if (value) showDock("research"); else setDockOpen(false); };
  const closeResearch = () => setDockOpen(false);
  const [researchDraft, setResearchDraft] = useState<{ text: string; id: number } | null>(null);
  const [omniboxOpen, setOmniboxOpen] = useState(false);
  const [whisper, setWhisper] = useState<TranscriptionStatus>({ working: false, recording: false, phase: "idle", percent: null, savedPath: null });
  const [toast, setToast] = useState("");
  const [windowFullscreen, setWindowFullscreen] = useState(false);
  useEffect(() => {
    if (!desktop) return;
    let stop: (() => void) | undefined, alive = true;
    const appWindow = getCurrentWindow();
    const update = () => void appWindow.isFullscreen().then((value) => { if (alive) setWindowFullscreen(value); }).catch(() => {});
    update();
    void appWindow.onResized(update).then((unlisten) => { if (alive) stop = unlisten; else unlisten(); }).catch(() => {});
    return () => { alive = false; stop?.(); };
  }, []);
  const lastSaved = useRef<string | null>(null);
  useEffect(() => {
    if (!whisper.savedPath || whisper.savedPath === lastSaved.current) return;
    lastSaved.current = whisper.savedPath;
    setToast(`Transcript saved: ${whisper.savedPath.split(/[\\/]/).pop()}`);
    refreshDiskSpace();
  }, [whisper.savedPath]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 6000);
    return () => window.clearTimeout(timer);
  }, [toast]);
  const [focusDocument, setFocusDocument] = useState(false);
  const [taskBusy, setTaskBusy] = useState(false);
  const navigationBusy = state.busy || taskBusy || libraryEditing;
  const [taskError, setTaskError] = useState("");
  const navigate = (next: Page, nextContext: ViewContext = "all") => {
    if (libraryEditing) return;
    void session.close(async () => {
      setLocationRequest(null);
      setContext(contextFor(next, nextContext, selected));
      setTab(next);
      if (next === "projects") setViewDocument(false);
      if (next === "notes") {
        setFocusDocument(false);
        setViewDocument(false);
        setSelectedFolder(null);
        setRecentNotes(false);
      }
      setQuery("");
    });
  };
  const [query, setQuery] = useState("");
  const projectScope = useProjectScope(resourceProject, projects.library ?? null, query, state.note?.revision, !activeProject);
  const navigationAll = useProjectScope(activeProject ? allProject : undefined, projects.library ?? null, "", state.note?.revision, true);
  const navigationProject = useProjectScope(!activeProject ? selected : undefined, projects.library ?? null, "", state.note?.revision);
  const allLocal = activeProject ? navigationAll : projectScope;
  const selectedLocal = activeProject ? projectScope : navigationProject;
  const projectCloud = useRemarkableScope(selected, (!!activeProject && tab === "todos") || tab === "projects");
  const allCloud = useRemarkableScope(undefined, tab === "todos" && !activeProject, true);
  const allCloudIds = new Set(allCloud.entries.map((entry) => entry.remarkableId));
  const cloudReadIds = new Set([...allCloud.readIds, ...projectCloud.readIds]);
  const cloudTasks = [...new Map([...projectCloud.tasks.filter((task) => allCloudIds.has(task.remarkableId) && !allCloud.readIds.includes(task.remarkableId!)), ...allCloud.tasks].map((task) => [`${task.remarkableId}:${task.page}:${task.offset}`, task])).values()];
  const selectedCloudIds = new Set(projectCloud.entries.map((entry) => entry.remarkableId));
  const selectedTasks = [...selectedLocal.tasks, ...cloudTasks.filter((task) => selectedCloudIds.has(task.remarkableId))].filter((task) => !task.checked).length;
  const globalTasks = [...allLocal.tasks, ...cloudTasks].filter((task) => !task.checked).length;
  const globalBadges = {
    projects: { count: projects.projects.filter((project) => !project.archived).length, partial: false },
    notes: { count: allLocal.loading || allCloud.loading ? null : allLocal.inventory.length + allCloud.entries.length, partial: !!allLocal.error || !!allLocal.unavailable.length || !!allCloud.warnings.length },
    todos: { count: allLocal.loading || allCloud.loading ? null : globalTasks, partial: !!allLocal.error || !!allLocal.warnings.length || allCloud.entries.some((entry) => !cloudReadIds.has(entry.remarkableId!)) || !!allCloud.warnings.length },
    remarkable: { count: allCloud.loading ? null : allCloud.entries.length, partial: !!allCloud.warnings.length },
  };
  const projectBadges = {
    notes: { count: selectedLocal.loading || projectCloud.loading ? null : selectedLocal.inventory.length + projectCloud.entries.length, partial: !!selectedLocal.error || !!selectedLocal.unavailable.length || !!projectCloud.warnings.length },
    todos: { count: selectedLocal.loading || projectCloud.loading ? null : selectedTasks, partial: !!selectedLocal.error || !!selectedLocal.warnings.length || projectCloud.entries.some((entry) => !cloudReadIds.has(entry.remarkableId!)) || !!projectCloud.warnings.length },
  };
  const remarkableScope = activeProject || tab === "projects" ? projectCloud : allCloud;
  const rootLabels = new Map(!activeProject && projects.library ? projects.projects.filter((project) => !project.archived).flatMap((project) => project.folders.filter((folder) => folder.startsWith(`${projects.library}/projects/`) && !folder.slice(`${projects.library}/projects/`.length).includes("/")).map((folder) => [folder, project.name] as const)) : []);
  const homeOwners = (resource: { folder: string; remarkableId?: string }) => projects.projects.filter((project) => !project.archived &&
    (project.folders.includes(resource.folder) || (resource.remarkableId && project.remarkableFolders?.some((link) => allCloud.entries.find((entry) => entry.remarkableId === resource.remarkableId)?.remarkableFolderIds?.includes(link.id)))))
    .map((project) => project.id);
  const scoped = useMemo(() => scopeResources(resourceProject, [...projectScope.inventory, ...remarkableScope.entries], [...projectScope.tasks, ...remarkableScope.tasks], remarkableScope.folders, rootLabels, projectScope.directories),
    [scopeKey, projects.projects, projectScope.inventory, projectScope.directories, projectScope.tasks, remarkableScope.entries, remarkableScope.tasks, remarkableScope.folders]);
  const scopedResults = useMemo(() => scopeResources(resourceProject, [...projectScope.entries, ...remarkableScope.entries.filter((entry) => `${entry.name} ${entry.path} ${entry.folder}`.toLowerCase().includes(query.toLowerCase().trim()))], [], remarkableScope.folders, rootLabels),
    [scopeKey, projects.projects, projectScope.entries, remarkableScope.entries, remarkableScope.folders, query]);
  const fileEntries = scopedResults.entries;
  const inventory = scoped.entries;
  const homeData: HomeData = {
    entries: [...projectScope.inventory, ...allCloud.entries].map((entry) => ({ ...entry, projectIds: homeOwners(entry) })),
    tasks: [...projectScope.tasks, ...allCloud.tasks].map((task) => ({ ...task, projectIds: homeOwners(task) })),
    warnings: [...projectScope.warnings, ...allCloud.warnings],
  };
  const searchHome = async (search: string) => {
    const listings = await Promise.all(roots.map(async (folder) => {
      try { return (await knownFolderApi.list(folder, search)).entries.map((entry) => ({ ...entry, folder, projectIds: projects.projects.filter((project) => !project.archived && project.folders.includes(folder)).map((project) => project.id) })); }
      catch { return []; }
    }));
    return [...new Map(listings.flat().map((entry) => [`${entry.folder.replace(/\\/g, "/").replace(/\/$/, "")}/${entry.path}`, entry])).values()];
  };
  const folderPaths = useMemo(
    () =>
      [
        ...new Set(
          [...(scoped?.folders ?? []), ...inventory.flatMap((entry) => {
            const parts = entry.path.split("/");
            parts.pop();
            return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
          })],
        ),
      ].sort((a, b) => a.localeCompare(b)),
    [inventory, scoped?.folders],
  );
  const selectFolder = (path: string | null, recent = recentNotes) => {
    setSelectedFolder(path);
    setRecentNotes(recent);
    setQuery("");
    setFocusDocument(false);
  };
  const [refresh, setRefresh] = useState(0);
  // Files open as a read-only preview unless you choose the editor (double-click, Edit, or the Open setting).
  const [openMode, setOpenModeState] = useState<"preview" | "edit">(() => { try { return localStorage.getItem("notesdive:open-mode") === "edit" ? "edit" : "preview"; } catch { return "preview"; } });
  const setOpenMode = (mode: "preview" | "edit") => { setOpenModeState(mode); try { localStorage.setItem("notesdive:open-mode", mode); } catch { /* Preference only. */ } };
  const [notePreview, setNotePreview] = useState(false);
  const editNext = useRef(false);
  const previewNext = useRef(false);
  useEffect(() => {
    // Documents opened another way (new note, Finder, restored project) start in the editor.
    setNotePreview(previewNext.current);
    previewNext.current = false;
  }, [state.folder?.path, state.note?.path]);
  const [preview, setPreview] = useState(
    () => localStorage.getItem("notesdive-preview") === "true",
  );
  const [editorMode, setEditorMode] = useState<"visual" | "source">(() =>
    localStorage.getItem("notesdive-editor-mode") === "source"
      ? "source"
      : "visual",
  );
  useEffect(() => {
    localStorage.setItem("notesdive-editor-mode", editorMode);
  }, [editorMode]);
  const [marpEditing, setMarpEditing] = useState(false);
  const [marpSlideEditing, setMarpSlideEditing] = useState(false);
  const [marpIndex, setMarpIndex] = useState(0);
  useEffect(() => { setMarpEditing(false); setMarpSlideEditing(false); setMarpIndex(0); }, [state.folder?.path, state.note?.path]);
  const marp = isMarp(state.text);
  const showPreview = preview && editorMode === "source";
  const [modal, setModal] = useState<"new" | "copy" | "reload" | null>(null);
  const [filename, setFilename] = useState("");
  const [modalError, setModalError] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const filenameRef = useRef<HTMLInputElement>(null);
  const dirty = state.text !== state.savedText;
  const html = useMemo(
    () => (showPreview ? renderMarkdown(state.text) : ""),
    [state.text, showPreview],
  );
  useEffect(() => {
    const element = previewRef.current;
    if (!element || !state.folder || !state.note || !showPreview || marp) return;
    return showLocalImages(element, state.folder.path, state.note.path);
  }, [html, state.folder?.path, state.note?.path, showPreview, marp]);
  const wordCount = state.text.trim()
    ? state.text.trim().split(/\s+/u).length
    : 0;

  useEffect(() => {
    restore ??= session.restore();
    void restore.then(async () => {
      if (desktop) {
        try {
          setWorkspaces(await api.workspaces());
          await reloadProjects();
        }
        catch (error) { session.report(error); }
      }
    }).finally(() => setStartupReady(true));
  }, []);
  useEffect(() => {
    if (!desktop || !startupReady) return;
    restore ??= session.restore();
    return watchFinderFiles(session, restore, () => {
      setRemarkableSelection(null);
      setAssetSelection(null);
      setAsset(null);
      setPendingProjectFile(null);
      setContext("all");
      setTab("notes");
      setSelectedFolder(null);
      setQuery("");
      const { folder, note } = session.getSnapshot();
      if (folder && note) {
        rememberDocument(folder.path, note.path);
        setFinderReveal({ folder: folder.path, path: note.path });
      }
      void api.workspaces().then(setWorkspaces).catch((error) => session.report(error));
    });
  }, [startupReady]);
  const chooseWorkspace = async (browse = false) => {
    if (await session.choose()) {
      if (browse) { setContext("all"); setTab("notes"); setViewDocument(false); setSelectedFolder(null); setQuery(""); }
      try { setWorkspaces(await api.workspaces()); }
      catch (error) { session.report(error); }
    }
  };
  const switchWorkspace = async (path: string) => {
    if (path === session.getSnapshot().folder?.path ? await session.close(async () => {}) : await session.switchWorkspace(path)) {
      setContext("all");
      setTab("notes");
      setViewDocument(false);
      setQuery("");
      setSelectedFolder([...scoped.rootFolders].find(([, root]) => root === path)?.[0] ?? null);
      try { setWorkspaces(await api.workspaces()); }
      catch (error) { session.report(error); }
    }
  };
  const forgetWorkspace = async (path: string) => {
    if (await session.forgetWorkspace(path)) {
      try { setWorkspaces(await api.workspaces()); }
      catch (error) { session.report(error); }
    }
  };
  useEffect(() => {
    localStorage.setItem("notesdive-preview", String(preview));
  }, [preview]);
  useEffect(() => {
    if (modal) {
      setModalError("");
      filenameRef.current?.focus();
    }
  }, [modal]);
  useEffect(() => {
    setQuery("");
    setTaskError("");
    setSelectedFolder(null);
    setRecentNotes(false);
    setNoteDestination("");
    setViewDocument(false);
    setRemarkableSelection(null);
    setAssetSelection(null);
    setAsset(null);
    setFocusDocument(false);
  }, [scopeKey]);
  // Project activation holds the document session lock. Start restoration once
  // it is released, and do not restart when restoration acquires that lock.
  const restoringLocation = useRef<typeof locationRequest>(null);
  const currentLocation = useRef({ request: locationRequest, scopeKey });
  currentLocation.current = { request: locationRequest, scopeKey };
  useEffect(() => {
    if (!locationRequest || activeProject?.id !== locationRequest.id || state.busy || restoringLocation.current === locationRequest) return;
    restoringLocation.current = locationRequest;
    const { location } = locationRequest;
    const alive = () => currentLocation.current.request === locationRequest && currentLocation.current.scopeKey === scopeKey;
    const restoreLocation = async () => {
      setViewDocument(false);
      setRemarkableSelection(null);
      setAssetSelection(null);
      setAsset(null);
      if (location) {
        setSelectedFolder(location.folder ?? null);
        setRecentNotes(!!location.recent);
        setQuery(location.query ?? "");
        setFocusDocument(!!location.focus);
        const remote = location.remarkable;
        const document = location.document;
        if (remote && activeProject.remarkableFolders?.some((folder) => remarkableRoot(folder) === remote.folder)) {
          setRemarkableSelection(remote);
          setViewDocument(true);
        } else if (document && activeProject.folders.includes(document.folder)) {
          if (session.getSnapshot().folder?.path !== document.folder && !await session.switchWorkspace(document.folder)) return;
          if (!alive()) return;
          if (fileKind(document.path) === "markdown") {
            if (!await session.open(document.path) || !alive()) return;
          } else {
            if (!await session.closeDocument() || !alive()) return;
            setAssetSelection(document);
          }
          setViewDocument(true);
        }
      }
    };
    void restoreLocation().catch((error) => session.report(error)).finally(() => {
      if (alive()) setLocationRequest(null);
    });
  }, [locationRequest, scopeKey, state.busy]);
  useEffect(() => {
    if (!pendingProjectView || activeProject?.id !== pendingProjectView.id || locationRequest || state.busy) return;
    const next = pendingProjectView.page;
    setPendingProjectView(null);
    if (tab !== next) navigate(next, "project");
  }, [pendingProjectView, activeProject?.id, locationRequest, state.busy, tab]);
  const locationScope = useRef(scopeKey);
  useEffect(() => {
    const sameScope = locationScope.current === scopeKey;
    locationScope.current = scopeKey;
    if (!sameScope || !activeProject || locationRequest || state.busy || !["projects", "notes", "todos"].includes(tab)) return;
    const location: ProjectLocation = {
      tab: tab as ProjectLocation["tab"], folder: selectedFolder, recent: recentNotes, query, focus: focusDocument,
      document: viewDocument && !remarkableSelection
        ? assetSelection ?? (state.note && state.folder ? { folder: state.folder.path, path: state.note.path } : null) : null,
      remarkable: viewDocument ? remarkableSelection : null,
    };
    try {
      const key = locationKey(projects.library, activeProject.id);
      const previous = readLocation(key);
      // Preserve the last view from versions that stored one location per project.
      if (previous && previous.tab !== location.tab && !localStorage.getItem(`${key}:${previous.tab}`)) {
        localStorage.setItem(`${key}:${previous.tab}`, JSON.stringify(previous));
      }
      const value = JSON.stringify(location);
      localStorage.setItem(key, value);
      localStorage.setItem(`${key}:${location.tab}`, value);
    }
    catch { /* A storage failure must not prevent switching projects. */ }
  }, [scopeKey, tab, selectedFolder, recentNotes, query, focusDocument, viewDocument, assetSelection, remarkableSelection, state.note, state.busy, locationRequest]);
  // A Finder open can change the active folder and project context. Reveal it
  // after the scope reset above, rather than letting that reset hide the note.
  useEffect(() => {
    if (!finderReveal || finderReveal.folder !== state.folder?.path || finderReveal.path !== state.note?.path) return;
    setViewDocument(true);
    setFocusDocument(true);
    setFinderReveal(null);
  }, [finderReveal, scopeKey, state.folder?.path, state.note?.path]);
  useEffect(() => {
    if (!assetSelection || assetSelection.folder !== state.folder?.path) return;
    let alive = true;
    setAssetLoading(true);
    setAssetError("");
    void api.readAsset(assetSelection.folder, assetSelection.path)
      .then((next) => { if (alive) setAsset(next); })
      .catch((error) => { if (alive) { setAsset(null); setAssetError(String(error)); } })
      .finally(() => { if (alive) setAssetLoading(false); });
    return () => { alive = false; };
  }, [assetSelection, state.folder?.path, refresh]);

  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const stops: (() => void)[] = [];
    const register = (p: Promise<() => void>) => {
      void p
        .then((stop) => {
          if (alive) stops.push(stop);
          else stop();
        })
        .catch((e) => session.report(e));
    };
    const refreshFiles = () => {
      setRefresh((v) => v + 1);
      void session.syncExternal();
    };
    register(
      listen<string>("notes-changed", (event) => {
        if (event.payload !== session.getSnapshot().folder?.path) return;
        clearTimeout(timer);
        timer = setTimeout(refreshFiles, 250);
      }),
    );
    register(
      listen<string>("watch-error", (event) =>
        session.report(
          `File watcher: ${event.payload}. Use Refresh to recheck your notes.`,
        ),
      ),
    );
    const close = () => session.close(() => getCurrentWindow().destroy());
    register(
      getCurrentWindow().onCloseRequested((event) => {
        event.preventDefault();
        void close();
      }),
    );
    register(
      listen("request-close", () => {
        void close();
      }),
    );
    window.addEventListener("focus", refreshFiles);
    return () => {
      alive = false;
      clearTimeout(timer);
      stops.forEach((stop) => stop());
      window.removeEventListener("focus", refreshFiles);
    };
  }, []);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setModal(null);
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || libraryEditing) return;
      if (event.key.toLowerCase() === "k" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        setOmniboxOpen((value) => !value);
        return;
      }
      if (event.key.toLowerCase() === "j" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        if (researchOpen) setDockOpen(false); else showDock("research");
        return;
      }
      if (event.key.toLowerCase() === "s") {
        event.preventDefault();
        void session.save();
      }
      if (event.key.toLowerCase() === "p" && event.shiftKey) {
        event.preventDefault();
        setEditorMode("source");
        setPreview((v) => (editorMode === "visual" ? true : !v));
      }
      if (event.key.toLowerCase() === "f" && event.shiftKey) {
        event.preventDefault();
        void session.close(async () => {
          setTab("notes");
          setSidebar(true);
          setFocusDocument(false);
          requestAnimationFrame(() => searchRef.current?.focus());
        });
      }
      if (
        event.key.toLowerCase() === "n" &&
        resourceProject.folders.length &&
        !session.getSnapshot().busy
      ) {
        event.preventDefault();
        newNote();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [editorMode, scopeKey, selectedFolder, noteDestination, libraryEditing, researchOpen]);

  const open = (path: string, fragment?: string, inline = tab === "projects") => {
    const preview = openMode === "preview" && !editNext.current;
    editNext.current = false;
    previewNext.current = preview && fileKind(path) === "markdown";
    setNotePreview(preview);
    setRemarkableSelection(null);
    if (fileKind(path) !== "markdown") {
      const folder = session.getSnapshot().folder?.path;
      if (!folder) return;
      void session.closeDocument().then((ok) => {
        if (ok) {
          setAsset(null);
          setAssetSelection({ folder, path, fragment });
          if (!inline) setTab("notes");
          setViewDocument(true);
          rememberDocument(folder, path);
        }
      });
      return;
    }
    void session.open(path).then((ok) => {
      if (ok) {
        setAssetSelection(null);
        setAsset(null);
        if (!inline) setTab("notes");
        setViewDocument(true);
        const folder = session.getSnapshot().folder?.path;
        if (folder) rememberDocument(folder, path);
      }
    });
  };
  useEffect(() => {
    if (!pendingProjectFile || pendingProjectFile.folder !== state.folder?.path) return;
    open(pendingProjectFile.path, undefined, pendingProjectFile.inline);
    setPendingProjectFile(null);
  }, [pendingProjectFile, state.folder?.path]);
  const localRoots = resourceProject.folders;
  const selectedLocalRoot = scoped.rootFolders.get((selectedFolder ?? "").split("/")[0]);
  const defaultDestination = selectedLocalRoot && localRoots.includes(selectedLocalRoot) ? selectedLocalRoot : localRoots.includes(noteDestination) ? noteDestination : activeProject?.defaultFolder ?? (state.folder && localRoots.includes(state.folder.path) ? state.folder.path : localRoots[0]);
  const newNote = () => {
    const [label, ...parts] = (selectedFolder ?? "").split("/");
    const selectedRoot = scoped.rootFolders.get(label);
    const folder = selectedRoot && !selectedRoot.startsWith("remarkable:") ? selectedRoot : defaultDestination;
    if (folder) void createProjectNote(folder, selectedRoot === folder && parts.length ? parts.join("/") + "/" : "").catch((error) => session.report(error));
  };
  const openTranscription = () => {
    if (!transcriptionBusy) {
      const [label, ...parts] = (selectedFolder ?? "").split("/");
      const selectedRoot = scoped.rootFolders.get(label);
      const folder = selectedRoot && !selectedRoot.startsWith("remarkable:") ? selectedRoot : defaultDestination;
      const target = tab === "projects" ? projectTranscriptFolder : folder && !folder.startsWith("remarkable:") ? { folder, directory: selectedRoot === folder ? parts.join("/") : "", label: selectedRoot === folder ? selectedFolder ?? folder : folder } : null;
      setTranscriptSaveFolder(target);
      setTranscriptDestination((previous) => previous?.folder === target?.folder && previous?.directory === target?.directory ? previous : null);
    }
    setTranscriptionOpen(true);
  };
  const copyNote = () => {
    setFilename(
      state.note
        ? state.note.path.replace(/\.(md|markdown)$/i, " (copy).md")
        : "Untitled.md",
    );
    setModal("copy");
  };
  const refreshFiles = () => {
    navigationAll.refresh();
    navigationProject.refresh();
    projectScope.refresh();
    projectCloud.refresh();
    allCloud.refresh();
    setRefresh((v) => v + 1);
    void session.syncExternal();
  };
  const [trashedDocument, setTrashedDocument] = useState<{ folder: string; token: string } | null>(null);
  const restoreDocument = async () => {
    if (!trashedDocument) return;
    try {
      await invoke("document_action", { folder: trashedDocument.folder, path: trashedDocument.token, action: "restore", name: null });
      setTrashedDocument(null); refreshFiles(); window.dispatchEvent(new Event("document-files-changed"));
    } catch (error) { session.report(error); }
  };
  const documentAction = async (folder: string, path: string, action: DocumentAction, name?: string) => {
    const isFolder = action.endsWith("-folder");
    const reveal = action.startsWith("reveal");
    const current = session.getSnapshot();
    const openPath = current.folder?.path === folder ? assetSelection?.path ?? current.note?.path : undefined;
    const opened = !!openPath && (isFolder ? openPath.startsWith(`${path}/`) : openPath === path);
    if (!reveal && opened && !await session.save()) throw Error("Save the document before continuing.");
    const next = await invoke<string>("document_action", { folder, path, action, name: name ?? null });
    if (action === "trash" || action === "trash-folder") setTrashedDocument({ folder, token: next });
    if (!reveal && opened) {
      await session.closeDocument();
      setAssetSelection(null); setAsset(null);
      if (action === "rename") await openProjectFile(folder, next);
      else if (action === "rename-folder") await openProjectFile(folder, next + openPath!.slice(path.length));
      else setViewDocument(false);
    }
    if (!reveal) {
      if (isFolder && selectedFolder) setSelectedFolder(null);
      refreshFiles();
      window.dispatchEvent(new Event("document-files-changed"));
    }
  };
  const submitModal = async () => {
    if (modal === "reload") {
      if (await session.reload()) setModal(null);
      else setModalError(session.getSnapshot().error);
      return;
    }
    let path = filename.trim();
    if (!path) {
      setModalError("Give your note a name.");
      return;
    }
    if (!/\.(md|markdown)$/i.test(path)) path += ".md";
    if (await session.create(path, modal === "copy")) {
      const folder = session.getSnapshot().folder?.path;
      if (folder) rememberDocument(folder, path);
      setModal(null);
      if (tab !== "projects") setTab("notes");
      setViewDocument(true);
      setRemarkableSelection(null);
      setAssetSelection(null);
      setAsset(null);
      setQuery("");
      setRefresh((v) => v + 1);
      window.dispatchEvent(new Event("document-files-changed"));
      projectScope.refresh();
      navigationAll.refresh();
      navigationProject.refresh();
    } else
      setModalError(
        session.getSnapshot().error || "Resolve your unsaved note first.",
      );
  };

  const openScoped = (path: string, page?: number) => {
    const source = scoped?.sources.get(path);
    if (source) void openProjectFile(source.folder, source.path, page).catch((error) => session.report(error));
  };
  const toggleScoped = async (task: Todo) => {
    if (task.readOnly) return;
    const source = scoped?.sources.get(task.path);
    if (!source || taskBusy) return;
    setTaskBusy(true);
    setTaskError("");
    try { await toggleProjectTask({ ...task, ...source }); }
    catch (error) { setTaskError(String(error)); }
    finally { setTaskBusy(false); }
  };
  const scopedTaskCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of scoped.tasks) if (!task.checked) counts.set(task.path, (counts.get(task.path) ?? 0) + 1);
    return counts;
  }, [scoped.tasks]);
  const scopedSelectedPath = scoped && state.folder
    ? [...scoped.sources].find(([, source]) => source.folder === state.folder!.path && source.path === (assetSelection?.path || state.note?.path))?.[0]
    : assetSelection?.path || state.note?.path;
  const selectedCloudPath = remarkableSelection
    ? scoped.entries.find((entry) => entry.remarkableId === remarkableSelection.remarkableId)?.path
    : undefined;
  const hasFilesScope = !!activeProject || roots.length > 0 || remarkableScope.entries.length > 0;
  const filesLoading = projectScope.loading || remarkableScope.loading;
  const syncTargets = folderSyncTargets(activeProject, scoped.rootFolders, scoped.entries);
  const syncTarget = selectedFolder ? syncTargets.get(selectedFolder) : undefined;
  const syncFolder = syncTarget?.folder ?? (selectedFolder ? scoped.rootFolders.get(selectedFolder.split("/")[0]) : undefined);
  const syncPath = syncTarget?.path ?? selectedFolder?.split("/").slice(1).join("/") ?? "";
  const syncPaths = new Set(syncTargets.keys());
  const taskListing = {
    tasks: scoped.tasks, warnings: [...projectScope.warnings, ...remarkableScope.warnings],
    files: projectScope.inventory.filter((entry) => fileKind(entry.path) === "markdown").length + remarkableScope.files,
    loading: projectScope.loading, cloudLoading: remarkableScope.loading || remarkableScope.tasksLoading, error: projectScope.error,
  };

  /** reMarkable folder sync for a project folder, shared by the Files page and the project Files tab. */
  const folderSyncControl = (project: Project, folder: string, path: string, label: string, openRequest?: { path: string; id: number; trigger: HTMLElement }, onOpenRequestHandled = () => setTreeSyncRequest(null)) => <FolderSyncControl
    key={`${project.id}:${folder}:${path}`} project={project} folder={folder}
    path={path} label={label} disabled={state.busy || !desktop}
    openRequest={openRequest}
    onOpenRequestHandled={onOpenRequestHandled}
    run={async (link) => {
      let result: Awaited<ReturnType<typeof runFolderSync>> | undefined;
      const ok = await session.close(async () => {
        try {
          result = await runFolderSync(project.id, link.id, projects.library ?? null);
          setProjects(result.context);
          setRefresh(value => value + 1);
          window.dispatchEvent(new Event("notesdive-remarkable-changed"));
        } finally { await reloadProjects(); }
      });
      if (!ok || !result) throw new Error(session.getSnapshot().error || "Save or close your open note before synchronising.");
      return result;
    }}
    save={async (link) => {
      const remarkableSync = [...(project.remarkableSync ?? []).filter((current) => current.id !== link.id), link];
      const ok = await saveProjects({ ...projects, projects: projects.projects.map((candidate) =>
        candidate.id === project.id ? { ...candidate, remarkableSync } : candidate) });
      if (!ok) throw new Error(session.getSnapshot().error || "Could not save sync setup. Resolve the open note first.");
    }} />;
  const exportDocument = async (orientation?: PdfOrientation, format: "pdf" | "docx" | "pptx" = "pdf") => {
    if (documentExport.current && !documentExport.current.signal.aborted) return;
    const controller = new AbortController();
    documentExport.current = controller;
    setExporting(true);
    try {
      if (assetSelection && asset) {
        const { exportAssetPdf } = await import("./assetPdf");
        await exportAssetPdf(asset, controller.signal);
      } else if (state.note && state.folder) {
        if (format !== "pdf") {
          const { exportOfficeNote } = await import("./officeExport");
          await exportOfficeNote({ format, marp, text: state.text, folder: state.folder.path,
            notePath: state.note.path, library: projects.library ?? null, signal: controller.signal });
        } else if (marp) {
          const { exportMarpPdf } = await import("./marpPdf");
          await exportMarpPdf({ text: state.text, folder: state.folder.path, notePath: state.note.path, library: projects.library ?? null, signal: controller.signal });
        } else await exportPdf({ title: basename(state.note.path), documentName: state.note.path.split("/").pop(),
          markdown: state.text, folder: state.folder.path, notePath: state.note.path, source: null, signal: controller.signal, orientation });
      }
    } catch (error) { if (!controller.signal.aborted) session.report(error); }
    finally { if (documentExport.current === controller) { documentExport.current = null; setExporting(false); } }
  };
  useEffect(() => () => documentExport.current?.abort(),
    [state.folder?.path, state.note?.path, assetSelection?.folder, assetSelection?.path, viewDocument]);
  const documentPdfButton = <button className="quiet-button document-pdf-button" aria-label="Export PDF"
    title="Download this document as PDF"
    disabled={exporting || state.busy || assetLoading || !!assetError || (!!assetSelection && !asset)}
    onClick={() => void exportDocument()}>{exporting ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />}<span>{exporting ? "Preparing…" : "PDF"}</span></button>;
  const documentVisible = (tab === "notes" || tab === "projects") && viewDocument && (!!remarkableSelection || !!assetSelection || !!state.note);

  const readerRef = useRef<HTMLElement>(null);
  const [visualFind, setVisualFind] = useState(0);
  const [sourceFind, setSourceFind] = useState(0);
  const canFindNote = documentVisible && !!state.note && !assetSelection && !remarkableSelection;
  const visualNote = !marp && editorMode === "visual";
  useEffect(() => {
    setVisualFind(0);
    setSourceFind(0);
  }, [state.folder?.path, state.note?.path, canFindNote]);
  useEffect(() => {
    if (!canFindNote || state.busy || libraryEditing) return;
    const find = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey
        || event.key.toLowerCase() !== "f" || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      if (visualNote) setVisualFind((request) => request + 1);
      else {
        if (marp) setMarpEditing(true);
        setSourceFind((request) => request + 1);
      }
    };
    window.addEventListener("keydown", find, true);
    return () => window.removeEventListener("keydown", find, true);
  }, [canFindNote, state.busy, libraryEditing, visualNote, marp]);
  const downloadRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: Event) => {
      const menu = downloadRef.current;
      if (menu?.open && !menu.contains(event.target as Node)) menu.open = false;
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("focusin", dismiss);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("focusin", dismiss);
    };
  }, []);
  const [suggestedOrientation, setSuggestedOrientation] = useState<PdfOrientation>("portrait");
  const [pdfOptionsOpen, setPdfOptionsOpen] = useState(false);
  const downloadNote = (format: "pdf" | "docx" | "pptx", orientation?: PdfOrientation) => {
    const menu = downloadRef.current;
    if (menu) {
      menu.open = false;
      menu.querySelector("summary")?.focus();
    }
    void exportDocument(orientation, format);
  };
  const noteDownload = <details key={JSON.stringify([state.folder?.path, state.note?.path])} ref={downloadRef}
    className="note-download" onKeyDown={(event) => {
      if (event.key === "Escape" && event.currentTarget.open) {
        event.stopPropagation();
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }
    }}>
    <summary className="quiet-button document-pdf-button" aria-label="Download note"
      aria-disabled={exporting || state.busy}
      onClick={(event) => {
        if (exporting || state.busy) event.preventDefault();
        else if (!downloadRef.current?.open) {
          setPdfOptionsOpen(false);
          if (!marp) setSuggestedOrientation(suggestedMarkdownPdfOrientation(state.text));
        }
      }}>
      {exporting ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />}
      {exporting ? "Preparing…" : "Download"}<ChevronDown className="note-download-chevron" size={12} aria-hidden="true" />
    </summary>
    <div className="note-download-options" role="group" aria-label="Download formats">
      {marp ? <button type="button" disabled={exporting || state.busy} onClick={() => downloadNote("pdf")}>
        <FileText size={15} /><span>PDF</span>
      </button> : <div onKeyDown={(event) => {
        if (event.key === "Escape" && pdfOptionsOpen) {
          event.stopPropagation();
          setPdfOptionsOpen(false);
          event.currentTarget.querySelector("button")?.focus();
        }
      }}>
        <button type="button" disabled={exporting || state.busy} aria-expanded={pdfOptionsOpen}
          aria-controls="note-pdf-options" onClick={() => setPdfOptionsOpen((open) => !open)}>
          <FileText size={15} /><span>PDF</span><ChevronRight className="note-pdf-chevron" size={13} aria-hidden="true" />
        </button>
        <div id="note-pdf-options" hidden={!pdfOptionsOpen} role="group" aria-label="PDF orientation" className="note-pdf-options">
          {(["portrait", "landscape"] as const).map((orientation) => <button type="button" key={orientation}
            disabled={exporting || state.busy} onClick={() => downloadNote("pdf", orientation)}>
            <span>{orientation === "portrait" ? "Portrait" : "Landscape"}</span>
            {orientation === suggestedOrientation && <small>Suggested</small>}
          </button>)}
        </div>
      </div>}
      <button type="button" disabled={exporting || state.busy} aria-label="Word (DOCX)" onClick={() => downloadNote("docx")}>
        <FileType size={15} /><span>Word</span><small>.docx</small>
      </button>
      <button type="button" disabled={exporting || state.busy} aria-label="PowerPoint (PPTX)" onClick={() => downloadNote("pptx")}>
        <Presentation size={15} /><span>PowerPoint</span><small>.pptx</small>
      </button>
    </div>
  </details>;

  const researchNote = documentVisible && !remarkableSelection && !assetSelection && !marp && state.note && state.folder
    ? { name: state.note.path, id: JSON.stringify([state.folder.path, state.note.path]), text: state.text } : null;

  const documentReader = (
              <section ref={readerRef} className="notes-reader" aria-label="Document viewer">
                {viewDocument && remarkableSelection && <>
                  <div className="notes-reader-header">
                    <span className="notes-reader-path">{selectedCloudPath ?? remarkableSelection.path}</span><span className="remarkable-readonly">reMarkable · Read only</span>
                    <div className="document-pdf-slot" ref={setPdfHeader} />
                    <button className="icon-button" aria-label={focusDocument ? "Show notes and folders" : "Focus on document"} onClick={() => { if (tab === "projects") { setTab("notes"); setFocusDocument(true); } else setFocusDocument((value) => !value); }}>{focusDocument ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>
                    <button className="icon-button" aria-label="Back to notes" onClick={() => browse()}><X size={16} /></button>
                  </div>
                  <RemarkableDocument key={`${remarkableSelection.remarkableId}:${remarkableSelection.page ?? 1}`} id={remarkableSelection.remarkableId!} name={remarkableSelection.name} page={remarkableSelection.page} exportTarget={pdfHeader} />
                </>}
                {viewDocument && assetSelection && (
                  <>
                    <div className="notes-reader-header">
                      <DocumentActions className="reader-actions" label={`open document ${assetSelection.path.split("/").pop()}`} folder={assetSelection.folder} path={assetSelection.path} disabled={state.busy}>
                        <span className="notes-reader-path" title={assetSelection.path}>{assetSelection.path}</span>
                      </DocumentActions>
                      <div className="topbar-actions">
                        {documentPdfButton}
                        <button className="quiet-button" onClick={() => setRefresh((value) => value + 1)} disabled={assetLoading}><RefreshCw size={14} /> Refresh file</button>
                        <button className="icon-button" aria-label={focusDocument ? "Show notes and folders" : "Focus on document"} onClick={() => { if (tab === "projects") { setTab("notes"); setFocusDocument(true); } else setFocusDocument((value) => !value); }}>{focusDocument ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>
                        <button className="icon-button" aria-label="Back to notes" title="Close document" onClick={() => browse()}><X size={16} /></button>
                      </div>
                    </div>
                    {assetError ? <p className="asset-message" role="alert">{assetError}</p> : asset ? <AssetViewer asset={asset} onOpen={open} fragment={assetSelection.fragment} /> : <p className="asset-message">{assetLoading ? "Loading file…" : "No preview available."}</p>}
                  </>
                )}
                {viewDocument && !remarkableSelection && !assetSelection && state.note && (
                  <>
                    <div className="notes-reader-header">
                      <DocumentActions className="reader-actions" label={`open document ${state.note.path.split("/").pop()}`} folder={state.folder?.path} path={state.note.path} disabled={state.busy}>
                        <span className="notes-reader-path" title={state.note.path}>{state.note.path}</span>
                      </DocumentActions>
                      <div className="topbar-actions">
                        {notePreview && !marp && <button className="primary-button note-edit-button" disabled={state.busy} onClick={() => setNotePreview(false)}>Edit</button>}
                        {notePreview && !marp && noteDownload}
                        {viewDocument && state.note && !(notePreview && !marp) && (
                          <>
                            {!marp && <button className="quiet-button" title="Show as preview" disabled={state.busy} onClick={() => setNotePreview(true)}>Preview</button>}
                            {marp ? <div className="editor-mode" role="group" aria-label="Presentation mode">
                              <button aria-pressed={!marpEditing && !marpSlideEditing} onClick={() => { setSourceFind(0); setMarpEditing(false); setMarpSlideEditing(false); }}>Slides</button>
                              <button aria-pressed={marpSlideEditing && !marpEditing} onClick={() => { setSourceFind(0); setMarpEditing(false); setMarpSlideEditing(true); }}>Edit slide</button>
                              <button aria-pressed={marpEditing} onClick={() => setMarpEditing(true)}>Edit Markdown</button>
                            </div> : <div
                              className="editor-mode"
                              role="group"
                              aria-label="Editor mode"
                            >
                              <button
                                aria-pressed={editorMode === "visual"}
                                disabled={state.busy}
                                onClick={() => { setSourceFind(0); setEditorMode("visual"); }}
                              >
                                Visual
                              </button>
                              <button
                                aria-pressed={editorMode === "source"}
                                disabled={state.busy}
                                onClick={() => { setVisualFind(0); setEditorMode("source"); }}
                              >
                                Markdown
                              </button>
                            </div>}
                            <button
                              className={`save-status ${dirty || state.conflict ? "unsaved" : ""}`}
                              onClick={() => void session.save()}
                              disabled={state.busy || state.conflict}
                              aria-label="Save note"
                            >
                              <span aria-live="polite">
                                {state.saving ? (
                                  <LoaderCircle size={13} className="spin" />
                                ) : dirty || state.conflict ? (
                                  <Circle size={10} />
                                ) : (
                                  <Check size={14} />
                                )}
                                {state.saving
                                  ? "Saving…"
                                  : dirty || state.conflict
                                    ? "Unsaved"
                                    : "Saved"}
                              </span>
                            </button>
                            {noteDownload}
                            {!marp && <><span className="toolbar-divider" />
                            <button
                              className={`icon-button preview-toggle ${showPreview ? "active" : ""}`}
                              title="Toggle preview · ⌘/Ctrl Shift P"
                              aria-label="Toggle preview"
                              aria-pressed={showPreview}
                              onClick={() => {
                                setEditorMode("source");
                                setPreview((v) =>
                                  editorMode === "visual" ? true : !v,
                                );
                              }}
                            >
                              {showPreview ? (
                                <PanelRightClose size={19} />
                              ) : (
                                <PanelRightOpen size={19} />
                              )}
                            </button></>}
                          </>
                        )}
                        <button
                          className="icon-button"
                          aria-label={
                            focusDocument
                              ? "Show notes and folders"
                              : "Focus on document"
                          }
                          onClick={() => { if (tab === "projects") { setTab("notes"); setFocusDocument(true); } else setFocusDocument((value) => !value); }}
                        >
                          {focusDocument ? (
                            <Minimize2 size={16} />
                          ) : (
                            <Maximize2 size={16} />
                          )}
                        </button>
                        <button
                          className="icon-button"
                          aria-label="Back to notes"
                          title="Close document"
                          disabled={state.busy}
                          onClick={() => browse()}
                        >
                          <X size={16} />
                        </button>
                      </div>
                    </div>
                    {visualNote && visualFind > 0 && <NoteFind reader={readerRef} focusRequest={visualFind}
                      onClose={() => { setVisualFind(0); readerRef.current?.querySelector<HTMLElement>(".ProseMirror")?.focus(); }} />}
                    {notePreview && !marp && state.folder ? <DocumentPreview folder={state.folder.path} notePath={state.note.path} text={state.text}
                      context={activeProject?.name ?? state.folder.name}
                      modified={projectScope.inventory.find((entry) => entry.folder === state.folder!.path && entry.path === state.note!.path)?.modified}
                      openTasks={projectScope.tasks.filter((task) => !task.checked && task.folder === state.folder!.path && task.path === state.note!.path).length}
                      edit={() => setNotePreview(false)} /> : marp && !marpEditing ? <Suspense fallback={<p className="asset-message" role="status">Loading presentation…</p>}><MarpViewer index={marpIndex} onNavigate={setMarpIndex} editing={marpSlideEditing} onEdit={() => setMarpSlideEditing(true)} disabled={state.busy} onChange={(text) => session.edit(text)} text={state.text} folder={state.folder!.path} notePath={state.note.path} library={projects.library ?? null} /></Suspense> : <div
                      className={`document-panels ${showPreview ? "with-preview" : ""}`}
                    >
                      <section className="editor-panel" aria-label="Editor">
                        {!marp && editorMode === "visual" ? (
                          <RichEditor
                            key={`${state.folder?.path}/${state.note.path}/visual`}
                            text={state.text}
                            folder={state.folder!.path}
                            notePath={state.note.path}
                            disabled={state.busy}
                            onChange={(text) => session.edit(text)}
                            onSource={() => setEditorMode("source")}
                          />
                        ) : (
                          <Editor
                            key={`${state.folder?.path}/${state.note.path}/source`}
                            findRequest={sourceFind}
                            folder={state.folder!.path}
                            notePath={state.note.path}
                            text={state.text}
                            disabled={state.busy}
                            onChange={(text) => session.edit(text)}
                          />
                        )}
                      </section>
                      {!marp && showPreview && (
                        <section
                          className="preview-panel"
                          aria-label="Markdown preview"
                        >
                          <article
                            ref={previewRef}
                            className="markdown-preview"
                            onClickCapture={(event) => openWebLink(event, setPreviewLinkError)}
                            dangerouslySetInnerHTML={{ __html: html }}
                          />
                          {previewLinkError && <p className="link-error" role="alert">{previewLinkError}</p>}
                        </section>
                      )}
                    </div>}
                    {!(notePreview && !marp) && <footer className="document-footer">
                      <span>
                        {wordCount.toLocaleString()} words
                        <span className="footer-dot">·</span>
                        {state.text.length.toLocaleString()} characters
                      </span>
                      <span>
                        UTF-8<span className="footer-dot">·</span>Autosave on
                      </span>
                    </footer>}
                  </>
                )}

                {(!viewDocument || (!remarkableSelection && !assetSelection && !state.note)) && (
                  <div className="notes-reader-empty">
                    <FileText size={30} />
                    <h2>A little room to read.</h2>
                    <p>Choose a note or file to view it here.</p>
                  </div>
                )}
              </section>
  );
  return (
    <DocumentActionContext.Provider value={documentAction}><div className="app-shell focus-shell">
      {trashedDocument && <div className="document-toast" role="status">Moved to Trash <button onClick={() => void restoreDocument()}>Undo</button><button aria-label="Dismiss notification" onClick={() => setTrashedDocument(null)}>×</button></div>}
      {toast && !trashedDocument && <div className="document-toast" role="status">{toast}<button aria-label="Dismiss notification" onClick={() => setToast("")}>×</button></div>}
      <TopBar logo={brandMark} fullscreen={windowFullscreen} page={tab} context={context} projects={projectTabs.projects} allProjects={projects.projects} activeId={selected?.id ?? null}
        busy={navigationBusy} scopeLabel={activeProject?.name ?? "Everywhere"}
        counts={{ ...globalBadges, projectNotes: projectBadges.notes, projectTodos: projectBadges.todos }}
        navigate={navigate}
        selectProject={(id) => { void selectProject(id); }}
        closeProject={(id) => { void closeProjectTab(id); }}
        openSearch={() => setOmniboxOpen(true)}
        newNote={newNote} canNewNote={resourceProject.folders.length > 0}
        extras={<><UpdateNotice /><FreeMemory /><DiskSpace /></>} />
      <div className="app-body">
      <main className={`main-panel${activeProject ? ` project-workspace project-${activeProject.color}` : ""}`}>
        {tab !== "remarkable" && !documentVisible && tab !== "notes" && <button className="quiet-button page-export" aria-label="Export PDF" disabled={exporting || state.busy || assetLoading}
            title="Generate and save the current page as PDF"
            onClick={async () => {
              setExporting(true);
              try {
                await exportPdf({
                  title: activeProject ? `${activeProject.name} — ${title}` : title,
                  source: document.querySelector<HTMLElement>(tab === "todos" ? "[data-todo-export]" : ".main-panel > .workspace-page"),
                });
              } catch (error) { session.report(error); }
              finally { setExporting(false); }
            }}><Download size={14} />{exporting ? "Preparing…" : "PDF"}</button>}
        {state.error && (
          <div
            className={`notice ${state.conflict ? "conflict" : ""}`}
            role="alert"
          >
            <span>{state.error}</span>
            <div>
              {state.note && (
                <>
                  <button onClick={copyNote} disabled={state.busy}>
                    Save a copy
                  </button>
                  {state.conflict ? (
                    <button
                      onClick={() => setModal("reload")}
                      disabled={state.busy}
                    >
                      Reload disk version
                    </button>
                  ) : (
                    <button
                      onClick={() => void session.save()}
                      disabled={state.busy}
                    >
                      Retry save
                    </button>
                  )}
                </>
              )}
              {!state.conflict && (
                <button
                  className="icon-button"
                  aria-label="Dismiss error"
                  onClick={() => session.clearError()}
                >
                  <X size={15} />
                </button>
              )}
            </div>
          </div>
        )}
        {tab === "remarkable" ? <RemarkableView /> : tab === "settings" ? (
          <section className="workspace-page settings-page" aria-label="App settings">
            <div className="page-heading">
              <div>
                <span className="eyebrow">MAKE YOURSELF AT HOME</span>
                <h1>Settings</h1>
                <p>Choose where your projects live.</p>
              </div>
              <button className="quiet-button" disabled={state.busy || taskBusy}
                onClick={() => navigate("projects")}>View projects</button>
            </div>
            <LibrarySettings data={libraries} busy={state.busy || taskBusy || !desktop}
              choose={(name) => libraryAction(() => libraryApi.choose(name))}
              select={(path) => libraryAction(() => libraryApi.switch(path))}
              forget={(path) => libraryAction(() => libraryApi.forget(path))}
              reload={() => libraryAction(async () => {})}
              migrate={() => libraryAction(async () => { await libraryApi.importLegacy(); })} />
            <section className="settings-folders" aria-label="Local AI settings">
              <div className="home-section-heading"><div><h2>Local AI · Qwen</h2><p>Download Qwen once and ask questions or summarize notes on this computer. No account or separate app required.</p></div>
                <button className="quiet-button" onClick={() => { setResearchStarted(true); setResearchOpen(true); }}><Search size={15} /> Configure AI</button></div>
            </section>
            <section className="settings-folders" aria-label="Local transcription settings">
              <div className="home-section-heading"><div><h2>Local transcription</h2><p>Record your microphone or transcribe audio and video files on your computer with whisper.cpp.</p></div>
                <button className="quiet-button" onClick={openTranscription}><Mic size={15} /> Open transcription</button></div>
            </section>
            <section className="settings-folders" aria-label="Notes folders">
              <div className="home-section-heading">
                <div><h2>Notes folders</h2><p>Open a folder in All files. Removing a shortcut leaves its files on disk.</p></div>
                <button className="quiet-button" disabled={state.busy || taskBusy || !desktop} onClick={() => void chooseWorkspace()}><FolderOpen size={15} /> Add folder</button>
              </div>
              <div className="settings-folder-list">
                {workspaces.map((saved) => <div className="settings-folder-row" key={saved.path}>
                  <button disabled={state.busy || taskBusy} onClick={() => void switchWorkspace(saved.path)}>
                    <FolderIcon size={16} /><span><strong>{saved.name}</strong><small>{saved.path}</small></span>
                    <b>Open</b>
                  </button>
                  <button className="icon-button" disabled={state.busy || taskBusy} aria-label={`Remove ${saved.name} from NotesDive`} title={`Remove ${saved.name} from NotesDive (files stay on disk)`} onClick={() => void forgetWorkspace(saved.path)}><X size={15} /></button>
                </div>)}
                {!workspaces.length && <p className="home-empty">No extra notes folders added yet.</p>}
              </div>
            </section>
          </section>
        ) : tab === "projects" ? (
          <ProjectsView title={title} overviewOnly={context === "project"} key={projects.library ?? "legacy"} onEditing={setLibraryEditing}
            openSettings={() => navigate("settings")}
            cloud={{ ...projectCloud, refresh: refreshFiles }}
            config={projects} folders={workspaces} busy={state.busy || taskBusy || !desktop || !projectsReady}
            save={saveProjects} choose={chooseProjectFolder}
            selectedResource={viewDocument ? remarkableSelection ? JSON.stringify([remarkableSelection.folder, remarkableSelection.path]) : assetSelection ? JSON.stringify([assetSelection.folder, assetSelection.path]) : state.note ? JSON.stringify([state.folder?.path, state.note.path]) : undefined : undefined}
            reader={viewDocument ? documentReader : undefined}
            open={(folder, path, page) => void openProjectFile(folder, path, page, true).catch((error) => session.report(error))}
            create={(folder, prefix) => void createProjectNote(folder, prefix).catch((error) => session.report(error))}
            onTranscriptionFolder={setProjectTranscriptFolder}
            transcriptionBusy={transcriptionBusy}
            transcribe={(folder, directory, label) => { setTranscriptDestination({ folder, directory, label }); setTranscriptSaveFolder({ folder, directory, label }); setTranscriptionOpen(true); }}
            addItem={addProjectItem}
            toggle={toggleProjectTask}
            schedule={scheduleProjectTask}
            openMode={openMode}
            setOpenMode={setOpenMode}
            edit={(folder, path) => { editNext.current = true; void openProjectFile(folder, path, undefined, true).catch((error) => session.report(error)); }}
            syncControlFor={folderSyncControl}
            openInFiles={context === "project" && selected ? (folder, path) => openInProject(selected.id, folder, path) : undefined}
            showView={(page) => navigate(page, "project")} />
        ) : tab === "home" ? (
          <HomeView
            key={projects.library ?? "legacy"}
            config={{ ...projects, active: null }}
            cloud={allCloud}
            data={homeData}
            loading={projectScope.loading}
            busy={state.busy || taskBusy || !desktop}
            showTasks={() => navigate("todos")}
            showProjectTasks={(id) => { setPendingProjectView({ id, page: "todos" }); void selectProject(id); }}
            schedule={scheduleProjectTask}
            openInProject={openInProject}
            warningActions={{
              roots,
              workspaceFolders: workspaces.map((folder) => folder.path),
              projectFor: (folder) => projects.projects.find((project) => !project.archived && project.folders.includes(folder)),
              removeFolder: (folder) => forgetWorkspace(folder),
              fixProject: (id) => { setPendingProjectView({ id, page: "projects" }); void selectProject(id); },
              refresh: refreshFiles,
              notify: setToast,
            }}
            open={(folder, path, page) => void openProjectFile(folder, path, page).catch((error) => session.report(error))}
            toggle={toggleProjectTask}
          />
        ) : tab === "todos" ? (
          <TodosView
            key={scopeKey || "no-folder"}
            {...taskListing}
            title={title}
            error={taskError || taskListing.error}
            busy={state.busy || taskBusy}
            refresh={() => {
              setTaskError("");
              refreshFiles();
            }}
            open={openScoped}
            toggle={(task) => void toggleScoped(task)}
            hasFolder={hasFilesScope}
            choose={() => void chooseWorkspace()}
          />
        ) : (
          <section
            className={`workspace-page notes-page ${sidebar ? "" : "folders-hidden"} ${focusDocument && viewDocument ? "reader-focused" : ""}`}
            aria-label="Notes workspace"
          >
            <div className="page-heading">
              <h1>
                {title}{" "}
                <span className="heading-count" title={`${inventory.length} supported files`}>{inventory.length}</span>
              </h1>
              <div className="notes-heading-actions">
                <button className="icon-button sidebar-toggle" aria-label="Toggle files sidebar" aria-pressed={sidebar}
                  onClick={() => setSidebar((v) => !v)}>{sidebar ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}</button>
                {localRoots.length > 0 && <label className="new-note-destination">New note in <select aria-label="New note folder" value={defaultDestination ?? ""} onChange={(event) => { setNoteDestination(event.target.value); setSelectedFolder([...scoped.rootFolders].find(([, folder]) => folder === event.target.value)?.[0] ?? null); }}>
                  {localRoots.map((folder) => <option key={folder} value={folder}>{[...scoped.rootFolders].find(([, root]) => root === folder)?.[0] ?? folder.split(/[\\/]/).pop()}</option>)}
                </select></label>}
                <button
                  className="quiet-button"
                  aria-label="Refresh files"
                  disabled={!hasFilesScope || state.busy || filesLoading}
                  onClick={refreshFiles}
                >
                  <RefreshCw size={15} className={filesLoading ? "spin" : ""} />
                  Refresh
                </button>
                <button
                  className="quiet-button"
                  aria-label="New note"
                  disabled={state.busy || !localRoots.length}
                  onClick={newNote}
                >
                  <FilePlus2 size={15} />
                  New note
                </button>
              </div>
            </div>
            <div className="todo-controls">
              <div className="notes-filter-controls">
                <div
                  className="task-filters"
                  role="group"
                  aria-label="Files filter"
                >
                  <button
                    aria-pressed={!recentNotes}
                    onClick={() => {
                      setRecentNotes(false);
                      setFocusDocument(false);
                    }}
                  >
                    All
                  </button>
                  <button
                    aria-label="Recently changed"
                    aria-pressed={recentNotes}
                    onClick={() => {
                      setRecentNotes(true);
                      setFocusDocument(false);
                    }}
                  >
                    Recent
                  </button>
                </div>
                <select
                  className="notes-folder-select"
                  aria-label="Choose notes folder"
                  value={selectedFolder || ""}
                  onChange={(event) => selectFolder(event.target.value || null)}
                >
                  <option value="">All folders</option>
                  {folderPaths.filter((path) => !path.includes("/") || path === selectedFolder).map((path) => (
                    <option key={path} value={path}>
                      {path}
                    </option>
                  ))}
                </select>
              </div>
              <label className="task-search">
                <Search size={15} />
                <input
                  ref={searchRef}
                  aria-label="Search files"
                  placeholder="Search names or content"
                  value={query}
                  disabled={!hasFilesScope}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setSelectedFolder(null);
                    setRecentNotes(false);
                    setFocusDocument(false);
                  }}
                />
                {query && (
                  <button
                    className="icon-button"
                    aria-label="Clear search"
                    onClick={() => setQuery("")}
                  >
                    <X size={14} />
                  </button>
                )}
              </label>
            </div>
            <div className="notes-browser">
              <aside className="notes-folder-panel" aria-label="Notes sidebar">
                <FolderBrowser
                  key={`${scopeKey}:${sidebar}:${focusDocument && !!viewDocument}`}
                  entries={inventory}
                  roots={scoped?.folders}
                  directories={scoped.directories}
                  syncPaths={syncPaths}
                  openSync={(path, trigger) => {
                    selectFolder(path, false);
                    setTreeSyncRequest(previous => ({ path, trigger, id: (previous?.id ?? 0) + 1 }));
                  }}
                  selected={selectedFolder}
                  recent={recentNotes}
                  busy={false}
                  select={selectFolder}
                  folderTarget={(path) => {
                    const [label, ...rest] = path.split("/");
                    const root = scoped.rootFolders.get(label);
                    return root && rest.length && root.startsWith("/") ? { folder: root, path: rest.join("/") } : undefined;
                  }}
                />
              </aside>
              <DocumentsView
                key={scopeKey}
                source={(path) => scoped.sources.get(path)}
                entries={fileEntries}
                openMode={openMode}
                setOpenMode={setOpenMode}
                edit={(path) => { editNext.current = true; openScoped(path); }}
                taskCounts={scopedTaskCounts}
                selected={selectedFolder}
                recent={recentNotes}
                query={query}
                selectedPath={viewDocument ? selectedCloudPath ?? scopedSelectedPath : undefined}
                busy={state.busy || !desktop}
                loading={filesLoading}
                error={projectScope.error}
                warnings={[...projectScope.warnings, ...remarkableScope.warnings]}
                hasFolder={hasFilesScope}
                open={openScoped}
                choose={() => void chooseWorkspace()}
                syncControl={activeProject && selectedFolder && syncFolder && activeProject.folders.includes(syncFolder)
                  && !syncFolder.startsWith("notesdive-external:") && !query && !recentNotes
                  ? folderSyncControl(activeProject, syncFolder, syncPath, syncTarget?.label ?? selectedFolder,
                    treeSyncRequest?.path === selectedFolder ? treeSyncRequest : undefined) : undefined}
              />
              {documentReader}
            </div>
          </section>
        )}
      </main>
      <AiDock open={dockOpen} tab={dockTab} setOpen={(value) => { if (value) { if (dockTab === "research") setResearchStarted(true); else if (dockTab === "web") setWebStarted(true); else setWhisperStarted(true); } setDockOpen(value); }} setTab={(next) => next === "whisper" ? openTranscription() : showDock(next)}
        whisperStatus={{ active: whisper.working, recording: whisper.recording, percent: whisper.percent, done: whisper.phase === "complete" }}
        research={researchStarted && <ResearchPanel noteId={researchNote?.id ?? null} noteName={researchNote?.name ?? null}
          noteText={researchNote?.text ?? ""} disabled={!researchNote || state.busy || state.conflict || !!state.error}
          close={closeResearch} draft={researchDraft} append={(markdown) => {
            const current = session.getSnapshot();
            if (!researchNote || current.busy || current.conflict || current.error
              || JSON.stringify([current.folder?.path, current.note?.path]) !== researchNote.id) return false;
            session.edit(`${current.text}${current.text.endsWith("\n\n") ? "" : current.text.endsWith("\n") ? "\n" : "\n\n"}${markdown}`);
            return true;
          }} />}
        web={webStarted ? <WebSearchPanel request={webRequest}
          noteName={researchNote && !state.busy && !state.conflict && !state.error ? researchNote.name : null}
          append={(markdown) => {
            const current = session.getSnapshot();
            if (!researchNote || current.busy || current.conflict || current.error
              || JSON.stringify([current.folder?.path, current.note?.path]) !== researchNote.id) return false;
            session.edit(`${current.text}${current.text.endsWith("\n\n") ? "" : current.text.endsWith("\n") ? "\n" : "\n\n"}${markdown}`);
            return true;
          }}
          projectName={activeProject?.name ?? null}
          saveLink={activeProject && defaultDestination ? (title, url) => addProjectItem(defaultDestination, "link", title, url) : null}
          askQwen={(question) => { setResearchDraft({ text: question, id: Date.now() }); showDock("research"); }} /> : null}
        whisper={whisperStarted || whisper.working || whisper.recording ? <TranscriptionPanel docked onStatus={setWhisper} open={transcriptionOpen} close={() => setTranscriptionOpen(false)}
        openSaved={(folder, path) => { setTranscriptionOpen(false); void openProjectFile(folder, path, undefined, true).catch((error) => session.report(error)); }}
        saveFolder={transcriptSaveFolder} destination={transcriptDestination} clearDestination={() => setTranscriptDestination(null)} onBusy={setTranscriptionBusy} onSaved={() => { refreshFiles(); refreshDiskSpace(); }}
        noteName={researchNote && !state.busy && !state.conflict && !state.error ? researchNote.name : null}
        append={(markdown) => {
          const current = session.getSnapshot();
          if (!researchNote || current.busy || current.conflict || current.error
            || JSON.stringify([current.folder?.path, current.note?.path]) !== researchNote.id) return false;
          session.edit(`${current.text}${current.text.endsWith("\n\n") ? "" : current.text.endsWith("\n") ? "\n" : "\n\n"}${markdown}`);
          return true;
        }} /> : null} />
      </div>
      <Omnibox open={omniboxOpen} close={() => setOmniboxOpen(false)} project={activeProject} projects={projects.projects}
        searchFiles={searchHome} projectTasks={selectedLocal.tasks} allTasks={allLocal.tasks}
        openFile={(entry) => void openProjectFile(entry.folder, entry.path).catch((error) => session.report(error))}
        openTask={(task) => void openProjectFile(task.folder, task.path).catch((error) => session.report(error))}
        askQwen={(question) => { setResearchDraft({ text: question, id: Date.now() }); showDock("research"); }}
        searchWeb={(query) => { setWebRequest({ query, id: Date.now() }); showDock("web"); }}
        transcribe={openTranscription}
        addTask={activeProject && defaultDestination ? (text) => addProjectItem(defaultDestination, "task", text, "") : null}
        newNote={resourceProject.folders.length ? newNote : null} />

      {modal && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !state.busy) setModal(null);
          }}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-title"
            className="modal"
            onSubmit={(e) => {
              e.preventDefault();
              void submitModal();
            }}
            onKeyDown={(e) => {
              if (e.key !== "Tab") return;
              const controls = [
                ...e.currentTarget.querySelectorAll<HTMLElement>(
                  "input, button:not(:disabled)",
                ),
              ];
              const first = controls[0],
                last = controls[controls.length - 1];
              if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last?.focus();
              } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first?.focus();
              }
            }}
          >
            <div className="modal-icon">
              <FilePlus2 size={23} />
            </div>
            <h2 id="modal-title">
              {modal === "reload"
                ? "Reload from disk?"
                : modal === "copy"
                  ? "Keep your draft as a copy"
                  : "A new place to begin"}
            </h2>
            <p>
              {modal === "reload"
                ? "This replaces the text in your editor with the current file on disk. Save a copy first if you want to keep your draft."
                : "Give your Markdown note a name. You can include an existing subfolder, like Ideas/First thought.md."}
            </p>
            {modal !== "reload" && (
              <>
                <label htmlFor="filename">Note name</label>
                <input
                  id="filename"
                  ref={filenameRef}
                  autoFocus
                  value={filename}
                  disabled={state.busy}
                  onChange={(e) => setFilename(e.target.value)}
                  placeholder="Untitled.md"
                  autoComplete="off"
                />
              </>
            )}
            {modalError && (
              <p className="modal-error" role="alert">
                {modalError}
              </p>
            )}
            <div className="modal-actions">
              <button
                autoFocus={modal === "reload"}
                type="button"
                disabled={state.busy}
                onClick={() => setModal(null)}
              >
                Cancel
              </button>
              <button
                className="primary-button"
                disabled={state.busy}
                type="submit"
              >
                {state.busy
                  ? "Working…"
                  : modal === "reload"
                    ? "Reload disk version"
                    : modal === "copy"
                      ? "Save copy"
                      : "Create note"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div></DocumentActionContext.Provider>
  );
}
