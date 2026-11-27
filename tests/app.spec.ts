import { test, expect } from "@playwright/test";
import JSZip from "jszip";
import { writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
const appPackage = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const rmFixture = readFileSync(new URL("./fixtures/remarkable/v5-sample.rm", import.meta.url)).toString("base64");
import { createPresentation, addBlankSlide, addSlideTextBox, inches, savePresentation } from "@office-kit/pptx";

type AppPage = import("@playwright/test").Page;
const mainNav = (page: AppPage) => page.getByRole("navigation", { name: "Main navigation" });
/** Global views live under the Home tab; open it first when a project tab is active. */
async function goGlobal(page: AppPage, name: "Projects" | "All files" | "All tasks" | "reMarkable") {
  const nav = mainNav(page);
  const target = nav.getByRole("button", { name, exact: true });
  if (!await target.isVisible()) {
    await nav.getByRole("button", { name: "Home", exact: true }).click();
    // Navigation can be refused, for example while an unsaved draft cannot be saved.
    if (!await target.waitFor({ state: "visible", timeout: 2000 }).then(() => true, () => false)) return;
  }
  await target.click();
}
/** Project views show on the active project tab; open the selected project first when Home is active. */
async function goProject(page: AppPage, name: "Project overview" | "Project files" | "Project tasks") {
  if (name === "Project overview") {
    // The active project's name opens its overview; a first click selects the project, a second opens the overview.
    const tab = page.getByRole("group", { name: "Selected project" }).getByRole("button", { name: /^Open project / });
    if (await tab.getAttribute("aria-current") !== "page") {
      if (!await tab.getAttribute("aria-current")) {
        await tab.click();
        await expect(tab).toHaveAttribute("aria-current", /^(true|page)$/);
      }
      if (await tab.getAttribute("aria-current") !== "page") await tab.click();
    }
    await expect(tab).toHaveAttribute("aria-current", "page");
    return;
  }
  const target = mainNav(page).getByRole("button", { name, exact: true });
  if (!await target.isVisible()) await page.getByRole("group", { name: "Selected project" }).getByRole("button", { name: /^Open project / }).click();
  await target.click();
}
const openSelectedProject = (page: AppPage) =>
  page.getByRole("group", { name: "Selected project" }).getByRole("button", { name: /^Open project / }).click();
async function openDockTab(page: AppPage, tab: "Research" | "Whisper") {
  const tabButton = page.getByRole("tab", { name: new RegExp(`^${tab}`) });
  if (await tabButton.isVisible()) await tabButton.click();
  else await page.getByRole("button", { name: new RegExp(`^Open ${tab}`) }).click();
  await expect(tabButton).toHaveAttribute("aria-selected", "true");
}
/** Opens Research in the AI dock, or collapses the dock when Research is showing. */
async function toggleResearch(page: AppPage) {
  const tabButton = page.getByRole("tab", { name: /^Research/ });
  if (await tabButton.isVisible() && await tabButton.getAttribute("aria-selected") === "true")
    await page.getByRole("button", { name: "Collapse AI panel" }).click();
  else await openDockTab(page, "Research");
}
const openTranscription = (page: AppPage) => openDockTab(page, "Whisper");
/** Opens a project from the Projects overview, as the Home project list used to. */
async function openProject(page: AppPage, name: string) {
  await goGlobal(page, "Projects");
  await page.locator(".project-select").filter({ hasText: name }).first().click();
}
/** Adds a notes folder from Settings (the Home folder shortcut moved there). */
async function addNotesFolder(page: AppPage) {
  await page.getByRole("button", { name: "App settings", exact: true }).click();
  await page.getByRole("button", { name: "Add folder", exact: true }).click();
}

const githubRelease = (version: string) => ({
  tag_name: `v${version}`, draft: false, prerelease: false,
  html_url: `https://github.com/markmastop/notesdive/releases/tag/v${version}`,
  assets: [{ name: "NotesDive-macOS-Apple-Silicon.dmg", state: "uploaded", size: 100,
    browser_download_url: `https://github.com/markmastop/notesdive/releases/download/v${version}/NotesDive-macOS-Apple-Silicon.dmg` }],
});
test.beforeEach(async ({ page }) => {
  // Most tests edit straight away; the Files preview has its own test.
  await page.addInitScript(() => { if (!localStorage.getItem("notesdive:open-mode")) localStorage.setItem("notesdive:open-mode", "edit"); });
  await page.route("https://api.github.com/repos/markmastop/notesdive/releases/latest", (route) => route.fulfill({
    json: githubRelease("0.8.0"),
    headers: { "Access-Control-Allow-Origin": "*" },
  }));
  // Exercise the real React/CodeMirror UI against a deterministic Tauri IPC mock.
  await page.addInitScript((rmFixture) => {
    const files: Record<string, string> = {
      "Welcome.md":
        "# A little room to think\n\nYour notes live right here, in your own folder.\n\n## Start somewhere small\n\n- Capture a passing thought\n- Make space for an idea\n- Follow your curiosity\n\n> Good ideas need somewhere to land.\n",
      "Ideas/A quieter workspace.md":
        "# A quieter workspace\n\nLess noise. More focus.\n",
      "Ideas/Weekend reading.md":
        "# Weekend reading\n\nFind a book about the ocean.\n",
    };
    const secondFiles: Record<string, string> = { ...files, "Welcome.md": "# Project research\n\n- [ ] Compare the sources\n", "Research.md": "# Research\n\nA cross-folder discovery.\n" };
    const dates: Record<string, number> = {};
    const directories: Record<string, string[]> = {};
    const unavailable = new Set<string>();
    let failSave = false;
    const memory = { usedBytes: 8 * 1024 ** 3, totalBytes: 16 * 1024 ** 3,
      qwen: "idle", whisper: "idle" };
    const scans = { lists: 0, reads: 0, paused: false, releases: [] as (() => void)[] };
    const fullscreen = { active: false, fail: false, delay: false, finish: null as null | (() => void), calls: [] as boolean[] };
    let projects = JSON.parse(localStorage.getItem("test-projects") || '{"active":null,"projects":[],"library":null,"revision":"legacy"}');
    let libraries = JSON.parse(localStorage.getItem("test-libraries") || '{"active":null,"libraries":[],"legacyProjects":0}');
    let libraryProjects = JSON.parse(localStorage.getItem("test-library-projects") || '{}');
    let nextLibrary: string | null = null;
    let cancelLibraryPicker = false;
    let cancelFolderPicker = false;
    const libraryFiles: Record<string, Record<string, string>> = {};
    const themeFolders = new Set<string>();
    const persistLibraries = () => {
      localStorage.setItem("test-libraries", JSON.stringify(libraries));
      localStorage.setItem("test-library-projects", JSON.stringify(libraryProjects));
    };
    const currentProjects = () => libraries.active ? libraryProjects[libraries.active] : projects;
    const provision = (config: any) => {
      for (const project of config.projects) {
        const home = `${config.library}/projects/${project.id}`;
        if (!project.folders.includes(home)) project.folders.unshift(home);
        project.defaultFolder ??= home;
      }
      return config;
    };
    const remarkable = {
      fileType: "notebook", pageData: [rmFixture, rmFixture, null, rmFixture] as (string | null)[], pdfData: "", failPreview: false, slowId: "", finishPreview: null as null | (() => void), connected: false, pauseList: false, finishList: null as null | (() => void), failAfterProgress: false, failList: false, failDetail: false, calls: [] as string[],
      items: [
        { id: "work", parent: "", name: "Work", isFolder: true, modified: null, pinned: false },
        { id: "empty", parent: "", name: "Empty", isFolder: true, modified: null, pinned: false },
        { id: "meetings", parent: "work", name: "Meetings", isFolder: true, modified: null, pinned: false },
        { id: "note", parent: "work", name: "Weekly notes", isFolder: false, modified: 1790900000000, pinned: true },
        { id: "duplicate", parent: "meetings", name: "Weekly notes", isFolder: false, modified: null, pinned: false },
        { id: "inbox", parent: "", name: "Quick sheets", isFolder: false, modified: null, pinned: false },
      ],
    };
    const transcription = { saveLocation: null as null | { folder: unknown; directory: unknown }, audio: "/recordings/Team meeting.m4a", speakersAvailable: true, structured: false, updated: [] as any[], progress: { phase: "transcribing", percent: 42 }, configured: true, cancelled: false, paused: false, fail: false, finish: null as null | (() => void), requests: [] as any[], lastFilename: "", saved: "", recording: "", recordingSaved: false, model: "/local/ggml-small.bin", created: [] as any[], saveFail: false };
    const research = { local: false, installed: false, installedQwen35: false, installedQwen35Large: false, localRequests: [] as any[], modelActions: [] as string[], content: "A useful **research answer** with [a source](https://example.com/evidence).", truncated: false, connected: false, requests: [] as any[], fail: false, paused: false, finish: null as null | (() => void) };
    let id = 0;
    const callbacks: Record<number, (event: unknown) => void> = {};
    const events: Record<string, number[]> = {};
    const folder = { path: "/test/Fieldnotes", name: "Fieldnotes" };
    const secondFolder = { path: "/test/Projects", name: "Projects" };
    let activeFolder: typeof folder | null = folder;
    let folders = [folder];
    let finderFiles: { id: string; path: string }[] = [];
    let finderSeeded = false;
    const disk = (root: string) => root === secondFolder.path ? secondFiles : root.startsWith("/test/libraries/") ? (libraryFiles[root] ??= { "README.md": "# Project overview", "Links.md": "# Links" }) : files;
    const read = (path: string, root = folder.path) => {
      const source = disk(root);
      if (!(path in source)) throw new Error("File not found");
      return { path, content: source[path], revision: source[path] };
    };
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: "main" },
          currentWebview: { label: "main" },
        },
        transformCallback: (cb: (event: unknown) => void) => {
          callbacks[++id] = cb;
          return id;
        },
        unregisterCallback: (n: number) => {
          delete callbacks[n];
        },
        invoke: async (
          command: string,
          args: Record<string, string | number> = {},
        ) => {
          if (command === "system_memory") return { ...memory };
          if (command === "plugin:window|is_fullscreen") return fullscreen.active;
          if (command === "plugin:window|set_fullscreen") {
            if (fullscreen.fail) throw "Fullscreen unavailable";
            if (args.value && fullscreen.delay) await new Promise<void>((resolve) => { fullscreen.finish = resolve; });
            fullscreen.active = !!args.value;
            fullscreen.calls.push(fullscreen.active);
            return;
          }
          if (command.startsWith("remarkable_")) {
            remarkable.calls.push(command + (args.id ? `:${args.id}` : "") + (command === "remarkable_preview" ? `:${args.page}` : ""));
            if (command === "remarkable_status") return remarkable.connected;
            if (command === "remarkable_pair") {
              if (args.code !== "abcdefgh") throw "Invalid pairing code";
              remarkable.connected = true; return;
            }
            if (command === "remarkable_disconnect") { remarkable.connected = false; return; }
            if (command === "remarkable_list") {
              if (remarkable.pauseList) {
                const channel = args.onProgress as any;
                callbacks[channel.id]({ index: 0, message: { items: structuredClone(remarkable.items.slice(0, 4)), loaded: 4, total: 6 } });
                await new Promise<void>((resolve) => { remarkable.finishList = resolve; });
                callbacks[channel.id]({ index: 1, end: true });
                if (remarkable.failAfterProgress) throw "Scan interrupted";
              }
              if (remarkable.failList) throw "Could not reach reMarkable Cloud. Check your internet connection.";
              return { items: structuredClone(remarkable.items), warnings: [] };
            }
            if (command === "remarkable_detail") {
              if (remarkable.failDetail) throw "Document details unavailable";
              const count = args.id === "note" ? 4 : 2;
              return { fileType: remarkable.fileType, pageCount: count, orientation: "portrait", pages: Array.from({ length: count }, (_, index) => `page-${index}`) };
            }
            if (command === "remarkable_preview") {
              if (args.id === remarkable.slowId) await new Promise<void>((resolve) => { remarkable.finishPreview = resolve; });
              if (remarkable.failPreview) throw "Preview unavailable";
              if (args.page === null) return { mime: remarkable.fileType === "epub" ? "application/epub+zip" : "application/pdf", data: remarkable.pdfData };
              return { mime: "application/x-remarkable", data: remarkable.pageData[Number(args.page)] };
            }
          }
          if (command === "web_search_connected") return !!localStorage.getItem("test-tavily-key");
          if (command === "web_search_save_key") { if (!String(args.apiKey).startsWith("tvly-")) throw "Enter a valid Tavily API key (it usually starts with tvly-)."; localStorage.setItem("test-tavily-key", "saved"); return; }
          if (command === "web_search_remove_key") { localStorage.removeItem("test-tavily-key"); return; }
          if (command === "web_search_usage") return { month: "2026-11", count: Number(localStorage.getItem("test-tavily-count") ?? 0), limit: 1000 };
          if (command === "web_search") {
            (window as any).__test.webQueries = [...((window as any).__test.webQueries ?? []), args.query];
            const count = Number(localStorage.getItem("test-tavily-count") ?? 0) + 1;
            localStorage.setItem("test-tavily-count", String(count));
            return { usage: { month: "2026-11", count, limit: 1000 }, answer: `About ${args.query}.`, results: [
              { title: "First source", url: "https://example.com/first", excerpt: "The first excerpt." },
              { title: "Second source", url: "https://example.org/second", excerpt: "The second excerpt." },
            ] };
          }
          if (command === "google_search_connected") return false;
          if (command === "google_search_save_key") return;
          if (command === "google_search") {
            (window as any).__test.searchRequest = args;
            return [
              { title: "Source page", url: "https://example.com/article", excerpt: "A useful search snippet" },
              { title: "Invalid link", url: "javascript:alert(1)", excerpt: "" },
            ];
          }
          if (command === "transcription_config") return { whisper: "/local/whisper-cli", ffmpeg: "/local/ffmpeg", model: transcription.configured ? transcription.model : "" };
          if (command === "transcription_capabilities") return { speakers: transcription.speakersAvailable };
          if (command === "transcription_progress") return transcription.progress;
          if (command === "transcription_models") return ["/local/ggml-small.bin", "/local/ggml-large-v3.bin"];
          if (command === "transcription_select_model") { transcription.model = String(args.model); return { whisper: "/local/whisper-cli", ffmpeg: "/local/ffmpeg", model: transcription.model }; }
          if (command === "transcription_create_note") {
            if (transcription.saveFail) throw "The destination folder is unavailable.";
            transcription.created.push(args);
            const source = disk(String(args.folder));
            const prefix = args.directory ? `${args.directory}/` : "";
            let path = `${prefix}${args.filename}`; let number = 1;
            while (path in source) path = `${prefix}${String(args.filename).replace(/\.md$/, "")}-${++number}.md`;
            source[path] = String(args.markdown);
            return { path, content: args.markdown, revision: args.markdown };
          }
          if (command === "transcription_update_note") {
            const source = disk(String(args.folder)); const path = String(args.path);
            if (source[path] !== args.revision) throw "CONFLICT: This note changed while saving.";
            transcription.updated.push(args); source[path] = String(args.markdown);
            return { path, content: args.markdown, revision: args.markdown };
          }
          if (command === "transcription_choose") { if (args.kind === "model") transcription.configured = true; return args.kind === "audio" ? transcription.audio : "/local/ggml-small.bin"; }
          if (command === "transcription_recording") { transcription.recording = String(args.data); return "/temp/microphone.webm"; }
          if (command === "transcription_save_recording") { transcription.recordingSaved = true; return "/saved/recording.webm"; }
          if (command === "transcription_start") {
            transcription.requests.push(args); transcription.cancelled = false;
            if (transcription.paused) await new Promise<void>((resolve) => { transcription.finish = resolve; });
            if (transcription.cancelled) throw "Transcription cancelled.";
            if (transcription.fail) throw "whisper.cpp failed: invalid model";
            return { text: "Dit is een lokaal transcript.", speakerCount: transcription.structured ? 2 : 0, warnings: transcription.structured ? ["Speaker labels are estimates."] : [], segments: transcription.structured ? [
              { startMs: 3000, endMs: 6000, text: "Dit is een lokaal transcript.", speaker: 1, overlap: false },
              { startMs: 6200, endMs: 9000, text: "De planning is duidelijk.", speaker: 2, overlap: false },
            ] : [] };
          }
          if (command === "transcription_cancel") { transcription.cancelled = true; transcription.finish?.(); return; }
          if (command === "transcription_save") { transcription.saveLocation = { folder: args.folder, directory: args.directory }; transcription.saved = String(args.markdown); transcription.lastFilename = String(args.filename); return `/saved/${args.filename}`; }
          if (command === "network_mode") { research.local = localStorage.getItem("test-local-qwen") === "true"; return research.local; }
          if (command === "set_network_mode") { research.local = Boolean(args.local); return; }
          if (command === "local_ai_models") return [
            { id: "qwen3.5-4b", name: "Qwen3.5 4B · Recommended", bytes: 3032091584, memory: "Tested on a Mac with 16 GB", installed: research.installedQwen35, runtime: true, contextSizes: [16384, 32768] },
            { id: "qwen3.5-9b", name: "Qwen3.5 9B · Larger", bytes: 6169341984, memory: "Tested on a Mac with 16 GB", installed: research.installedQwen35Large, runtime: true, contextSizes: [16384, 32768] },
            { id: "qwen3-4b", name: "Qwen3 4B · Compact", bytes: 2497280256, memory: "16 GB recommended", installed: research.installed, runtime: true, contextSizes: [8192] },
          ];
          if (["local_ai_download", "local_ai_import", "local_ai_remove"].includes(command)) {
            research.modelActions.push(command);
            const installed = command !== "local_ai_remove";
            if (args.id === "qwen3.5-4b") research.installedQwen35 = installed;
            else if (args.id === "qwen3.5-9b") research.installedQwen35Large = installed;
            else research.installed = installed;
            return true;
          }
          if (command === "local_ai_progress") return { phase: "generating", content: "Lokaal concept", received: 0, total: 0 };
          if (command === "local_ai_cancel") { research.finish?.(); return; }
          if (command === "local_ai_ask") {
            research.localRequests.push(args);
            if (research.paused) await new Promise<void>((resolve) => { research.finish = resolve; });
            if (research.fail) throw "This note is too long for the local context. Nothing was truncated or sent to the cloud.";
            return { content: "Een lokaal Qwen-antwoord.", model: args.id, truncated: research.truncated };
          }
          if (command === "research_connected") return research.connected;
          if (command === "research_connect") { research.connected = true; return; }
          if (command === "research_disconnect") { research.connected = false; return; }
          if (command === "research_models") return [{ id: "test/research:free", name: "Research Free" }];
          if (command === "research_ask") {
            research.requests.push(args);
            if (research.paused) await new Promise<void>((resolve) => { research.finish = resolve; });
            if (research.fail) throw "The free model's request limit was reached.";
            return { content: research.content, model: "test/research:free", truncated: research.truncated };
          }
          if (command === "save_office_export") { (window as any).__test.exportedOffice = args; return `/test/${args.filename}`; }
          if (command === "save_pdf") { (window as any).__test.exportedPdf = args; return `/test/${args.filename}`; }
          if (command === "update_platform") return "darwin-aarch64";
          if (command === "open_web_link") { (window as any).__test.openedWebLink = args.url; return; }
          if (command === "open_release_page") { (window as any).__test.openedReleasePage = args.page; (window as any).__test.openedReleaseVersion = args.version; return; }
          if (["list_notes", "list_project_notes", "list_known_notes"].includes(command)) {
            scans.lists++;
            if (scans.paused) await new Promise<void>((resolve) => scans.releases.push(resolve));
          }
          if (["read_note", "read_project_note", "read_known_note"].includes(command)) scans.reads++;
          const path = String(args.path || "");
          const root = String(args.folder || activeFolder?.path || folder.path);
          const source = disk(root);
          if (command === "pending_finder_files") {
            if (!finderSeeded) {
              finderFiles.unshift(...JSON.parse(localStorage.getItem("test-finder-files") || "[]"));
              finderSeeded = true;
            }
            return finderFiles;
          }
          if (command === "open_finder_file") {
            const request = finderFiles.find((request) => request.id === args.id);
            if (!request) throw "File-open request expired";
            finderFiles = finderFiles.filter((request) => request.id !== args.id);
            const note = read(request.path, secondFolder.path);
            activeFolder = secondFolder;
            if (!folders.some((item) => item.path === secondFolder.path)) folders.push(secondFolder);
            return { folder: secondFolder, note };
          }
          if (command === "document_action") {
            if (args.action === "reveal" || args.action === "reveal-folder") return path;
            if (args.action === "rename-folder") {
              const next = path.split("/").slice(0, -1).concat(String(args.name)).join("/");
              if (Object.keys(source).some((key) => key.startsWith(`${next}/`))) throw "A file or folder with this name already exists.";
              for (const key of Object.keys(source).filter((key) => key.startsWith(`${path}/`))) { source[next + key.slice(path.length)] = source[key]; delete source[key]; }
              return next;
            }
            if (args.action === "trash-folder") {
              const files = Object.fromEntries(Object.entries(source).filter(([key]) => key.startsWith(`${path}/`)));
              Object.keys(files).forEach((key) => delete source[key]);
              (window as any).__test.trashed = { root, path, files }; return "trash-token";
            }
            if (args.action === "restore" && (window as any).__test.trashed?.files) { const item = (window as any).__test.trashed; Object.assign(disk(item.root), item.files); return item.path; }
            if (args.action === "rename") {
              const next = path.split("/").slice(0, -1).concat(String(args.name)).join("/");
              if (next in source) throw "Name already exists";
              source[next] = source[path]; delete source[path]; return next;
            }
            if (args.action === "trash") { (window as any).__test.trashed = { root, path, content: source[path] }; delete source[path]; return "trash-token"; }
            if (args.action === "restore") { const item = (window as any).__test.trashed; disk(item.root)[item.path] = item.content; return item.path; }
          }

          if (command === "list_libraries") return { ...libraries, legacyProjects: projects.projects.length, libraries: libraries.libraries.map((library: any) => ({ ...library, available: !unavailable.has(library.path) })) };
          if (command === "choose_library") {
            if (cancelLibraryPicker) { cancelLibraryPicker = false; return false; }
            const name = args.name ? String(args.name) : null;
            const path = name ? `/test/libraries/${name}` : nextLibrary;
            if (!path) return false;
            if (name && libraryProjects[path]) throw "That folder already exists";
            if (name) themeFolders.add(path);
            if (name) libraryProjects[path] = { active: null, projects: [], library: path, revision: "0", name };
            if (!libraryProjects[path]) throw "Choose a NotesDive library";
            if (!libraries.libraries.some((library: any) => library.path === path)) libraries.libraries.push({ path, name: libraryProjects[path].name, available: true });
            libraries.active = path; persistLibraries(); return true;
          }
          if (command === "switch_library") {
            if (unavailable.has(path)) throw "Library unavailable";
            libraries.active = args.path || null; persistLibraries(); return;
          }
          if (command === "forget_library") {
            libraries.libraries = libraries.libraries.filter((library: any) => library.path !== path);
            if (libraries.active === path) libraries.active = null;
            persistLibraries(); return;
          }
          if (command === "load_projects") {
            if (localStorage.getItem("test-slow-projects")) await new Promise((resolve) => setTimeout(resolve, 250));
            if (unavailable.has(libraries.active)) throw "Library unavailable. Open it again at its current location.";
            return structuredClone(currentProjects());
          }
          if (command === "save_projects") {
            const incoming = structuredClone(args.config) as any;
            if ((incoming.library ?? null) !== libraries.active || incoming.revision !== currentProjects().revision) throw "Project metadata changed on disk. Reload Projects before saving.";
            if (libraries.active) {
              const old = currentProjects();
              for (const project of incoming.projects) {
                if (!old.projects.some((p: any) => p.id === project.id)) provision({ library: libraries.active, projects: [project] });
              }
              libraryProjects[libraries.active] = { ...incoming, name: old.name, revision: String(Number(old.revision) + 1) };
              persistLibraries(); return structuredClone(currentProjects());
            }
            projects = incoming;
            localStorage.setItem("test-projects", JSON.stringify(projects));
            return projects;
          }
          if (command === "import_legacy_projects") {
            const config = currentProjects();
            for (const project of projects.projects) if (!config.projects.some((p: any) => p.id === project.id)) config.projects.push(structuredClone(project));
            provision(config); config.revision = String(Number(config.revision) + 1); persistLibraries(); return config;
          }
          if (["list_project_notes", "read_project_note"].includes(command) && (args.library ?? null) !== libraries.active) throw "The library changed";
          if (command === "choose_project_folder") { if (!folders.some((item) => item.path === secondFolder.path)) folders.push(secondFolder); return secondFolder; }
          if (["list_project_notes", "read_project_note", "list_known_notes", "read_known_note", "switch_workspace"].includes(command) && unavailable.has(command === "switch_workspace" ? path : root)) throw "Folder unavailable";
          if (command === "restore_workspace")
            return activeFolder;
          if (command === "choose_workspace") {
            if (cancelFolderPicker) { cancelFolderPicker = false; return null; }
            activeFolder = folder;
            folders = [folder, ...folders.filter((item) => item.path !== folder.path)];
            return folder;
          }
          if (command === "list_workspaces") return folders;
          if (command === "switch_workspace") {
            activeFolder = folders.find((item) => item.path === path) ?? { path, name: path.split("/").pop()! };
            folders = [activeFolder, ...folders.filter((item) => item.path !== activeFolder?.path)];
            return activeFolder;
          }
          if (command === "forget_workspace") {
            folders = folders.filter((item) => item.path !== path);
            if (activeFolder?.path === path) activeFolder = null;
            return folders;
          }
          if (command === "list_notes" || command === "list_project_notes" || command === "list_known_notes")
            return {
              directories: directories[root] ?? [],
              entries: Object.keys(source)
                .filter((p) =>
                  (p + (/\.(md|markdown)$/i.test(p) ? source[p] : ""))
                    .toLowerCase()
                    .includes(String(args.query).toLowerCase()),
                )
                .map((p) => ({
                  path: p,
                  name: p.split("/").pop(),
                  modified: dates[p] ?? 0,
                  snippet: String(args.query) && /\.(md|markdown)$/i.test(p)
                    ? source[p]
                        .split("\n")
                        .find((l) =>
                          l
                            .toLowerCase()
                            .includes(String(args.query).toLowerCase()),
                        )
                    : null,
                })),
              warnings: [],
            };
          if (command === "read_note" || command === "read_project_note" || command === "read_known_note") {
            if (((window as any).__test.cloudOnly ?? []).includes(`${root}/${path}`)) throw "This file is stored in the cloud. Download it in Finder to include its contents.";
            return read(path, root);
          }
          if (command === "download_cloud_files") {
            const wanted = (args.paths as unknown as string[]).map((item) => `${root}/${item}`);
            (window as any).__test.cloudOnly = ((window as any).__test.cloudOnly ?? []).filter((item: string) => !wanted.includes(item));
            return { downloaded: wanted.length, failed: [] };
          }
          if (command === "save_clipboard_image") {
            if (failSave) throw "Disk is read-only";
            const imagePath = "image-test.png";
            const parent = String(args.notePath).split("/").slice(0, -1).join("/");
            source[(parent ? parent + "/" : "") + imagePath] = atob(String(args.data));
            return imagePath;
          }
          if (command === "library_themes") {
            const library = String(args.library);
            if (library !== libraries.active) throw "Library changed";
            if (args.create) themeFolders.add(library);
            const themes = Object.keys(libraryFiles[library] || {}).filter((path) => /^themes\/[a-z\d_-]+\.css$/i.test(path)).map((path) => path.slice(7, -4)).sort();
            return { path: `${library}/themes`, exists: themeFolders.has(library), themes };
          }
          if (command === "read_library_marp_theme") {
            const css = libraryFiles[String(args.library)]?.[`themes/${args.name}.css`];
            if (args.library !== libraries.active) throw "Library changed";
            if (!css) throw `Theme file not found: themes/${args.name}.css`;
            return css;
          }
          if (command === "read_library_marp_image") {
            const image = libraryFiles[String(args.library)]?.[path];
            if (!image || args.library !== libraries.active || !path.startsWith("themes/")) throw "Theme image not found";
            return { path, mime: /\.svg$/i.test(path) ? "image/svg+xml" : /\.png$/i.test(path) ? "image/png" : "image/jpeg", data: btoa(image) };
          }
          if (command === "read_marp_theme") {
            if (!(path in source)) throw `Theme file not found: ${path}`;
            return source[path];
          }
          if (command === "read_asset") {
            if (!(path in source)) throw "File not found";
            const mime = /\.epub$/i.test(path) ? "application/epub+zip" : /\.pdf$/i.test(path) ? "application/pdf" : /\.svg$/i.test(path) ? "image/svg+xml" : /\.png$/i.test(path) ? "image/png" : /\.html?$/i.test(path) ? "text/html" : /\.docx$/i.test(path) ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : /\.pptx$/i.test(path) ? "application/vnd.openxmlformats-officedocument.presentationml.presentation" : /\.txt$/i.test(path) ? "text/plain" : "image/jpeg";
            return { path, mime, data: btoa(source[path]) };
          }
          if (command === "save_note") {
            if (failSave) throw "Disk is read-only";
            if (args.revision !== source[path])
              throw "CONFLICT: Changed outside NotesDive";
            source[path] = String(args.content);
            return read(path, root);
          }
          if (command === "create_note") {
            if (path in source) throw "File already exists";
            source[path] = String(args.content);
            return read(path, root);
          }
          if (command === "plugin:event|listen") {
            (events[String(args.event)] ??= []).push(Number(args.handler));
            return ++id;
          }
          return null;
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __test: {
        memory,
        transcription,
        research,
        directories,
        scans,
        fullscreen,
        cancelFolderPicker: () => { cancelFolderPicker = true; },
        addFolder: () => { if (!folders.some((item) => item.path === secondFolder.path)) folders.push(secondFolder); },
        clearFolders: () => { folders = []; activeFolder = null; },
        remarkable,
        files,
        secondFiles,
        libraryFiles,
        themeFolders,
        unavailable,
        pickLibrary: (path: string) => { nextLibrary = path; },
        cancelLibraryPicker: () => { cancelLibraryPicker = true; },
        setLegacy: () => {
          projects = { active: "legacy-project", library: null, revision: "legacy", projects: [{ id: "legacy-project", name: "Older work", description: "Original setup", color: "sage", pinned: false, archived: false, folders: [folder.path], defaultFolder: folder.path }] };
          localStorage.setItem("test-projects", JSON.stringify(projects));
        },
        changeProjectMetadata: () => { const config = currentProjects(); config.projects[0].name = "Changed on disk"; config.revision = String(Number(config.revision) + 1); persistLibraries(); },
        failSave: (value: boolean) => { failSave = value; },
        finderOpen: (path: string) => {
          finderFiles.push({ id: `finder-${++id}`, path });
          (events["finder-files-ready"] || []).forEach((n) => callbacks[n]?.({ event: "finder-files-ready", id: n, payload: null }));
        },
        dates,
        external: (path: string, content: string) => {
          files[path] = content;
          (events["todo-changed"] || []).forEach((n) =>
            callbacks[n]?.({
              event: "todo-changed",
              id: n,
              payload: {
                folder: activeFolder?.path ?? folder.path,
                paths: [`${activeFolder?.path ?? folder.path}/${path}`],
              },
            }),
          );
          (events["notes-changed"] || []).forEach((n) =>
            callbacks[n]?.({
              event: "notes-changed",
              id: n,
              payload: activeFolder?.path ?? folder.path,
            }),
          );
        },
      },
    });
  }, rmFixture);
});

test("Home keeps folder shortcuts in Settings without deleting notes", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => (window as any).__test.addFolder());
  await addNotesFolder(page);
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(page.getByRole("region", { name: "Home", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "App settings", exact: true }).click();
  const folders = page.getByRole("region", { name: "Notes folders" });
  await expect(folders.getByRole("button", { name: /Projects \/test\/Projects/ })).toBeVisible();
  await folders.getByRole("button", { name: /Projects \/test\/Projects/ }).click();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(page.getByRole("region", { name: "Continue" })).toContainText("Research");
  await page.getByRole("button", { name: "App settings", exact: true }).click();
  await folders.getByRole("button", { name: "Remove Fieldnotes from NotesDive" }).click();
  await expect(folders.getByRole("button", { name: "Remove Fieldnotes from NotesDive" })).toHaveCount(0);
  await folders.getByRole("button", { name: "Remove Projects from NotesDive" }).click();
  await expect(folders.getByRole("button", { name: "Remove Projects from NotesDive" })).toHaveCount(0);
  await folders.getByRole("button", { name: "Add folder" }).click();
  await expect(folders.getByRole("button", { name: "Remove Fieldnotes from NotesDive" })).toBeVisible();
  expect(await page.evaluate(() => Object.keys((window as any).__test.files).length)).toBe(3);
});

function samplePdf(pageCount = 1) {
  const stream = "BT /F1 22 Tf 72 700 Td (NotesDive PDF) Tj ET\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${index === 0 ? 3 : index + 5} 0 R`).join(" ")}] /Count ${pageCount} >>`,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  for (let index = 1; index < pageCount; index++) {
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 800 600] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>");
  }
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const start = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return pdf;
}

test("PPTX and PDF present fullscreen and restore the current page", async ({ page }, testInfo) => {
  const deck = createPresentation();
  for (const title of ["First", "Second", "Third"]) {
    addSlideTextBox(addBlankSlide(deck), { x: inches(1), y: inches(1), w: inches(8), h: inches(1), text: title });
  }
  await page.goto("/");
  await page.evaluate(({ pptx, pdf }) => {
    const app = (window as any).__test;
    app.external("Present.pptx", atob(pptx));
    app.external("Present.pdf", pdf);
  }, { pptx: Buffer.from(await savePresentation(deck)).toString("base64"), pdf: samplePdf(2) });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Present.pptx", exact: true }).click();
  const start = page.getByRole("button", { name: "Start presentation", exact: true });
  await expect(start).toBeEnabled();
  await page.getByRole("button", { name: "Next slide", exact: true }).click();
  await page.getByRole("button", { name: "Show slide grid" }).click();
  await start.click();
  const presentation = page.getByRole("dialog", { name: "Presentation", exact: true });
  await expect(presentation.getByRole("img", { name: "Slide 2", exact: true })).toBeVisible();
  await page.keyboard.press("Space");
  await expect(presentation.getByRole("img", { name: "Slide 3", exact: true })).toBeVisible();
  await expect(presentation.getByRole("button", { name: "Next slide" })).toBeDisabled();
  await page.keyboard.press("Home");
  await expect(presentation.getByRole("button", { name: "Previous slide" })).toBeDisabled();
  await page.keyboard.press("PageDown");
  await page.screenshot({ path: `test-results/pptx-fullscreen-${testInfo.project.name}.png` });
  await page.keyboard.press("Escape");
  await expect(presentation).toHaveCount(0);
  await expect(page.getByText("Slide 2 of 3")).toBeVisible();
  await expect(start).toBeFocused();
  await expect.poll(() => page.evaluate(() => (window as any).__test.fullscreen.calls)).toEqual([true, false]);

  await page.getByRole("button", { name: "Present.pdf", exact: true }).click();
  await expect(start).toBeEnabled();
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await start.click();
  const canvas = presentation.getByLabel("PDF page 1", { exact: true });
  await expect(canvas).toBeVisible();
  await expect.poll(() => canvas.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return box.height > 0 && box.x >= -1 && box.y >= -1 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1;
  })).toBe(true);
  await page.setViewportSize({ width: 900, height: 600 });
  await expect.poll(() => canvas.evaluate((element) => Math.round(element.getBoundingClientRect().height))).toBe(600);
  await page.keyboard.press("PageDown");
  const secondPage = presentation.getByLabel("PDF page 2", { exact: true });
  await expect(secondPage).toBeVisible();
  await expect.poll(() => secondPage.evaluate((element) => Math.round(element.getBoundingClientRect().width))).toBe(800);
  await expect(presentation.getByRole("button", { name: "Next slide" })).toBeDisabled();
  await page.screenshot({ path: `test-results/pdf-fullscreen-${testInfo.project.name}.png` });
  await page.keyboard.press("Shift+Tab");
  await expect(presentation.getByRole("button", { name: "Exit presentation" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(presentation).toHaveCount(0);
  await expect(start).toBeFocused();
  await expect(page.getByText("Page 2 of 2", { exact: true })).toBeVisible();
  await expect(page.getByText("125%", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__test.fullscreen.calls)).toEqual([true, false, true, false]);
  await page.evaluate(() => { (window as any).__test.fullscreen.fail = true; });
  await start.click();
  await expect(page.getByRole("alert")).toContainText("Could not start fullscreen presentation");
  await expect(presentation).toHaveCount(0);
  expect(await page.locator("#root").evaluate((element) => (element as HTMLElement).inert)).toBe(false);
});

test("views a local PDF, SVG and PNG without adding them to Todos", async ({ page }) => {
  await page.goto("/");
  await page.evaluate((pdf) => {
    const app = (window as any).__test;
    app.external("sample.pdf", pdf);
    app.external("diagram.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"><rect width="100" height="60" fill="#366754"/></svg>');
    app.external("pixel.png", atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XZD8AAAAASUVORK5CYII="));
    const canvas = document.createElement("canvas");
    canvas.width = 10;
    canvas.height = 10;
    canvas.getContext("2d")!.fillRect(0, 0, 10, 10);
    app.external("photo.jpg", atob(canvas.toDataURL("image/jpeg").split(",")[1]));
  }, samplePdf());
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "diagram.svg", exact: true }).click();
  await expect(page.getByRole("img", { name: "diagram.svg", exact: true })).toBeVisible();
  await expect.poll(() => page.getByRole("img", { name: "diagram.svg", exact: true }).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "pixel.png", exact: true }).click();
  await expect.poll(() => page.getByRole("img", { name: "pixel.png", exact: true }).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "photo.jpg", exact: true }).click();
  await expect.poll(() => page.getByRole("img", { name: "photo.jpg", exact: true }).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "sample.pdf", exact: true }).click();
  await expect(page.getByText("Page 1 of 1")).toBeVisible();
  await expect.poll(() => page.locator('canvas[aria-label="PDF page 1"]').evaluate((canvas: HTMLCanvasElement) => canvas.width)).toBeGreaterThan(0);
  await page.screenshot({ path: "test-results/pdf-viewer.png" });
  await goGlobal(page, "All tasks");
  await expect(page.locator(".todo-page .heading-count")).toHaveAttribute("title", "3 source documents checked");
});

test("HTML links open sibling documents, browser URLs and page anchors without running document scripts", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const policy = document.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content = "script-src 'self'";
    document.head.append(policy);
    const app = (window as any).__test;
    app.external("Demo/index.html", `<base href="https://wrong.invalid/"><meta http-equiv="refresh" content="0;url=https://wrong.invalid/">
      <h1>Curriculum</h1><a href="Year%202.html#details" target="_blank"><span>Year 2</span></a>
      <a href="#bottom">Jump down</a><a href="https://example.com/curriculum">Website</a>
      <a href="../../outside.html">Outside root</a><a href="missing.html">Missing document</a>
      <a href="javascript:parent.document.body.dataset.htmlScript='ran'">Unsafe link</a>
      <script>parent.document.body.dataset.htmlScript='ran'</script>
      <img src="https://wrong.invalid/tracker" onerror="parent.document.body.dataset.htmlScript='ran'">
      <div style="height:1500px"></div><h2 id="bottom">Bottom section</h2>`);
    app.external("Demo/Year 2.html", '<h1>Second year</h1><a href="../Planning.md">Planning</a><div style="height:1500px"></div><h2 id="details">Year details</h2>');
    app.external("Planning.md", '# Linked planning');
  });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "index.html", exact: true }).click();
  const html = page.frameLocator('iframe[title="HTML document"]');
  await expect(html.getByRole("heading", { name: "Curriculum" })).toBeVisible();
  await html.getByRole("link", { name: "Website", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.openedWebLink)).toBe("https://example.com/curriculum");
  await html.getByRole("link", { name: "Outside root" }).click();
  await expect(page.getByRole("alert")).toContainText("supported document");
  await html.getByRole("link", { name: "Unsafe link" }).click();
  expect(await page.locator("body").getAttribute("data-html-script")).toBeNull();
  await html.getByRole("link", { name: "Jump down" }).click();
  await expect(html.getByRole("heading", { name: "Bottom section" })).toBeInViewport();
  await html.getByRole("link", { name: "Year 2", exact: true }).click();
  await expect(html.getByRole("heading", { name: "Year details" })).toBeInViewport();
  await expect(page.locator(".notes-reader-path")).toHaveText("Demo/Year 2.html");
  await html.getByRole("link", { name: "Planning", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText("Linked planning");
  await page.getByRole("button", { name: "index.html", exact: true }).click();
  await html.getByRole("link", { name: "Missing document" }).click();
  await expect(page.getByRole("alert")).toContainText("File not found");
});

test("views isolated HTML, Word and PowerPoint files", async ({ page }, testInfo) => {
  let remoteRequests = 0;
  await page.route("https://pdf-tracker.invalid/**", (route) => { remoteRequests++; return route.abort(); });
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file("_rels/.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file("word/document.xml", '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word preview works</w:t></w:r></w:p></w:body></w:document>');
  const headers = ["Organisatie / juridische entiteit", "Subsidiecategorie", "Status en bewijs", "Mkb-status bevestigd?", "Case(s)", "Inhoudelijke subcategorie", "Bijdrage en looptijd"];
  const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  zip.file("word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word preview works</w:t></w:r></w:p><w:tbl><w:tr>${headers.map(cell).join("")}</w:tr><w:tr>${["Summa", "Kernpartner genoemd in juninotitie", "Actuele registratie te controleren", "Niet van toepassing op kennisinstellingsrol", "[Invullen]", "Onderwijs / uitvoering", "[Invullen]"].map(cell).join("")}</w:tr></w:tbl></w:body></w:document>`);
  const docx = await zip.generateAsync({ type: "uint8array" });
  const presentation = createPresentation();
  const slide = addBlankSlide(presentation);
  addSlideTextBox(slide, { x: inches(1), y: inches(1), w: inches(8), h: inches(1), text: "PowerPoint preview works" });
  const pptx = await savePresentation(presentation);
  await page.goto("/");
  await page.evaluate(({ docx, pptx }) => {
    const app = (window as any).__test;
    app.external("unsafe.html", '<h1>HTML preview works</h1><script>parent.document.body.dataset.htmlScript="ran"</script><img src="https://pdf-tracker.invalid/image.png" onerror="parent.document.body.dataset.htmlScript=\'ran\'">');
    app.external("example.docx", atob(docx));
    app.external("example.pptx", atob(pptx));
  }, { docx: Buffer.from(docx).toString("base64"), pptx: Buffer.from(pptx).toString("base64") });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "unsafe.html", exact: true }).click();
  await expect(page.frameLocator('iframe[title="HTML document"]').getByText("HTML preview works")).toBeVisible();
  expect(await page.locator("body").getAttribute("data-html-script")).toBeNull();
  await page.locator(".notes-reader-header").getByRole("button", { name: "Export PDF", exact: true }).click();
  const htmlPdf = await exportedPdf(page);
  expect(htmlPdf.pages[0].text).toContain("HTML preview works");
  expect(htmlPdf.pages[0].text).not.toContain("Refresh file");
  expect(remoteRequests).toBe(0);
  expect(await page.locator("body").getAttribute("data-html-script")).toBeNull();
  await page.evaluate(() => { (window as any).__test.exportedPdf = null; });
  await page.getByRole("button", { name: "example.docx", exact: true }).click();
  await expect(page.frameLocator('iframe[title="Word document"]').getByText("Word preview works")).toBeVisible();
  const word = page.frameLocator('iframe[title="Word document"]');
  await expect(word.getByRole("cell", { name: "Case(s)", exact: true })).toHaveCSS("overflow-wrap", "normal");
  const tableRegion = word.getByRole("region", { name: /Document table/ });
  await expect(tableRegion).toHaveAttribute("tabindex", "0");
  expect(await tableRegion.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  const caseCell = word.getByRole("cell", { name: "Case(s)", exact: true });
  expect(await caseCell.evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThan(60);
  await page.getByRole("button", { name: "Export PDF", exact: true }).click();
  const generated = await exportedPdf(page);
  expect(generated.filename).toMatch(/^example_\d{8}\.pdf$/);
  expect(generated.pages[0].width).toBeCloseTo(841.89, 1);
  expect(generated.pages[0].text).toContain("Subsidiecategorie");
  expect(generated.pages[0].text).toContain("Case(s)");
  await writeFile(testInfo.outputPath("generated-word.pdf"), Buffer.from(generated.data, "base64"));


  await page.getByRole("button", { name: "example.pptx", exact: true }).click();
  await expect(page.getByText("Slide 1 of 1")).toBeVisible();
  await expect.poll(() => page.getByRole("img", { name: "Slide 1" }).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Show slide grid" }).click();
  await expect(page.getByRole("button", { name: "Open slide 1" })).toBeVisible();
});

test("views TXT as literal read-only text with spacing intact", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => (window as any).__test.external("sample.txt", "Heading\n\tindented  words\n<script>window.evil = true</script>"));
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "sample.txt", exact: true }).click();
  const viewer = page.getByLabel("Text viewer");
  await expect(viewer.locator("pre")).toHaveText("Heading\n\tindented  words\n<script>window.evil = true</script>");
  expect(await page.evaluate(() => (window as any).evil)).toBeUndefined();
  await expect(viewer.locator("script")).toHaveCount(0);
});

test("shows task dates, priorities and tags with due filters", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const format = (offset: number) => { const day = new Date(); day.setDate(day.getDate() + offset); return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`; };
    (window as any).__test.external("Schedule.md", `- [ ] Late report due:${format(-1)} priority:high #work\n- [ ] Today's meeting due:${format(0)} priority:low\n- [ ] Future task due:${format(2)}\n- [ ] Undated task\n`);
  });
  await goGlobal(page, "All tasks");
  await expect(page.getByText("Late report", { exact: true })).toBeVisible();
  await expect(page.locator(".task-results .todo-metadata .overdue")).toHaveCount(1);
  await expect(page.locator(".task-results").getByText("high priority", { exact: true })).toBeVisible();
  await page.getByLabel("Filter by due date").selectOption("overdue");
  await expect(page.getByText("Late report", { exact: true })).toBeVisible();
  await expect(page.getByText("Future task", { exact: true })).toHaveCount(0);
  await page.getByLabel("Filter by due date").selectOption("undated");
  await expect(page.getByText("Undated task", { exact: true })).toBeVisible();
});

test("open, edit, autosave, preview, search and create a note", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toContainText("A little room to think");
  await editor.fill("# A fresh idea\n\nSomething about the ocean.");
  await expect(page.getByRole("button", { name: "Save note" })).toContainText(
    "Unsaved",
  );
  await expect(page.getByRole("button", { name: "Save note" })).toContainText(
    "Saved",
  );
  await page.getByRole("button", { name: "Toggle preview" }).click();
  await expect(
    page
      .getByRole("region", { name: "Markdown preview" })
      .getByRole("heading", { name: "A fresh idea" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Back to notes", exact: true })
    .click();
  await page.getByRole("textbox", { name: "Search files" }).fill("ocean");
  await expect(
    page.getByRole("button", { name: "Weekend reading", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).click();
  await page
    .getByRole("button", { name: "New note", exact: true })
    .first()
    .click();
  await page.getByLabel("Note name").fill("Ideas/New thought");
  await page.getByRole("button", { name: "Create note", exact: true }).click();
  await expect(page.locator(".notes-reader-path")).toHaveText(/(^|\/)New\ thought\.md$/);
  await expect(editor).toContainText("# New thought");
  expect(errors).toEqual([]);
});

test("watcher updates clean notes and offers copy/reload on conflicts", async ({
  page,
}) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  await page.evaluate(() =>
    (
      window as unknown as {
        __test: { external: (p: string, c: string) => void };
      }
    ).__test.external("Welcome.md", "# External update"),
  );
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toContainText("External update");
  await editor.fill("# My draft");
  await page.evaluate(() =>
    (
      window as unknown as {
        __test: { external: (p: string, c: string) => void };
      }
    ).__test.external("Welcome.md", "# Another update"),
  );
  await expect(
    page.getByRole("button", { name: "Save a copy", exact: true }),
  ).toBeVisible();
  await expect(editor).toContainText("My draft");
  await page
    .getByRole("button", { name: "Back to notes", exact: true })
    .click();
  await expect(editor).toBeVisible();
  await expect(editor).toContainText("My draft");
  await page.getByRole("button", { name: "Save a copy", exact: true }).click();
  await page.getByRole("button", { name: "Save copy", exact: true }).click();
  await expect(page.locator(".notes-reader-path")).toHaveText(/(^|\/)Welcome\ \(copy\)\.md$/);
  await expect(editor).toContainText("My draft");
});

test("workspace layout and preview at desktop and minimum width", async ({
  page,
}) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  await page.screenshot({ path: "test-results/welcome.png" });
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Visual editor" }),
  ).toBeEditable();
  await page.screenshot({ path: "test-results/visual-reading.png" });
  await page.getByRole("button", { name: "Toggle preview" }).click();
  await page.screenshot({ path: "test-results/editor.png" });
  await page.setViewportSize({ width: 760, height: 520 });
  await expect(page.getByRole("button", { name: "Save note" })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: "test-results/compact.png" });
});

async function replaceFixture(
  page: import("@playwright/test").Page,
  content: string,
) {
  await page.evaluate((content) => {
    (
      window as unknown as { __test: { files: Record<string, string> } }
    ).__test.files["Welcome.md"] = content;
  }, content);
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
}
async function diskContent(page: import("@playwright/test").Page) {
  return page.evaluate(
    () =>
      (window as unknown as { __test: { files: Record<string, string> } })
        .__test.files["Welcome.md"],
  );
}

test("visual mode reads Markdown without rewriting it; source switching is lossless", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await goGlobal(page, "All files");
  const original =
    "# Read me\n\n**Bold** and *italic*.\n\n*   Original list spacing\n\n> A quote\n\n```ts\nconst answer = 42;\n```\n";
  await replaceFixture(page, original);
  const editor = page.getByRole("textbox", { name: "Visual editor" });
  await expect(editor.getByRole("heading", { name: "Read me" })).toBeVisible();
  await expect(editor.locator("strong")).toHaveText("Bold");
  await expect(editor.locator("em")).toHaveText("italic");
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Markdown editor" }),
  ).toContainText("**Bold**");
  await page.getByRole("button", { name: "Visual", exact: true }).click();
  await expect(editor).toBeVisible();
  await page.getByRole("button", { name: "Save note" }).click();
  expect(await diskContent(page)).toBe(original);
  expect(errors).toEqual([]);
});

test("visual toolbar formats text, saves Markdown and survives immediate navigation", async ({
  page,
}) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  await replaceFixture(page, "A new thought\n");
  const editor = page.getByRole("textbox", { name: "Visual editor" });
  await expect(editor).toBeEditable();
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.getByRole("button", { name: "Bold", exact: true }).click();
  await expect(editor.locator("strong")).toHaveText("A new thought");
  await page.getByRole("combobox", { name: "Text style" }).selectOption("2");
  await expect(editor.locator("h2")).toContainText("A new thought");
  await page
    .getByRole("button", { name: "Back to notes", exact: true })
    .click();
  await page
    .getByRole("button", { name: "A quieter workspace", exact: true })
    .click();
  expect(await diskContent(page)).toMatch(/## \*\*A new thought\*\*/);
  await page
    .getByRole("button", { name: "Back to notes", exact: true })
    .click();
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await expect(editor.locator("h2 strong")).toHaveText("A new thought");
});

test("tables and checkboxes stay editable and metadata, links and code survive", async ({
  page,
}) => {
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("request", (request) => {
    if (request.url().includes("tracker.example")) requests.push(request.url());
  });
  await page.goto("/");
  await goGlobal(page, "All files");
  const prefix = '---\ntitle: "Keep exactly"\ntags: [one, two]\n---\n';
  await replaceFixture(
    page,
    prefix +
      '\n# Plan\n\n- [ ] First task\n- [x] Done\n\n| Item | Status |\n| --- | --- |\n| Notes | Ready |\n\n[Reference](https://example.com)\n\n![Example](https://tracker.example/pixel)\n\n```js title="example.js"\nconst keep = true;\n```\n',
  );
  const editor = page.getByRole("textbox", { name: "Visual editor" });
  await expect(editor.locator("table")).toBeVisible();
  await expect(editor.locator(".image-placeholder")).toContainText("Example");
  await editor.getByRole("checkbox", { name: "Complete task" }).first().check();
  await expect(editor.locator(".image-placeholder")).toContainText("Example");
  const cell = editor.getByRole("cell", { name: "Ready", exact: true });
  await cell.click();
  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+ArrowRight" : "End",
  );
  await page.keyboard.type(" today");
  await expect(editor.locator(".image-placeholder")).toContainText("Example");
  await page.getByRole("button", { name: "Save note" }).click();
  const saved = await diskContent(page);
  expect(saved.startsWith(prefix)).toBe(true);
  expect(saved).toContain("[x] First task");
  expect(saved).toContain("Ready today");
  expect(saved).toContain("[Reference](https://example.com)");
  expect(saved).toContain("https://tracker.example/pixel");
  expect(saved).toContain("const keep = true;");
  expect(saved).toContain('title="example.js"');
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
  await page.screenshot({ path: "test-results/visual-editor.png" });
});

test("visual editor follows external updates and protects drafts on conflicts", async ({
  page,
}) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  await replaceFixture(page, "# Before\n\nOriginal paragraph\n");
  const editor = page.getByRole("textbox", { name: "Visual editor" });
  await expect(editor.locator("h1")).toHaveText("Before");
  await page.evaluate(() =>
    (
      window as unknown as {
        __test: { external: (p: string, c: string) => void };
      }
    ).__test.external("Welcome.md", "# After\n\nExternal paragraph\n"),
  );
  await expect(editor.locator("h1")).toHaveText("After");
  await editor.locator("p").click();
  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+ArrowRight" : "End",
  );
  await page.keyboard.type(" My draft");
  await page.evaluate(() =>
    (
      window as unknown as {
        __test: { external: (p: string, c: string) => void };
      }
    ).__test.external("Welcome.md", "# Another edit\n"),
  );
  await expect(
    page.getByRole("button", { name: "Save a copy", exact: true }),
  ).toBeVisible();
  await expect(editor).toContainText("My draft");
  expect(await diskContent(page)).toBe("# Another edit\n");
});

test("unsupported footnotes remain readable and editable in source", async ({
  page,
}) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  const original = "A note[^1]\n\n[^1]: Preserve this footnote.\n";
  await replaceFixture(page, original);
  await expect(
    page
      .getByRole("region", { name: "Editor", exact: true })
      .getByRole("status"),
  ).toContainText("footnotes");
  await page
    .getByRole("button", { name: "Edit Markdown", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Markdown editor" }),
  ).toContainText("[^1]: Preserve");
  expect(await diskContent(page)).toBe(original);
});

test("visual toolbar can insert links, tasks and tables, with undo and redo", async ({
  page,
}) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  await replaceFixture(page, "Project plan\n");
  const editor = page.getByRole("textbox", { name: "Visual editor" });
  await expect(editor).toBeEditable();
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.getByRole("button", { name: "Insert link", exact: true }).click();
  await page
    .getByLabel("Link", { exact: true })
    .fill("https://example.com/plan");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(editor.locator(".rich-link")).toHaveText("Project plan");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(editor.locator(".rich-link")).toHaveCount(0);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(editor.locator(".rich-link")).toHaveText("Project plan");
  await editor.locator(".rich-link").click();
  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+ArrowRight" : "End",
  );
  await page.keyboard.press("Enter");
  await page.keyboard.type("Next step");
  await page.getByRole("button", { name: "Task list", exact: true }).click();
  await expect(
    editor.getByRole("checkbox", { name: "Complete task" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Save note" }).click();
  expect(await diskContent(page)).toContain(
    "[Project plan](https://example.com/plan)",
  );
  expect(await diskContent(page)).toContain("[ ]");
  // Create a table in another clean document to exercise insertion and expansion.
  await page
    .getByRole("button", { name: "Back to notes", exact: true })
    .click();
  await page
    .getByRole("button", { name: "A quieter workspace", exact: true })
    .click();
  await expect(editor).toBeEditable();
  await editor.locator("p").click();
  await page.getByRole("button", { name: "Insert table", exact: true }).click();
  await expect(editor.locator("table")).toBeVisible();
  await editor.locator("th").first().click();
  const rowCount = await editor.locator("tr").count();
  await page
    .getByRole("button", { name: "Add table row", exact: true })
    .click();
  await expect(editor.locator("tr")).toHaveCount(rowCount + 1);
});

test("raw HTML stays inert and survives editing elsewhere", async ({
  page,
}) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  await replaceFixture(
    page,
    '# Safe note\n\nText <span class="example">inside HTML</span>.\n\n<script>window.__unsafe = true;</script>\n',
  );
  const editor = page.getByRole("textbox", { name: "Visual editor" });
  await expect(editor.locator("h1")).toHaveText("Safe note");
  await editor.locator("h1").click();
  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+ArrowRight" : "End",
  );
  await page.keyboard.type(" updated");
  await page.getByRole("button", { name: "Save note" }).click();
  const saved = await diskContent(page);
  expect(saved).toContain('<span class="example">');
  expect(saved).toContain("<script>window.__unsafe = true;</script>");
  expect(
    await page.evaluate(
      () => (window as unknown as { __unsafe?: boolean }).__unsafe,
    ),
  ).toBeUndefined();
});

test("Home, task aggregation, safe toggles and source navigation", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "Home", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "File folders" }),
  ).toHaveCount(0);
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.external(
      "Projects/Planning.md",
      "---\r\ntitle: Planning\r\n---\r\n\r\n# Planning\r\n\r\n- [ ] **Call** the team\r\n  - [ ] Pick a date\r\n- [X] Already done\r\n\r\n```md\r\n- [ ] Example only\r\n```\r\n",
    );
    app.external(
      "Ideas/Weekend reading.md",
      "# Weekend\n\n- [ ] Read a book\n",
    );
  });
  await goGlobal(page, "All tasks");
  await expect(
    page.getByRole("checkbox", {
      name: "Complete: Call the team",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(3);
  await expect(page.getByText("Example only", { exact: true })).toHaveCount(0);
  await page.getByRole("textbox", { name: "Search tasks" }).fill("weekend");
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await page.getByRole("textbox", { name: "Search tasks" }).fill("");
  await page
    .getByRole("checkbox", { name: "Complete: Call the team", exact: true })
    .click();
  await expect(
    page.getByRole("checkbox", {
      name: "Complete: Call the team",
      exact: true,
    }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => (window as any).__test.files["Projects/Planning.md"],
    ),
  ).toBe(
    "---\r\ntitle: Planning\r\n---\r\n\r\n# Planning\r\n\r\n- [x] **Call** the team\r\n  - [ ] Pick a date\r\n- [X] Already done\r\n\r\n```md\r\n- [ ] Example only\r\n```\r\n",
  );
  await page.getByRole("button", { name: /Completed/ }).click();
  await expect(page.getByRole("checkbox")).toHaveCount(2);
  await page
    .getByRole("checkbox", { name: "Reopen: Call the team", exact: true })
    .click();
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await page
    .getByRole("group", { name: "Task filter" })
    .getByRole("button", { name: /^All/ })
    .click();
  await expect(page.getByRole("checkbox")).toHaveCount(4);
  await page.screenshot({
    path: "test-results/todos.png",
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Read a book Line 3", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Visual editor" }),
  ).toContainText("Read a book");
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  const source = page.getByRole("textbox", { name: "Markdown editor" });
  await source.fill("# Weekend\n\n- [ ] Saved on navigation\n");
  await goGlobal(page, "All tasks");
  await expect(
    page.getByRole("checkbox", {
      name: "Complete: Saved on navigation",
      exact: true,
    }),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as any).__test.external(
      "Projects/Planning.md",
      "# Replaced\n\n- [ ] External task\n",
    ),
  );
  await expect(
    page.getByRole("checkbox", {
      name: "Complete: External task",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByText("Pick a date", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Home", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/home.png",
    animations: "disabled",
  });
});

test("task conflicts preserve external edits and refresh the index", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() =>
    (window as any).__test.external("Welcome.md", "- [ ] Original task\n"),
  );
  await goGlobal(page, "All tasks");
  const task = page.getByRole("checkbox", {
    name: "Complete: Original task",
    exact: true,
  });
  await expect(task).toBeVisible();
  // Change the file at the click, before React handles it or a background scan sees it.
  await task.evaluate((checkbox) => {
    checkbox.addEventListener("click", () => {
      (window as any).__test.files["Welcome.md"] = "- [ ] External replacement\n";
    }, { once: true });
  });
  await task.click();
  await expect(page.getByRole("alert")).toContainText("This note changed");
  await expect(
    page.getByRole("checkbox", {
      name: "Complete: External replacement",
      exact: true,
    }),
  ).toBeVisible();
  expect(await diskContent(page)).toBe("- [ ] External replacement\n");
  await page
    .getByRole("button", { name: "Refresh tasks", exact: true })
    .click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.evaluate(() => {
    delete (window as any).__test.files["Welcome.md"];
  });
  await page
    .getByRole("button", { name: "Refresh tasks", exact: true })
    .click();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(
    page.getByText("Nothing left on the list.", { exact: true }),
  ).toBeVisible();
});

test("large task collections stay bounded and can be browsed per document", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => {
    const app = (window as any).__test;
    for (let i = 1; i <= 12; i++)
      app.external(
        `Projects/Project ${String(i).padStart(2, "0")}.md`,
        Array.from(
          { length: i === 1 ? 106 : 8 },
          (_, j) => `- [ ] Task ${j + 1} for project ${i}`,
        ).join("\n"),
      );
  });
  await goGlobal(page, "All tasks");
  await expect(page.getByRole("checkbox")).toHaveCount(36);
  await page.getByRole("button", { name: "Collapse all", exact: true }).click();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await page.getByRole("button", { name: "Expand all", exact: true }).click();
  await expect(page.getByRole("checkbox")).toHaveCount(36);
  await page.screenshot({
    path: "test-results/todos-documents.png",
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "View all 106 tasks", exact: true })
    .click();
  await expect(page.getByRole("checkbox")).toHaveCount(30);
  await page
    .getByRole("button", { name: "Show more · 76 remaining", exact: true })
    .click();
  await expect(page.getByRole("checkbox")).toHaveCount(60);
  await page
    .getByRole("navigation", { name: "Task documents" })
    .getByRole("button", { name: /Project 02/ })
    .click();
  await expect(page.getByRole("checkbox")).toHaveCount(8);
  await expect(page.getByRole("checkbox").first()).toHaveAccessibleName(
    "Complete: Task 1 for project 2",
  );
  await page.getByRole("textbox", { name: "Search tasks" }).fill("Task 106");
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await page.getByRole("textbox", { name: "Search tasks" }).fill("");
  await page.setViewportSize({ width: 760, height: 520 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await expect(
    page.getByRole("navigation", { name: "Task documents" }),
  ).toBeVisible();
});


test("file trees start at roots and reset when reopened", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { (window as any).__test.files["Projects/Research/Deep/Note.md"] = "# Nested note"; });
  await goGlobal(page, "All files");
  const tree = page.getByRole("navigation", { name: "File folders" });
  const root = tree.getByRole("button", { name: "Toggle folder Fieldnotes", exact: true });
  const research = tree.getByRole("button", { name: "Toggle folder Fieldnotes/Projects", exact: true });
  const deep = tree.getByRole("button", { name: "Folder Fieldnotes/Projects/Research", exact: true });
  await expect(root).toHaveAttribute("aria-expanded", "false");
  await expect(research).toHaveCount(0);
  await expect(deep).toHaveCount(0);
  await tree.getByRole("button", { name: "Folder Fieldnotes", exact: true }).click();
  await expect(root).toHaveAttribute("aria-expanded", "true");
  await expect(tree.getByRole("button", { name: "Folder Fieldnotes", exact: true })).toHaveAttribute("aria-current", "page");
  await tree.getByRole("button", { name: "Folder Fieldnotes", exact: true }).click();
  await expect(root).toHaveAttribute("aria-expanded", "true");
  await root.click();
  await expect(research).toHaveCount(0);
  await root.click();
  await expect(research).toHaveAttribute("aria-expanded", "false");
  await expect(deep).toHaveCount(0);
  await research.click();
  await expect(deep).toBeVisible();
  await page.getByRole("button", { name: "Toggle files sidebar", exact: true }).click();
  await page.getByRole("button", { name: "Toggle files sidebar", exact: true }).click();
  await expect(root).toHaveAttribute("aria-expanded", "false");
  await expect(research).toHaveCount(0);
  await root.click();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await goGlobal(page, "All files");
  await expect(root).toHaveAttribute("aria-expanded", "false");
  await expect(research).toHaveCount(0);
  await page.evaluate(() => { (window as any).__test.external("Projects/Another/Nested/Note.md", "# New nested note"); });
  await page.getByRole("button", { name: "Refresh files", exact: true }).click();
  await expect(tree.getByRole("button", { name: "Folder Fieldnotes/Projects/Another", exact: true })).toHaveCount(0);
});

test("reMarkable trees start at roots during loading and reset when reopened", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const rm = (window as any).__test.remarkable;
    rm.connected = true; rm.pauseList = true;
    rm.items.push({ id: "archive", parent: "meetings", name: "Archive", isFolder: true, modified: null, pinned: false });
  });
  await goGlobal(page, "reMarkable");
  const tree = page.getByRole("navigation", { name: "reMarkable folders" });
  const root = tree.getByRole("button", { name: "Toggle reMarkable folder Work", exact: true });
  const meetings = tree.getByRole("button", { name: "Toggle reMarkable folder Work / Meetings", exact: true });
  const archive = tree.getByRole("button", { name: "reMarkable folder Work / Meetings / Archive", exact: true });
  await expect(root).toHaveAttribute("aria-expanded", "false");
  await expect(tree.getByRole("button", { name: "reMarkable folder Work / Meetings", exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).__test.remarkable.finishList());
  await expect(page.getByRole("button", { name: "Refresh reMarkable", exact: true })).toBeEnabled();
  await expect(meetings).toHaveCount(0);
  await root.click();
  await expect(meetings).toHaveAttribute("aria-expanded", "false");
  await expect(archive).toHaveCount(0);
  await meetings.click();
  await expect(archive).toBeVisible();
  await page.getByRole("button", { name: "Document Quick sheets", exact: true }).click();
  await page.getByRole("button", { name: "Focus reMarkable viewer", exact: true }).click();
  await page.getByRole("button", { name: "Show reMarkable folders", exact: true }).click();
  await expect(root).toHaveAttribute("aria-expanded", "false");
  await expect(meetings).toHaveCount(0);
  await root.click();
  await page.evaluate(() => { (window as any).__test.remarkable.pauseList = false; });
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await goGlobal(page, "reMarkable");
  await expect(root).toHaveAttribute("aria-expanded", "false");
  await expect(meetings).toHaveCount(0);
});

test("document browser filters folders, preserves position and saves before returning", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => {
    const app = (window as any).__test;
    for (let i = 0; i < 80; i++)
      app.files[`Projects/Note ${String(i).padStart(2, "0")}.md`] =
        `# Note ${i}\n\nA thought to keep.\n`;
    app.dates["Projects/Note 79.md"] = Date.now();
    app.external(
      "Projects/Research/Deep note.md",
      "# Deep note\n\nA special constellation.\n",
    );
  });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Toggle folder Fieldnotes", exact: true }).click();
  await page
    .getByRole("button", { name: "Folder Fieldnotes/Projects", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: /Projects\s*80/ }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Folder Fieldnotes/Projects", exact: true }).locator("b")).toHaveText("80");
  await expect(page.locator(".document-card")).toHaveCount(60);
  await expect(page.locator(".document-card").first()).toHaveAccessibleName(
    "Note 79",
  );
  await page.getByRole("combobox", { name: "Sort files" }).selectOption("name");
  await expect(page.locator(".document-card").first()).toHaveAccessibleName(
    "Note 00",
  );
  await expect(page.getByRole("button", { name: "Deep note", exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Folder Fieldnotes/Projects/Research", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Folder Fieldnotes/Projects/Research", exact: true })
    .click();
  await expect(page.locator(".document-card")).toHaveCount(1);
  await page
    .getByRole("button", { name: "Folder Fieldnotes/Projects", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Note 35", exact: true })
    .scrollIntoViewIfNeeded();
  const scrollBefore = await page
    .locator(".document-rows")
    .evaluate((el) => el.scrollTop);
  await page.getByRole("button", { name: "Note 35", exact: true }).click();
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Markdown editor" })
    .fill("# Saved before returning\n");
  await page
    .getByRole("button", { name: "Back to notes", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Notes overview" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as any).__test.files["Projects/Note 35.md"],
    ),
  ).toBe("# Saved before returning\n");
  await expect
    .poll(() => page.locator(".document-rows").evaluate((el) => el.scrollTop))
    .toBe(scrollBefore);
  await page
    .getByRole("textbox", { name: "Search files" })
    .fill("constellation");
  await expect(page.locator(".document-card")).toHaveCount(1);
  await expect(page.locator(".document-card")).toContainText(
    "special constellation",
  );
  await page.getByRole("button", { name: "Clear search", exact: true }).click();
  await page
    .getByRole("button", { name: "Recently changed", exact: true })
    .click();
  await expect(page.locator(".document-card")).toHaveCount(50);
  await expect(page.locator(".document-card").first()).toHaveAccessibleName(
    "Note 79",
  );
  await page.getByRole("group", { name: "Files filter" }).getByRole("button", { name: "All", exact: true }).click();
  await page.screenshot({
    path: "test-results/documents.png",
    animations: "disabled",
  });
});

test("notes shares Todo spacing and keeps folders, list and reader together", async ({
  page,
}) => {
  await page.goto("/");
  await goGlobal(page, "All tasks");
  const todoPadding = await page.locator(".todo-page").evaluate((el) => {
    const s = getComputedStyle(el);
    return [s.paddingTop, s.paddingLeft, s.paddingRight];
  });
  const todoHeaderHeight = await page.locator(".todo-page").evaluate((el) =>
    el.querySelector(".todo-browser")!.getBoundingClientRect().top - el.getBoundingClientRect().top,
  );
  expect(todoHeaderHeight).toBeLessThan(150);
  await goGlobal(page, "All files");
  expect(
    await page.locator(".notes-page").evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.paddingTop, s.paddingLeft, s.paddingRight];
    }),
  ).toEqual(todoPadding);
  const filesHeaderHeight = await page.locator(".notes-page").evaluate((el) =>
    el.querySelector(".notes-browser")!.getBoundingClientRect().top - el.getBoundingClientRect().top,
  );
  expect(filesHeaderHeight).toBeLessThan(150);
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Visual editor" });
  await expect(editor).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "File folders" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Notes overview" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Welcome", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  const columns = await page.locator(".notes-browser").evaluate((el) =>
    [...el.children].map((child) => {
      const r = child.getBoundingClientRect();
      return { x: r.x, right: r.right, width: r.width };
    }),
  );
  expect(columns[0].right).toBeLessThanOrEqual(columns[1].x + 1);
  expect(columns[1].right).toBeLessThanOrEqual(columns[2].x + 1);
  expect(columns[2].width).toBeGreaterThan(400);
  await page.screenshot({
    path: "test-results/notes-three-columns.png",
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Focus on document", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Notes overview" }),
  ).toBeHidden();
  await expect(editor).toBeVisible();
  await page
    .getByRole("button", { name: "Show notes and folders", exact: true })
    .click();
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  const source = page.getByRole("textbox", { name: "Markdown editor" });
  await source.fill("# Draft stays open while browsing\n");
  await page.getByRole("button", { name: "Toggle folder Fieldnotes", exact: true }).click();
  await page.getByRole("button", { name: "Folder Fieldnotes/Ideas", exact: true }).click();
  await expect(source).toContainText("Draft stays open while browsing");
  await page
    .getByRole("button", { name: "A quieter workspace", exact: true })
    .click();
  expect(await diskContent(page)).toBe("# Draft stays open while browsing\n");
  await page.setViewportSize({ width: 760, height: 520 });
  await expect(
    page.getByRole("combobox", { name: "Choose notes folder" }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Choose notes folder" })
    .selectOption("");
  await expect(
    page.getByRole("button", { name: "Welcome", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "test-results/notes-compact-reader.png",
    animations: "disabled",
  });
});

async function createResearchProject(page: import("@playwright/test").Page) {
  await page.evaluate(() => (window as any).__test.addFolder());
  await addNotesFolder(page);
  if (!(await page.getByRole("combobox", { name: "Current library" }).inputValue())) await createLibrary(page, "Test library");
  await goGlobal(page, "Projects");
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Research project");
  await page.getByRole("textbox", { name: "Description" }).fill("Notes and references from two folders.");
  await page.getByRole("checkbox", { name: "Fieldnotes /test/Fieldnotes" }).check();
  await page.getByRole("checkbox", { name: "Projects /test/Projects" }).check();
  await page.getByLabel("Default folder for new notes").selectOption("/test/Projects");
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Research project", exact: true })).toBeVisible();
}

test("project selection scopes project Files and Tasks while Home remains global", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("test-projects")) return;
    const base = { description: "", color: "blue", pinned: false, archived: false, defaultFolder: "/test/Projects" };
    localStorage.setItem("test-projects", JSON.stringify({ library: null, revision: "legacy", active: null, projects: [
      { ...base, id: "both", name: "Both folders", folders: ["/test/Fieldnotes", "/test/Projects"] },
      { ...base, id: "single", name: "Only research", folders: ["/test/Projects"] },
    ] }));
  });
  await page.goto("/");
  await page.reload();
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.files["Plan.md"] = "# Field plan\n- [ ] Field task\n";
    app.files["Ideas/Deep/Nested.md"] = "# Nested\n- [ ] Nested task\n";
    app.secondFiles["Plan.md"] = "# Research plan\n- [ ] Research task\n";
    app.secondFiles["report.html"] = "<h1>Project report</h1>";
  });
  await openProject(page, "Only research");
  await expect(page.getByLabel("Selected project")).toContainText("Only research");
  await goProject(page, "Project files");
  const files = page.getByRole("region", { name: "Notes overview" });
  const folders = page.getByRole("navigation", { name: "File folders" });
  await expect(files).toContainText("Projects/Plan.md");
  await expect(files).toContainText("report.html");
  await expect(files).not.toContainText("Fieldnotes/");
  await expect(folders.getByRole("button", { name: "Folder Projects", exact: true })).toBeVisible();
  await expect(folders.getByRole("button", { name: "Folder Projects/Ideas", exact: true })).toHaveCount(0);
  await goProject(page, "Project tasks");
  await expect(page.locator(".task-results")).toContainText("Research task");
  await expect(page.locator(".task-results")).toContainText("Compare the sources");
  await expect(page.locator(".task-results")).not.toContainText("Field task");
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(page.getByRole("region", { name: "Continue" }).locator('[title*="/test/Fieldnotes/"]').first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Later or no date/ })).toBeVisible();
  await goGlobal(page, "All tasks");
  await expect(page.locator(".task-results")).toContainText("Research task");
  await expect(page.locator(".task-results")).toContainText("Field task");
  await goGlobal(page, "Projects");
  await page.locator(".project-select").filter({ hasText: "Both folders" }).click();
  await expect(page.getByLabel("Selected project")).toContainText("Both folders");
  await goProject(page, "Project files");
  await expect(files).toContainText("Fieldnotes/Plan.md");
  await expect(files).toContainText("Projects/Plan.md");
  await expect(folders.getByRole("button", { name: "Folder Fieldnotes/Ideas", exact: true })).toHaveCount(0);
  await folders.getByRole("button", { name: "Toggle folder Fieldnotes", exact: true }).click();
  await expect(folders.getByRole("button", { name: "Folder Fieldnotes/Ideas", exact: true })).toBeVisible();
  await expect(folders.getByRole("button", { name: "Folder Fieldnotes/Ideas/Deep", exact: true })).toHaveCount(0);
  await files.getByRole("button", { name: "Plan", exact: true }).filter({ hasText: "Projects/Plan.md" }).click();
  await expect(page.locator(".ProseMirror")).toContainText("Research plan");
  await expect(files).toContainText("Fieldnotes/Plan.md");
  await page.getByRole("button", { name: "Back to notes", exact: true }).click();
  await page.screenshot({ path: `test-results/project-scope-files-${testInfo.project.name}.png` });
  await page.setViewportSize({ width: 760, height: 520 });
  await expect(page.getByLabel("Selected project")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `test-results/project-scope-compact-${testInfo.project.name}.png` });
  await goProject(page, "Project tasks");
  await expect(page.locator(".task-results")).toContainText("Nested task");
  await page.getByRole("checkbox", { name: "Complete: Field task", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "Complete: Field task", exact: true })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Complete: Research task", exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: "Complete: Research task", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.secondFiles["Plan.md"])).toContain("[x] Research task");
  expect(await page.evaluate(() => (window as any).__test.files["Plan.md"])).toContain("[x] Field task");
  await page.reload();
  await expect(page.getByLabel("Selected project")).toContainText("Both folders");
  await page.getByRole("button", { name: "Close project Both folders", exact: true }).click();
  await expect(page.getByLabel("Selected project")).toContainText("Only research");
  await page.getByRole("button", { name: "Close project Only research", exact: true }).click();
  await expect(page.getByLabel("Selected project")).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("test-projects")!).active)).toBeNull();
});

test("the top bar and AI strip update free memory across views", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  const freeMemory = page.getByRole("button", { name: /^Free memory:/ });
  await expect(freeMemory).toHaveText("8.0 GB RAM");
  await expect(page.getByRole("button", { name: "Memory in use: 50%" })).toBeVisible();
  await freeMemory.click();
  const details = page.getByRole("dialog", { name: "Memory" });
  await expect(details.getByRole("meter", { name: "Memory used" })).toBeVisible();
  await expect(details.getByText("Idle", { exact: true })).toHaveCount(2);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 760, height: 520 });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await page.evaluate(() => {
    Object.assign((window as any).__test.memory, {
      usedBytes: 10 * 1024 ** 3, qwen: { bytes: 3 * 1024 ** 3 }, whisper: { bytes: 768 * 1024 ** 2 },
    });
  });
  await page.clock.runFor(5_000);
  await expect(freeMemory).toHaveText("6.0 GB RAM");
  await expect(page.getByRole("button", { name: "Memory in use: 63%" })).toBeVisible();
  await freeMemory.click();
  await expect(details.getByText("3 GiB", { exact: true })).toBeVisible();
  await expect(details.getByText("768 MiB", { exact: true })).toBeVisible();
});

test("Home finds work across project folders and completes a task", async ({ page }) => {
  await page.goto("/");
  const today = await page.evaluate(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  });
  await page.evaluate((day) => {
    const app = (window as any).__test;
    app.secondFiles["Welcome.md"] = `${app.secondFiles["Welcome.md"]}\n- [ ] Submit the report [due:: ${day}]\n- [ ] Draft the outline [stage:: doing]\n`;
  }, today);
  await createResearchProject(page);
  await page.getByRole("button", { name: "Home", exact: true }).click();
  const overview = page.getByRole("region", { name: "Day overview" });
  const documents = page.getByRole("region", { name: "Continue" });
  await expect(overview.getByRole("region", { name: "Today" }).getByRole("checkbox", { name: "Complete Submit the report" })).toBeVisible();
  await expect(overview.getByRole("region", { name: "In progress" })).toContainText("Draft the outline");
  await expect(overview.getByRole("region", { name: "In progress" })).toContainText("Research project");
  await expect(overview.getByRole("button", { name: /Later or no date/ })).toContainText("tasks");
  await expect(documents).toContainText("Welcome");
  const overviewBounds = await overview.boundingBox();
  const documentBounds = await documents.boundingBox();
  expect(documentBounds!.x).toBeGreaterThanOrEqual(overviewBounds!.x + overviewBounds!.width);
  await page.locator(".app-version > span").first().evaluate((label) => {
    label.textContent = label.textContent?.replace(" · dev", "") ?? "";
  }).catch(() => {});
  await page.screenshot({ path: "test-results/home-release.png", animations: "disabled" });
  await page.keyboard.press("ControlOrMeta+k");
  const omnibox = page.getByRole("dialog", { name: "Search, ask or do" });
  await omnibox.getByRole("combobox").fill("cross-folder discovery");
  await expect(omnibox.getByRole("group", { name: "Files" })).toContainText("Research");
  await expect(omnibox.getByRole("group", { name: "Files" })).not.toContainText("Welcome");
  await omnibox.getByRole("combobox").fill("Welcome");
  await expect(omnibox.getByRole("group", { name: "Files" }).getByRole("option")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(omnibox).toHaveCount(0);
  await overview.getByRole("checkbox", { name: "Complete Submit the report" }).click();
  await expect(overview.getByRole("checkbox", { name: "Complete Submit the report" })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).__test.secondFiles["Welcome.md"])).toContain("- [x] Submit the report");
  await page.getByRole("group", { name: "Selected project" }).getByRole("button", { name: /^Open project / }).click();
  await page.getByRole("button", { name: "Note", exact: true }).click();
  await page.getByRole("textbox", { name: "Note name" }).fill("Cockpit note");
  await page.evaluate(() => { (window as any).__test.dates["Cockpit note.md"] = Date.now(); });
  await page.getByRole("button", { name: "Create note", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText("Cockpit note");
  expect(await page.evaluate(() => (window as any).__test.secondFiles["Cockpit note.md"])).toContain("Cockpit note");
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(page.getByRole("region", { name: "Continue" }).getByRole("button").first()).toContainText("Cockpit note");
  await page.screenshot({ path: "test-results/home-dashboard.png", animations: "disabled" });
  await page.setViewportSize({ width: 760, height: 520 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "test-results/home-dashboard-compact.png", animations: "disabled" });
});

test("projects collect two roots, persist settings, and open the correct same-named note", async ({ page }) => {
  await page.goto("/");
  await createResearchProject(page);
  await expect(page.getByRole("region", { name: "Where the work is" })).toContainText("Welcome");
  await page.getByRole("button", { name: "Pin project", exact: true }).click();
  await page.reload();
  await showProjects(page);
  await expect(page.getByRole("heading", { name: "Research project", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Unpin project", exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "Search project" }).fill("cross-folder discovery");
  await expect(page.getByRole("region", { name: "Project files" }).locator(".recent-notes").getByRole("button").filter({ hasText: /\S/ })).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Project files" })).toContainText("Research.md");
  await page.getByRole("textbox", { name: "Search project" }).fill("Welcome");
  await expect(page.getByRole("region", { name: "Project files" }).locator(".recent-notes").getByRole("button").filter({ hasText: /\S/ })).toHaveCount(2);
  await page.getByRole("region", { name: "Project files" }).getByRole("button").filter({ hasText: "Projects · Welcome.md" }).click();
  await expect(page.locator(".ProseMirror")).toContainText("Project research");
  await goGlobal(page, "Projects");
  await page.getByRole("button", { name: "New project note" }).click();
  await page.getByRole("textbox", { name: /name|path/i }).fill("Project draft.md");
  await page.getByRole("button", { name: "Create note", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText("Project draft");
  expect(await page.evaluate(() => (window as any).__test.secondFiles["Project draft.md"])).toContain("Project draft");
  expect(await page.evaluate(() => (window as any).__test.files["Project draft.md"])).toBeUndefined();
});

test("project tasks write to their own root and archiving keeps files", async ({ page }) => {
  await page.goto("/");
  await createResearchProject(page);
  await page.locator(".project-detail").getByRole("tab", { name: /^Tasks/ }).click();
  await page.getByRole("checkbox", { name: "Complete Compare the sources in Projects" }).click();
  await expect(page.getByRole("region", { name: "Project tasks" })).not.toContainText("Compare the sources");
  expect(await page.evaluate(() => (window as any).__test.secondFiles["Welcome.md"])).toContain("[x]");
  expect(await page.evaluate(() => (window as any).__test.files["Welcome.md"])).toContain("A little room");
  await page.getByRole("button", { name: "Archive project", exact: true }).click();
  await page.getByRole("button", { name: "Archived", exact: true }).click();
  await expect(page.getByRole("button", { name: "Restore project" })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__test.secondFiles["Welcome.md"])).toContain("[x]");
  await page.getByRole("button", { name: "Restore project" }).click();
  await page.getByRole("button", { name: "Active", exact: true }).click();
  await expect(page.locator(".project-select")).toContainText("Research project");
});

test("offline project folders can reconnect while other folders remain searchable", async ({ page }) => {
  await page.goto("/");
  await createResearchProject(page);
  await page.evaluate(() => (window as any).__test.unavailable.add("/test/Fieldnotes"));
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByRole("button", { name: "Reconnect folder" })).toBeVisible();
  await page.locator(".project-detail").getByRole("tab", { name: /^Files/ }).click();
  await expect(page.getByRole("region", { name: "Project files" })).toContainText("Research.md");
  await page.getByRole("button", { name: "Reconnect folder" }).click();
  await expect(page.getByRole("button", { name: "Reconnect folder" })).toHaveCount(0);
  await expect(page.locator(".project-folders")).not.toContainText("/test/Fieldnotes");
  await expect(page.locator(".project-folders")).toContainText("/test/Projects");
});

test("a failed editor save blocks navigation to projects and preserves the draft", async ({ page }) => {
  await page.goto("/");
  await createResearchProject(page);
  await page.getByRole("textbox", { name: "Search project" }).fill("Welcome");
  await page.getByRole("region", { name: "Project files" }).getByRole("button").filter({ hasText: "Fieldnotes · Welcome.md" }).click();
  await page.evaluate(() => (window as any).__test.failSave(true));
  await page.locator(".ProseMirror").fill("A draft that must survive");
  await goGlobal(page, "Projects");
  await expect(page.getByRole("alert")).toContainText("Disk is read-only");
  await expect(page.locator(".ProseMirror")).toContainText("A draft that must survive");
  await expect(page.getByRole("complementary", { name: "Project document" })).toBeVisible();
  await expect(page.locator(".omnibox-trigger .omnibox-scope")).toContainText("Research project");
});

test("project settings support shared folders, detaching, and compact windows", async ({ page }, testInfo) => {
  await page.goto("/");
  await createResearchProject(page);
  await page.screenshot({ path: `test-results/projects-${testInfo.project.name}.png` });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("checkbox", { name: "Fieldnotes /test/Fieldnotes" }).uncheck();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Research revised");
  await page.getByRole("combobox", { name: "Color", exact: true }).selectOption("violet");
  const iconPicker = page.getByRole("group", { name: "Project icon", exact: true });
  await expect(iconPicker.getByRole("button")).toHaveCount(24);
  await expect(iconPicker.getByRole("button", { name: "Project icon Sports", exact: true })).toBeVisible();
  await expect(iconPicker.getByRole("button", { name: "Project icon Home", exact: true })).toBeVisible();
  expect(await iconPicker.getByRole("button").evaluateAll(buttons => new Set(buttons.map(button => Math.round(button.getBoundingClientRect().top))).size)).toBe(2);
  await page.getByRole("button", { name: "Project icon Car", exact: true }).click();
  await page.screenshot({ path: `test-results/project-appearance-${testInfo.project.name}.png` });
  const settings = page.getByRole("form", { name: "Project settings", exact: true });
  expect(await settings.getByRole("combobox").evaluateAll(fields => fields.every(field => field.getBoundingClientRect().height === 40))).toBe(true);
  expect(await settings.getByRole("checkbox").evaluateAll(fields => fields.every(field => {
    const rect = field.getBoundingClientRect(); return rect.width === 18 && rect.height === 18;
  }))).toBe(true);
  await settings.getByLabel("Default folder for new notes").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/project-folders-${testInfo.project.name}.png` });
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.locator(".topbar-tab.project-violet .lucide-car-front")).toBeVisible();
  expect(await page.evaluate(async () => (await (window as any).__TAURI_INTERNALS__.invoke("load_projects")).projects.find((project: any) => project.name === "Research revised")))
    .toMatchObject({ color: "violet", icon: "car" });
  await expect(page.locator(".project-folders")).not.toContainText("/test/Fieldnotes");
  expect(await page.evaluate(() => (window as any).__test.files["Welcome.md"])).toContain("A little room");
  await createResearchProject(page);
  await expect(page.getByRole("complementary", { name: "Your projects" })).toHaveCount(0);
  await goGlobal(page, "Projects");
  await expect(page.locator(".project-select")).toHaveCount(2);
  await goProject(page, "Project overview");
  await page.setViewportSize({ width: 760, height: 520 });
  await expect(page.getByRole("textbox", { name: "Search project" })).toBeVisible();
  expect(await page.locator(".projects-page").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: `test-results/projects-compact-${testInfo.project.name}.png` });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByLabel("Default folder for new notes")).toBeVisible();
  expect(await page.locator(".projects-page").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByLabel("Default folder for new notes").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/project-settings-compact-${testInfo.project.name}.png` });
  await page.getByLabel("Default folder for new notes").selectOption("");
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.getByRole("button", { name: "New project note" })).toBeDisabled();
  await page.getByLabel("New note destination").selectOption("/test/Fieldnotes");
  await expect(page.getByRole("button", { name: "New project note" })).toBeEnabled();
});

async function createLibrary(page: import("@playwright/test").Page, name: string) {
  await page.getByRole("button", { name: "App settings", exact: true }).click();
  await page.getByRole("button", { name: "New library", exact: true }).click();
  await page.getByRole("textbox", { name: "Library name" }).fill(name);
  await page.getByRole("button", { name: "Choose location and create" }).click();
  await expect(page.getByRole("combobox", { name: "Current library" })).toHaveValue(`/test/libraries/${name}`);
}

async function showProjects(page: import("@playwright/test").Page) {
  await goGlobal(page, "Projects");
}
async function showSettings(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "App settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
}

test("libraries are managed in Settings while projects stay uncluttered", async ({ page }, testInfo) => {
  await page.goto("/");
  await showProjects(page);
  await expect(page.getByRole("button", { name: "New project", exact: true })).toBeDisabled();
  await expect(page.getByRole("region", { name: "Library", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Set up a library" }).click();
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await createLibrary(page, "Work");
  await createResearchProject(page);
  await expect(page.getByRole("button", { name: "New library", exact: true })).toHaveCount(0);
  await createLibrary(page, "Personal");
  await showProjects(page);
  await expect(page.locator(".project-select")).toHaveCount(0);
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("My notebook");
  await expect(page.getByRole("button", { name: "App settings", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My notebook", exact: true })).toBeVisible();
  await expect(page.locator(".project-folders")).toContainText("/test/libraries/Personal/projects/my-notebook-");
  await page.getByRole("button", { name: "New project note" }).click();
  await page.getByRole("textbox", { name: "Note name" }).fill("Personal thought");
  await page.getByRole("button", { name: "Create note", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText("Personal thought");
  await page.locator(".ProseMirror").fill("A thought saved before opening Settings");
  await showSettings(page);
  expect(await page.evaluate(() => Object.values((window as any).__test.libraryFiles).some((files: any) => files["Personal thought.md"]?.includes("A thought saved before opening Settings")))).toBe(true);
  await page.getByRole("combobox", { name: "Current library" }).selectOption("/test/libraries/Work");
  await showProjects(page);
  await expect(page.getByRole("heading", { name: "Research project", exact: true })).toBeVisible();
  await expect(page.locator(".project-select")).not.toContainText("My notebook");
  await page.reload();
  await showProjects(page);
  await expect(page.getByRole("heading", { name: "Research project", exact: true })).toBeVisible();
  await showSettings(page);
  await expect(page.getByRole("combobox", { name: "Current library" })).toHaveValue("/test/libraries/Work");
  await page.getByRole("button", { name: "Remove from list" }).click();
  await expect(page.getByRole("combobox", { name: "Current library" })).toHaveValue("");
  await page.evaluate(() => (window as any).__test.pickLibrary("/test/libraries/Work"));
  await page.getByRole("button", { name: "Open library", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Current library" })).toHaveValue("/test/libraries/Work");
  await page.screenshot({ path: `test-results/settings-${testInfo.project.name}.png` });
  await page.setViewportSize({ width: 760, height: 520 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByRole("button", { name: "App settings", exact: true })).toBeInViewport();
  await page.screenshot({ path: `test-results/settings-compact-${testInfo.project.name}.png` });
  await page.getByRole("button", { name: "View projects", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Research project", exact: true })).toBeVisible();
});

test("older project import is repeatable and cancelling library creation changes nothing", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => (window as any).__test.setLegacy());
  await page.reload();
  await showProjects(page);
  await expect(page.getByRole("heading", { name: "Older work", exact: true })).toBeVisible();
  await showSettings(page);
  await page.getByRole("button", { name: "New library", exact: true }).click();
  await page.getByRole("textbox", { name: "Library name" }).fill("Cancelled");
  await page.evaluate(() => (window as any).__test.cancelLibraryPicker());
  await page.getByRole("button", { name: "Choose location and create" }).click();
  await expect(page.getByRole("combobox", { name: "Current library" })).toHaveValue("");
  await page.getByRole("form", { name: "Create library" }).getByRole("button", { name: "Cancel", exact: true }).click();
  await createLibrary(page, "Migrated");
  await page.evaluate(() => (window as any).__test.pickLibrary("/test/not-a-library"));
  await page.getByRole("button", { name: "Open library", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Choose a NotesDive library");
  await expect(page.getByRole("combobox", { name: "Current library" })).toHaveValue("/test/libraries/Migrated");
  await page.getByRole("button", { name: "Import older projects" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await showProjects(page);
  await expect(page.locator(".project-select")).toHaveCount(1);
  await expect(page.locator(".project-select")).toContainText("Older work");
  await expect(page.getByRole("heading", { name: "Choose a project" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create your first project" })).toHaveCount(0);
  await showSettings(page);
  await page.getByRole("button", { name: "Open library", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Choose a NotesDive library");
  await showProjects(page);
  await page.getByRole("button", { name: "Open Older work", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Older work", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await showSettings(page);
  await page.getByRole("button", { name: "Import older projects" }).click();
  const legacy = await page.evaluate(() => JSON.parse(localStorage.getItem("test-projects")!));
  expect(legacy.projects[0].folders).toEqual(["/test/Fieldnotes"]);
  await showProjects(page);
  await expect(page.locator(".project-select")).toHaveCount(1);
  await showSettings(page);
  await page.getByRole("combobox", { name: "Current library" }).selectOption("");
  await showProjects(page);
  await expect(page.getByRole("heading", { name: "Older work", exact: true })).toBeVisible();
});

test("external metadata changes require reload and missing libraries can be left safely", async ({ page }) => {
  await page.goto("/");
  await createResearchProject(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("My unsaved title");
  await page.evaluate(() => (window as any).__test.changeProjectMetadata());
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("metadata changed");
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("My unsaved title");
  await page.getByRole("form", { name: "Project settings" }).getByRole("button", { name: "Cancel", exact: true }).click();
  await showSettings(page);
  await page.getByRole("button", { name: "Reload library", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await showProjects(page);
  await expect(page.getByRole("heading", { name: "Changed on disk", exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).__test.unavailable.add("/test/libraries/Test library"));
  await showSettings(page);
  await page.getByRole("button", { name: "Reload library", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Library unavailable");
  await showProjects(page);
  await expect(page.locator(".project-select")).toHaveCount(0);
  await createLibrary(page, "Available");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Current library" })).toHaveValue("/test/libraries/Available");
  await showProjects(page);
  await expect(page.getByRole("button", { name: "New project", exact: true })).toBeEnabled();
});

test("project cockpit puts the goal, cross-folder work and editable links together", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.external("Links.md", "# References\n\n[Project board](https://board.example/project)\n[Research archive](https://archive.example)\n");
    app.external("Planning.md", "# Next steps\n\n- [ ] Review the project brief\n- [ ] Prepare the workshop\n");
    for (let i = 1; i <= 8; i++) { app.files[`Recent ${i}.md`] = `# Recent ${i}`; app.dates[`Recent ${i}.md`] = i * 1000; }
  });
  await createResearchProject(page);
  await expect(page.locator(".project-purpose")).toContainText("Notes and references from two folders.");
  // Overview is a dashboard: numbers, today's work, recent files, where the work is, links and folders.
  const glance = page.getByRole("group", { name: "Project at a glance" });
  await expect(glance).toContainText("open tasks");
  const work = page.getByRole("region", { name: "Where the work is" });
  await expect(work).toContainText("Planning");
  await expect(work).toContainText("2 open");
  await expect(page.getByRole("region", { name: "Links" })).toContainText("Project board");
  const recent = page.getByRole("region", { name: "Recently changed" });
  await expect(recent.locator(".home-recent > li").first()).toContainText(/Recent 8|Planning|Links/);
  const mainBox = (await recent.boundingBox())!;
  expect((await work.boundingBox())!.x).toBeGreaterThan(mainBox.x + mainBox.width - 1);
  await page.screenshot({ path: `test-results/project-documents-height-${testInfo.project.name}.png`, animations: "disabled" });
  await page.locator(".project-detail").getByRole("tab", { name: /^Tasks/ }).click();
  const tasks = page.getByRole("region", { name: "Project tasks" });
  await expect(tasks).toContainText("Review the project brief");
  await expect(tasks).toContainText("Compare the sources");
  await page.locator(".project-detail").getByRole("tab", { name: /^Links/ }).click();
  const links = page.getByRole("region", { name: "Project links" });
  await expect(links).toContainText("Project board");
  await expect(page.locator(".project-sources")).not.toHaveAttribute("open", "");
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => { (window as any).__copiedLink = text; } },
  }));
  await links.getByRole("button", { name: "Copy link Project board", exact: true }).click();
  await expect(links.getByRole("status")).toHaveText("Copied Project board");
  expect(await page.evaluate(() => (window as any).__copiedLink)).toBe("https://board.example/project");
  const spacing = await page.locator(".projects-page").evaluate((el) => [getComputedStyle(el).paddingTop, getComputedStyle(el).paddingLeft]);
  expect(spacing[0]).toBe("24px");
  expect(parseFloat(spacing[1])).toBeGreaterThanOrEqual(20);
  expect(parseFloat(spacing[1])).toBeLessThanOrEqual(40);
  await page.screenshot({ path: `test-results/project-cockpit-${testInfo.project.name}.png` });
  await page.getByRole("textbox", { name: "Search project" }).fill("archive.example");
  await expect(links).toContainText("Research archive");
  await expect(links).not.toContainText("Project board");
  await page.getByRole("textbox", { name: "Search project" }).fill("");
  const webLink = links.getByRole("link", { name: "Project board", exact: false });
  await expect(webLink).toHaveAttribute("target", "_blank");
  await expect(webLink).toHaveAttribute("rel", "noopener noreferrer");
  await webLink.click();
  expect(await page.evaluate(() => (window as any).__test.openedWebLink)).toBe("https://board.example/project");
  await expect(page.getByRole("heading", { name: "Research project", exact: true })).toBeVisible();
  await page.evaluate(() => { (window as any).__test.openedWebLink = null; });
  await webLink.focus();
  await page.keyboard.press("Enter");
  expect(await page.evaluate(() => (window as any).__test.openedWebLink)).toBe("https://board.example/project");
  await links.getByRole("button", { name: "Edit link Project board in Fieldnotes", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText("References");
  await goGlobal(page, "Projects");
  await page.setViewportSize({ width: 760, height: 620 });
  expect(await page.locator(".projects-page").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: `test-results/project-cockpit-compact-${testInfo.project.name}.png` });
});

test("version notice offers a newer release, opens the browser and caches automatic checks", async ({ page }, testInfo) => {
  let requests = 0;
  const parts = appPackage.version.split(".").map(Number);
  parts[2]++;
  const futureVersion = parts.join(".");
  let published = futureVersion;
  await page.route("https://api.github.com/repos/markmastop/notesdive/releases/latest", (route) => {
    requests++;
    return route.fulfill({ json: githubRelease(published), headers: { "Access-Control-Allow-Origin": "*" } });
  });
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "Version and updates" });
  await expect(trigger).toContainText("Update available");
  expect(requests).toBe(1);
  await trigger.click();
  const panel = page.getByRole("region", { name: "Software updates" });
  await expect(panel).toContainText(`NotesDive ${futureVersion} is available`);
  await panel.getByRole("button", { name: `Download ${futureVersion}` }).click();
  expect(await page.evaluate(() => (window as any).__test.openedReleasePage)).toBe("download");
  expect(await page.evaluate(() => (window as any).__test.openedReleaseVersion)).toBe(futureVersion);
  await panel.getByRole("button", { name: "What’s new" }).click();
  expect(await page.evaluate(() => (window as any).__test.openedReleasePage)).toBe("notes");
  await page.screenshot({ path: `test-results/update-notice-${testInfo.project.name}.png` });
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.reload();
  await expect(trigger).toContainText("Update available");
  expect(requests).toBe(1);
  await page.setViewportSize({ width: 760, height: 520 });
  await trigger.click();
  expect(await page.locator(".update-panel").evaluate((el) => el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
  published = "0.8.0";
  await panel.getByRole("button", { name: "Check for updates" }).click();
  await expect(panel).toContainText("You’re up to date.");
  await expect(trigger).not.toContainText("Update available");
  expect(requests).toBe(2);
});

test("offline version checks stay quiet and a manual retry explains the failure", async ({ page }) => {
  await page.route("https://api.github.com/repos/markmastop/notesdive/releases/latest", (route) => route.abort());
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "Version and updates" });
  await expect(trigger).not.toContainText("Update available");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await trigger.click();
  const panel = page.getByRole("region", { name: "Software updates" });
  await panel.getByRole("button", { name: "Check for updates" }).click();
  await expect(panel).toContainText("Could not check for updates");
  await expect(panel).not.toContainText("You’re up to date.");
  await expect(panel).toContainText("Not checked yet");
  await page.locator(".home-day-heading h1").click();
  await expect(panel).toHaveCount(0);
});


async function exportedPdf(page: import("@playwright/test").Page) {
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__test.exportedPdf))).toBe(true);
  return page.evaluate(async () => {
    const exported = (window as any).__test.exportedPdf;
    const moduleUrl = "/node_modules/pdfjs-dist/build/pdf.mjs";
    const pdfjs = await import(moduleUrl);
    pdfjs.GlobalWorkerOptions.workerSrc = "/node_modules/pdfjs-dist/build/pdf.worker.mjs";
    const bytes = Uint8Array.from(atob(exported.data), (char) => char.charCodeAt(0));
    const loading = pdfjs.getDocument({ data: bytes });
    const pdf = await loading.promise;
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      pages.push({ text: content.items.map((item: any) => item.str).join(" "), width: page.view[2], height: page.view[3] });
    }
    await loading.destroy();
    return { filename: exported.filename, data: exported.data, pages };
  });
}

test("PDF export generates A4 with every filtered task and a footer on every page", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.evaluate(() => {
    window.print = () => { throw new Error("PDF export must not print"); };
    (window as any).__test.external("Export.md", "# Export\n\n" + Array.from({ length: 90 }, (_, i) => `- [ ] Export task ${i}`).join("\n") + "\n- [x] Finished export task\n");
  });
  await goGlobal(page, "All tasks");
  await expect(page.getByText("Export task 0", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Export PDF", exact: true }).click();
  const pdf = await exportedPdf(page);
  expect(pdf.filename).toMatch(/^All_tasks_\d{8}\.pdf$/);
  expect(pdf.pages.length).toBeGreaterThan(1);
  const text = pdf.pages.map((page) => page.text).join(" ");
  expect(text).toContain("Export task 89");
  expect(text).not.toContain("Finished export task");
  for (const [index, page] of pdf.pages.entries()) {
    expect(page.width).toBeCloseTo(595.28, 1);
    expect(page.height).toBeCloseTo(841.89, 1);
    expect(page.text).toContain("All tasks");
    expect(page.text).toMatch(/\d{2}-\d{2}-\d{4}.*\d{2}:\d{2}:\d{2}/);
    expect(page.text).toContain(`${index + 1}/${pdf.pages.length}`);
  }
  await writeFile(testInfo.outputPath("generated-todos.pdf"), Buffer.from(pdf.data, "base64"));
  await testInfo.attach("generated-todos.pdf", { body: Buffer.from(pdf.data, "base64"), contentType: "application/pdf" });
});

test("PDF export generates selectable Markdown text with document name", async ({ page }, testInfo) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await expect(page.getByLabel("Download note")).toBeVisible();
  await expect(page.locator(".topbar").getByRole("button", { name: "Export PDF", exact: true })).toBeHidden();
  await page.getByLabel("Download note").click();
  const pdfToggle = page.getByRole("button", { name: "PDF", exact: true });
  const orientations = page.getByRole("group", { name: "PDF orientation" });
  await expect(orientations).toBeHidden();
  await pdfToggle.click();
  await expect(orientations.getByRole("button", { name: "Portrait Suggested" })).toBeVisible();
  await orientations.getByRole("button", { name: "Landscape", exact: true }).focus();
  await page.keyboard.press("Escape");
  await expect(orientations).toBeHidden();
  await expect(pdfToggle).toBeFocused();
  expect(await page.evaluate(() => Boolean((window as any).__test.exportedPdf))).toBe(false);
  await pdfToggle.click();
  await orientations.getByRole("button", { name: "Landscape", exact: true }).click();
  const pdf = await exportedPdf(page);
  expect(pdf.pages[0].width).toBeCloseTo(841.89, 1);
  expect(pdf.pages[0].height).toBeCloseTo(595.28, 1);
  expect(pdf.filename).toMatch(/^Welcome_\d{8}\.pdf$/);
  expect(pdf.pages[0].text).toContain("A little room to think");
  expect(pdf.pages[0].text).toContain("Good ideas");
  expect(pdf.pages[0].text).toContain("Welcome.md");
  expect(pdf.pages[0].text).not.toContain("Autosave on");
  await writeFile(testInfo.outputPath("generated-markdown.pdf"), Buffer.from(pdf.data, "base64"));
  await testInfo.attach("generated-markdown.pdf", { body: Buffer.from(pdf.data, "base64"), contentType: "application/pdf" });
});

test("PDF download suggests landscape for a wide Markdown table", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as any).__test.external("Wide table.md", [
      "# Wide table", "", "| One | Two | Three | Four | Five | Six |",
      "| --- | --- | --- | --- | --- | --- |", "| A | B | C | D | E | F |",
    ].join("\n"));
  });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Wide table", exact: true }).click();
  await page.getByLabel("Download note").click();
  await page.getByRole("button", { name: "PDF", exact: true }).click();
  await expect(page.getByRole("button", { name: "Portrait", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Landscape Suggested", exact: true }).click();
  const pdf = await exportedPdf(page);
  expect(pdf.pages[0].width).toBeCloseTo(841.89, 1);
  expect(pdf.pages[0].height).toBeCloseTo(595.28, 1);
});


async function pdfPageImage(page: import("@playwright/test").Page, number: number, points: [number, number][] = []) {
  return page.evaluate(async ({ number, points }) => {
    const moduleUrl = "/node_modules/pdfjs-dist/build/pdf.mjs";
    const pdfjs = await import(moduleUrl);
    pdfjs.GlobalWorkerOptions.workerSrc = "/node_modules/pdfjs-dist/build/pdf.worker.mjs";
    const data = Uint8Array.from(atob((window as any).__test.exportedPdf.data), (char) => char.charCodeAt(0));
    const loading = pdfjs.getDocument({ data });
    const pdf = await loading.promise;
    const sheet = await pdf.getPage(number);
    const viewport = sheet.getViewport({ scale: 1.5 });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width; canvas.height = viewport.height;
    const context = canvas.getContext("2d")!;
    await sheet.render({ canvasContext: context, canvas, viewport }).promise;
    const background = Array.from(context.getImageData(8, 8, 1, 1).data).slice(0, 3);
    const sampleColors = points.map(([x, y]) => Array.from(context.getImageData(Math.floor(x * canvas.width), Math.floor(y * canvas.height), 1, 1).data).slice(0, 3));
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let ink = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (Math.abs(pixels[offset] - background[0]) + Math.abs(pixels[offset + 1] - background[1]) + Math.abs(pixels[offset + 2] - background[2]) > 80) ink++;
    }
    const png = canvas.toDataURL("image/png").split(",")[1];
    await loading.destroy();
    return { background, ink, png, sampleColors };
  }, { number, points });
}

test("document header PDF exports every Marp slide with custom theme, artwork and slide size", async ({ page }, testInfo) => {
  const remoteRequests: string[] = [];
  await page.route("https://pdf-tracker.invalid/**", (route) => { remoteRequests.push(route.request().url()); return route.abort(); });
  await page.goto("/");
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.files["themes/export.css"] = '/* @theme export */\n@import "default";\nsection { background: #243b45; color: white; } h1 { color: white; } section.second { background-image: url("art.svg"); background-size: cover; }';
    app.files["themes/art.svg"] = '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="720"><rect width="960" height="720" fill="#a16b42"/></svg>';
    app.files["diagram.svg"] = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#ffee88"/></svg>';
    app.external("Deck.md", `---
marp: true
theme: export
size: 4:3
paginate: true
footer: Workshop
---
# First slide

The complete themed deck.

<!-- Private speaker notes -->

---

<!-- _class: second -->
# Second slide

![width:120px Diagram](diagram.svg)

![Remote](https://pdf-tracker.invalid/image.png)

---

<!-- _backgroundColor: #41634b -->
# Third slide

---

# Fourth slide

![bg right:38%](themes/art.svg)

<svg width="100" height="80" viewBox="0 0 100 80"><rect width="100" height="80" fill="#c80a51" /></svg>
`);
  });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Deck", exact: true }).click();
  await expect(page.getByRole("heading", { name: "First slide", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "First slide", exact: true })).toHaveCSS("color", "rgb(255, 255, 255)");
  await exportNotePdf(page);
  const pdf = await exportedPdf(page);
  expect(pdf.filename).toMatch(/^Deck_\d{8}\.pdf$/);
  expect(pdf.pages).toHaveLength(4);
  expect(pdf.pages[0].width).toBe(720);
  expect(pdf.pages[0].height).toBe(540);
  for (const [index, background] of [[36, 59, 69], [161, 107, 66], [65, 99, 75]].entries()) {
    const rendered = await pdfPageImage(page, index + 1);
    expect(rendered.background).toEqual(background);
    expect(rendered.ink).toBeGreaterThan(1000);
    await writeFile(testInfo.outputPath(`marp-slide-${index + 1}.png`), Buffer.from(rendered.png, "base64"));
  }
  const split = await pdfPageImage(page, 4, [[0.60, 0.1], [0.64, 0.1], [0.13, 0.56]]);
  await writeFile(testInfo.outputPath("marp-slide-4.png"), Buffer.from(split.png, "base64"));
  expect(split.sampleColors).toEqual([[36, 59, 69], [161, 107, 66], [200, 10, 81]]);
  expect(remoteRequests).toEqual([]);
  expect(await page.locator('iframe[aria-hidden="true"]').count()).toBe(0);
  await writeFile(testInfo.outputPath("generated-marp.pdf"), Buffer.from(pdf.data, "base64"));
  // Export from source mode uses the same deck, including the theme and all slides.
  await page.getByRole("button", { name: "Edit Markdown", exact: true }).click();
  await page.evaluate(() => { (window as any).__test.exportedPdf = null; });
  await exportNotePdf(page);
  expect((await exportedPdf(page)).pages).toHaveLength(4);
  await page.getByLabel("Download note").click();
  await page.getByRole("button", { name: "PowerPoint (PPTX)", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.exportedOffice?.extension)).toBe("pptx");
  const officeData = await page.evaluate(() => (window as any).__test.exportedOffice.data);
  const presentation = await JSZip.loadAsync(officeData, { base64: true });
  expect(presentation.file(/^ppt\/slides\/slide\d+\.xml$/)).toHaveLength(4);
  expect(presentation.file(/^ppt\/media\/.+\.png$/)).toHaveLength(4);
});

test("document PDF refuses an unavailable Marp theme instead of dropping its design", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => (window as any).__test.external("Missing theme.md", "---\nmarp: true\ntheme: missing\n---\n# My design"));
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Missing theme", exact: true }).click();
  await exportNotePdf(page);
  await expect(page.getByRole("alert")).toContainText('Theme "missing" not found');
  expect(await page.evaluate(() => Boolean((window as any).__test.exportedPdf))).toBe(false);
});

test("document PDF exports a local PDF unchanged and the whole EPUB from its header", async ({ page }) => {
  const original = Buffer.from(samplePdf(), "binary").toString("base64");
  const book = await sampleEpub();
  await page.goto("/");
  await page.evaluate(({ original, book }) => {
    const app = (window as any).__test;
    app.files["Whole.pdf"] = atob(original);
    app.files["Book.epub"] = atob(book);
  }, { original, book });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Whole.pdf", exact: true }).click();
  const header = page.locator(".notes-reader-header");
  await header.getByRole("button", { name: "Export PDF", exact: true }).click();
  expect((await exportedPdf(page)).data).toBe(original);
  await page.getByRole("button", { name: "Book.epub", exact: true }).click();
  await expect(page.frameLocator('iframe[title="EPUB chapter"]').getByRole("heading", { name: "First chapter" })).toBeVisible();
  await page.evaluate(() => { (window as any).__test.exportedPdf = null; });
  await header.getByRole("button", { name: "Export PDF", exact: true }).click();
  const pdf = await exportedPdf(page);
  const text = pdf.pages.map((sheet) => sheet.text).join(" ");
  expect(text).toContain("A quiet beginning.");
  expect(text).toContain("The story continues.");
  expect(text).not.toContain("Refresh file");
});

test("document PDF exports all PowerPoint slides and plaintext, without viewer chrome", async ({ page }) => {
  const deck = createPresentation();
  for (const title of ["First", "Second", "Third"]) {
    const slide = addBlankSlide(deck);
    addSlideTextBox(slide, { x: inches(1), y: inches(1), w: inches(8), h: inches(1), text: title });
  }
  const data = Buffer.from(await savePresentation(deck)).toString("base64");
  await page.goto("/");
  await page.evaluate((data) => {
    const app = (window as any).__test;
    app.files["Slides.pptx"] = atob(data);
    app.files["Plain.txt"] = "Every line of the document\n\nSecond line\n";
  }, data);
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Slides.pptx", exact: true }).click();
  await page.locator(".notes-reader-header").getByRole("button", { name: "Export PDF", exact: true }).click();
  expect((await exportedPdf(page)).pages).toHaveLength(3);
  await page.getByRole("button", { name: "Plain.txt", exact: true }).click();
  await page.evaluate(() => { (window as any).__test.exportedPdf = null; });
  await page.locator(".notes-reader-header").getByRole("button", { name: "Export PDF", exact: true }).click();
  const text = (await exportedPdf(page)).pages.map((sheet) => sheet.text).join(" ");
  expect(text).toContain("Every line of the document");
  expect(text).toContain("Second line");
  expect(text).not.toContain("Refresh file");
});



test("reMarkable folder labels hide cloud IDs and open the matching notebook", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
  await page.evaluate(() => {
    const rm = (window as any).__test.remarkable;
    rm.connected = true;
    rm.items.push(
      { id: "vdl-folder-uuid", parent: "work", name: "VDL", isFolder: true, modified: null, pinned: false },
      { id: "vdl-sibling-notebook-uuid", parent: "work", name: "VDL", isFolder: false, modified: null, pinned: false },
      { id: "vdl-child-notebook-uuid", parent: "vdl-folder-uuid", name: "Meeting", isFolder: false, modified: null, pinned: false },
    );
    window.dispatchEvent(new Event("notesdive-remarkable-changed"));
  });
  await goGlobal(page, "All files");
  const tree = page.getByRole("navigation", { name: "File folders" });
  await tree.getByRole("button", { name: "Toggle folder reMarkable · My files", exact: true }).click();
  await tree.getByRole("button", { name: "Toggle folder reMarkable · My files/Work", exact: true }).click();
  await expect(tree).not.toContainText("vdl-folder-uuid");
  await tree.getByRole("button", { name: "Folder reMarkable · My files/Work/VDL", exact: true }).click();
  const files = page.getByRole("region", { name: "Notes overview" });
  await expect(files.getByRole("button", { name: "Meeting", exact: true })).toBeVisible();
  await expect(files.getByRole("button", { name: "VDL", exact: true })).toHaveCount(0);
  await files.getByRole("button", { name: "Meeting", exact: true }).click();
  await expect(page.getByRole("img", { name: "Notebook page 1", exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__test.remarkable.calls)).toContain("remarkable_detail:vdl-child-notebook-uuid");
});

test("folder sync setup confirms, persists and pauses without transferring files", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("test-projects")) return;
    localStorage.setItem("test-projects", JSON.stringify({ active: "summa", library: null, revision: "legacy", projects: [{
      id: "summa", name: "Summa", description: "", color: "sage", pinned: false, archived: false,
      folders: ["/test/Fieldnotes"], defaultFolder: "/test/Fieldnotes", remarkableFolders: [{ id: "work", name: "3.1 Summa" }],
    }] }));
  });
  await page.goto("/");
  await page.reload();
  const showFolder = async () => {
    await goProject(page, "Project files");
    const tree = page.getByRole("navigation", { name: "File folders" });
    await tree.getByRole("button", { name: "Toggle folder Fieldnotes", exact: true }).click();
    await tree.getByRole("button", { name: "Folder Fieldnotes/Ideas", exact: true }).click();
  };
  await showFolder();
  const toggle = page.getByRole("switch", { name: "Sync Ideas with reMarkable" });
  await toggle.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("reMarkable / 3.1 Summa / Ideas");
  await expect(dialog).toContainText("Enabling Sync does not transfer files");
  await page.screenshot({ path: `test-results/folder-sync-${testInfo.project.name}.png` });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await dialog.getByRole("button", { name: "Enable sync", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(toggle).toBeChecked();
  const readSetup = () => page.evaluate(() => JSON.parse(localStorage.getItem("test-projects")!).projects[0].remarkableSync);
  const initial = await readSetup();
  expect(initial).toHaveLength(1);
  expect(initial[0]).toMatchObject({ localFolder: "/test/Fieldnotes", path: "Ideas", remoteParentId: "work", enabled: true });
  await expect(page.getByRole("button", { name: "Open sync for Fieldnotes/Ideas", exact: true })).toBeVisible();
  await page.reload();
  await showFolder();
  await expect(toggle).toBeChecked();
  // The tree icon opens the right popup even when another folder is selected.
  await page.getByRole("button", { name: "Folder Fieldnotes", exact: true }).click();
  const treeSync = page.getByRole("button", { name: "Open sync for Fieldnotes/Ideas", exact: true });
  await treeSync.focus(); await page.keyboard.press("Enter");
  await expect(dialog).toContainText("Ideas, on both devices.");
  await expect(dialog.getByRole("button", { name: "Sync now", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(treeSync).toBeFocused();
  await treeSync.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await toggle.click();
  await dialog.getByRole("button", { name: "Pause sync", exact: true }).click();
  await expect(toggle).not.toBeChecked();
  expect((await readSetup())[0]).toMatchObject({ id: initial[0].id, enabled: false });
  expect(await page.evaluate(() => (window as any).__test.remarkable.calls.every((call: string) =>
    /^(remarkable_status|remarkable_list|remarkable_detail|remarkable_preview)(:|$)/.test(call)))).toBe(true);
});

test("folder sync setup requires a project destination and inherits parent configuration", async ({ page }) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("test-projects")) return;
    localStorage.setItem("test-projects", JSON.stringify({ active: "summa", library: null, revision: "legacy", projects: [{
      id: "summa", name: "Summa", description: "", color: "sage", pinned: false, archived: false,
      folders: ["/test/Fieldnotes"], defaultFolder: "/test/Fieldnotes",
    }] }));
  });
  await page.goto("/");
  await page.reload();
  await goProject(page, "Project files");
  const tree = page.getByRole("navigation", { name: "File folders" });
  await tree.getByRole("button", { name: "Folder Fieldnotes", exact: true }).click();
  await page.getByRole("switch", { name: "Sync Fieldnotes with reMarkable" }).click();
  await expect(page.getByRole("dialog")).toContainText("Link a reMarkable folder in project settings first");
  await expect(page.getByRole("button", { name: "Enable sync", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.evaluate(() => {
    const config = JSON.parse(localStorage.getItem("test-projects")!);
    config.projects[0].remarkableFolders = [{ id: "work", name: "Work" }];
    config.projects[0].remarkableSync = [{ id: "root", localFolder: "/test/Fieldnotes", path: "", remoteParentId: "work", enabled: true }];
    localStorage.setItem("test-projects", JSON.stringify(config));
  });
  await page.reload();
  await goProject(page, "Project files");
  await tree.getByRole("button", { name: "Toggle folder Fieldnotes", exact: true }).click();
  await tree.getByRole("button", { name: "Folder Fieldnotes/Ideas", exact: true }).click();
  const toggle = page.getByRole("switch", { name: "Sync Ideas with reMarkable" });
  await expect(toggle).toBeChecked(); await expect(toggle).toBeDisabled();
});

test("project links reMarkable folders and combines read-only cloud files and typed tasks", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("test-projects")) return;
    localStorage.setItem("test-projects", JSON.stringify({ active: "cloud", library: null, revision: "legacy", projects: [{
      id: "cloud", name: "Cloud project", description: "One overview", color: "sage", pinned: false, archived: false,
      folders: ["/test/Fieldnotes", "/test/Projects"], defaultFolder: "/test/Fieldnotes",
    }] }));
  });
  await page.goto("/");
  await page.reload();
  await page.evaluate((data) => {
    const app = (window as any).__test;
    app.remarkable.connected = true;
    app.remarkable.pageData = [null, data, null, null];
    app.files["Plan.md"] = "# Plan\n- [ ] Local task\n";
  }, readFileSync(new URL("./fixtures/remarkable/v6-sample.rm", import.meta.url)).toString("base64"));
  await goGlobal(page, "Projects");
  const project = page.getByRole("region", { name: "Projects workspace" });
  await project.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Choose reMarkable folders", exact: true }).click();
  const picker = page.getByRole("group", { name: "Choose reMarkable project folders" });
  await expect(picker.getByRole("checkbox", { name: "Work", exact: true })).toBeVisible();
  await expect(picker.getByRole("checkbox", { name: "Meetings", exact: true })).toHaveCount(0);
  await picker.getByRole("checkbox", { name: "Work", exact: true }).check();
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(project.getByRole("region", { name: "Linked folders" })).toContainText("reMarkable · Work");
  await expect(project.getByRole("complementary", { name: "Your projects" })).toHaveCount(0);
  await expect(project.getByRole("button", { name: "New project", exact: true })).toHaveCount(0);
  await project.getByRole("tab", { name: /^reMarkable/ }).click();
  const cloudDocuments = project.getByRole("region", { name: "Project reMarkable documents" });
  await expect(cloudDocuments).toContainText("Weekly notes");
  await expect(cloudDocuments).not.toContainText("Quick sheets");
  await expect(cloudDocuments).not.toContainText("Plan.md");
  await project.getByRole("textbox", { name: "Search project" }).fill("Meetings");
  await expect(cloudDocuments.locator(".document-rows .document-action-row")).toHaveCount(1);
  await project.getByRole("textbox", { name: "Search project" }).fill("");
  await expect(cloudDocuments.locator(".document-rows .document-action-row")).toHaveCount(2);
  await page.screenshot({ path: `test-results/project-remarkable-${testInfo.project.name}.png` });
  await cloudDocuments.getByRole("button").filter({ hasText: "Meetings/Weekly notes" }).click();
  await expect(page.getByRole("img", { name: "Notebook page 1", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "A little room to read.", exact: true })).toHaveCount(0);
  await goProject(page, "Project overview");
  await project.getByRole("tab", { name: "Overview", exact: true }).click();
  await expect(project.getByRole("region", { name: "Project tasks" }).getByRole("checkbox", { name: "Complete Checkbox in reMarkable · Work", exact: true }).first()).toBeDisabled();
  await goProject(page, "Project files");
  const files = page.getByRole("region", { name: "Notes overview" });
  const tree = page.getByRole("navigation", { name: "File folders" });
  await expect(files).toContainText("Fieldnotes/Plan.md");
  await expect(files).toContainText("Projects/Research.md");
  await expect(tree.getByRole("button", { name: "Folder reMarkable · Work", exact: true })).toBeVisible();
  await expect(tree.getByRole("button", { name: "Folder reMarkable · Work/Meetings", exact: true })).toHaveCount(0);
  await tree.getByRole("button", { name: "Folder reMarkable · Work", exact: true }).click();
  await expect(files.getByRole("button", { name: "Weekly notes", exact: true })).toHaveCount(1);
  await expect(files).not.toContainText("Quick sheets");
  await expect(tree.getByRole("button", { name: "Toggle folder reMarkable · Work", exact: true })).toHaveAttribute("aria-expanded", "true");
  await tree.getByRole("button", { name: "Folder reMarkable · Work/Meetings", exact: true }).click();
  await expect(files.getByRole("button", { name: "Weekly notes", exact: true })).toHaveCount(1);
  await files.getByRole("button", { name: "Weekly notes", exact: true }).click();
  await expect(page.getByRole("region", { name: "Document viewer" })).toContainText("reMarkable · Read only");
  await expect(page.getByRole("img", { name: "Notebook page 1", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toHaveCount(0);
  await goProject(page, "Project tasks");
  await expect(page.getByRole("checkbox", { name: "Complete: Local task", exact: true })).toBeEnabled();
  await expect(page.getByRole("checkbox", { name: "Complete: Checkbox", exact: true })).toHaveCount(2);
  await expect(page.getByRole("checkbox", { name: "Complete: Checkbox", exact: true }).first()).toBeDisabled();
  await expect(page.locator(".task-results")).toContainText("Page 2 · Read only");
  await page.getByRole("checkbox", { name: "Complete: Local task", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Plan.md"])).toContain("[x] Local task");
  await page.getByRole("group", { name: "Task filter", exact: true }).getByRole("button", { name: /Completed/ }).click();
  await expect(page.getByRole("checkbox", { name: "Reopen: Checked and bold, italic", exact: true })).toHaveCount(2);
  await expect(page.getByRole("checkbox", { name: "Reopen: Checked and bold, italic", exact: true }).first()).toBeDisabled();
  await page.getByRole("group", { name: "Task filter", exact: true }).getByRole("button", { name: /^Open/ }).click();
  await page.locator(".task-content").filter({ hasText: "Checkbox" }).first().click();
  await expect(page.getByRole("img", { name: "Notebook page 2", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(page.locator(".omnibox-trigger .omnibox-scope")).toHaveText("Everywhere");
  await goGlobal(page, "reMarkable");
  await expect(page.getByRole("button", { name: "Document Quick sheets", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "reMarkable folder Empty", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "reMarkable folder Work", exact: true })).toBeVisible();
  await page.reload();
  await page.evaluate(() => { (window as any).__test.remarkable.connected = true; });
  await goProject(page, "Project files");
  await expect(tree.getByRole("button", { name: "Folder reMarkable · Work", exact: true })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("test-projects")!).projects[0].remarkableFolders)).toEqual([{ id: "work", name: "Work" }]);
  await page.setViewportSize({ width: 2560, height: 1300 });
  await page.screenshot({ path: `/private/tmp/notesdive-cloud-project-${testInfo.project.name}.png` });
  await page.setViewportSize({ width: 760, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("missing or disconnected project cloud folders keep local files available without cloud writes", async ({ page }) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("test-projects")) return;
    localStorage.setItem("test-projects", JSON.stringify({ active: "cloud", library: null, revision: "legacy", projects: [{
      id: "cloud", name: "Cloud project", description: "", color: "sage", pinned: false, archived: false,
      folders: ["/test/Fieldnotes"], defaultFolder: "/test/Fieldnotes", remarkableFolders: [{ id: "missing", name: "Moved folder" }],
    }] }));
  });
  await page.goto("/");
  await page.reload();
  await goProject(page, "Project files");
  const files = page.getByRole("region", { name: "Notes overview" });
  await expect(files.getByRole("button", { name: "Welcome", exact: true })).toBeVisible();
  await files.getByText("Some files could not be searched").click();
  await expect(files).toContainText("Connect reMarkable to read the linked project folders");
  await page.evaluate(() => { (window as any).__test.remarkable.connected = true; });
  await page.getByRole("button", { name: "Refresh files", exact: true }).click();
  await expect(files).toContainText("Moved folder is unavailable");
  await expect(files).not.toContainText("Weekly notes");
  expect(await page.evaluate(() => (window as any).__test.remarkable.calls.every((call: string) => !/remarkable_(pair|disconnect|put|upload|save)/.test(call)))).toBe(true);
});

test("Home with a paired reMarkable does not download notebook pages", async ({ page }, testInfo) => {
  await page.goto("/");
  await goGlobal(page, "reMarkable");
  await page.getByLabel("One-time code").fill("abcdefgh");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByRole("button", { name: "reMarkable folder Work", exact: true })).toBeVisible();
  await page.evaluate(() => { (window as any).__test.remarkable.calls = []; });
  await page.getByRole("button", { name: "Home", exact: true }).click();
  const overview = page.getByRole("region", { name: "Day overview" });
  await expect(overview).toBeVisible();
  expect(await page.evaluate(() => (window as any).__test.remarkable.calls.some((call: string) => call.startsWith("remarkable_preview")))).toBe(false);
  const main = await overview.boundingBox();
  const sidebar = await page.locator(".home-day-side").boundingBox();
  expect(sidebar!.x).toBeGreaterThanOrEqual(main!.x + main!.width);
  await page.screenshot({ path: `test-results/notesdive-home-remarkable-${testInfo.project.name}.png` });
  await page.setViewportSize({ width: 650, height: 820 });
  const compactMain = await overview.boundingBox();
  const compactSidebar = await page.locator(".home-day-side").boundingBox();
  expect(compactSidebar!.y).toBeGreaterThanOrEqual(compactMain!.y + compactMain!.height);
  await goGlobal(page, "reMarkable");
  await expect(page.getByRole("combobox", { name: "reMarkable folder", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
});

test("reMarkable pairs in local AI mode and fetches details only after selection", async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("test-local-qwen", "true"));
  await page.goto("/");
  await goGlobal(page, "reMarkable");
  await expect(page.getByRole("heading", { name: "Your notebooks, within reach." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Get a pairing code" }).click();
  expect(await page.evaluate(() => (window as any).__test.openedWebLink)).toBe("https://my.remarkable.com/device/remarkable");
  await page.getByLabel("One-time code").fill("badcode1");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Invalid pairing code");
  await page.getByLabel("One-time code").fill("abcdefgh");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByRole("button", { name: "reMarkable folder Work", exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__test.remarkable.calls.some((call: string) => call.startsWith("remarkable_detail")))).toBe(false);
  await expect(page.getByRole("button", { name: "Export PDF" })).toBeHidden();
  await page.getByRole("button", { name: "reMarkable folder Work", exact: true }).click();
  await expect(page.getByRole("button", { name: "reMarkable folder Work", exact: true }).locator("b")).toHaveText("1");
  await expect(page.locator(".document-card")).toHaveCount(1);
  await page.getByRole("button", { name: "Document Weekly notes", exact: true }).click();
  await page.getByRole("button", { name: "Show document details" }).click();
  const details = page.getByRole("region", { name: "reMarkable document details" });
  await expect(details.getByText("4", { exact: true })).toBeVisible();
  await expect(details.getByRole("heading", { name: "Weekly notes" })).toBeVisible();
  await page.getByRole("button", { name: "Show document details" }).click();
  await expect(page.getByRole("img", { name: "Notebook page 1" })).toBeVisible();
  await expect.poll(() => page.getByRole("img", { name: "Notebook page 1" }).evaluate((img) => img.getBoundingClientRect().width / img.parentElement!.clientWidth)).toBeGreaterThan(0.85);
  await page.screenshot({ path: `/tmp/notesdive-remarkable-${testInfo.project.name}.png` });
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(page.getByLabel("One-time code")).toHaveValue("");
  expect(await page.evaluate(() => (window as any).__test.remarkable.connected)).toBe(false);
  expect(await page.evaluate(() => (window as any).__test.research.local)).toBe(true);
});

test("reMarkable searches across folders, preserves stale lists on errors and refreshes removed folders", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { (window as any).__test.remarkable.connected = true; });
  await goGlobal(page, "reMarkable");
  await page.getByRole("button", { name: "reMarkable folder Empty", exact: true }).click();
  await expect(page.getByRole("heading", { name: "This folder is empty" })).toBeVisible();
  await page.getByRole("textbox", { name: "Search reMarkable" }).fill("Weekly");
  await expect(page.getByRole("button", { name: "Document Weekly notes", exact: true })).toHaveCount(2);
  await page.getByRole("button", { name: "Pinned", exact: true }).click();
  await expect(page.getByRole("button", { name: "Document Weekly notes", exact: true })).toHaveCount(1);
  await page.evaluate(() => { (window as any).__test.remarkable.failList = true; });
  await page.getByRole("button", { name: "Refresh reMarkable" }).click();
  await expect(page.getByRole("alert")).toContainText("The previous list is still shown");
  await expect(page.getByRole("button", { name: "Document Weekly notes", exact: true })).toHaveCount(1);
  await page.evaluate(() => {
    const rm = (window as any).__test.remarkable;
    rm.failList = false; rm.items = rm.items.filter((item: any) => item.id !== "empty");
  });
  await page.getByRole("button", { name: "Refresh reMarkable" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "Clear reMarkable search" }).click();
  await page.getByRole("button", { name: "All", exact: true }).click();
  await expect(page.getByRole("button", { name: "reMarkable folder Work", exact: true })).toBeVisible();
});

test("reMarkable retries failed detail loads and uses a folder selector on narrow screens", async ({ page }) => {
  await page.setViewportSize({ width: 850, height: 820 });
  await page.goto("/");
  await page.evaluate(() => { (window as any).__test.remarkable.connected = true; (window as any).__test.remarkable.failDetail = true; });
  await goGlobal(page, "reMarkable");
  await expect(page.getByRole("combobox", { name: "reMarkable folder", exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "reMarkable folder", exact: true }).selectOption("work");
  await page.getByRole("button", { name: "Document Weekly notes", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Document details unavailable");
  await page.evaluate(() => { (window as any).__test.remarkable.failDetail = false; });
  await page.getByRole("button", { name: "Retry details" }).click();
  await page.getByRole("button", { name: "Show document details" }).click();
  await expect(page.getByRole("region", { name: "reMarkable document details" }).getByText("4", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("switching to reMarkable respects a failed local note save", async ({ page }) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await page.evaluate(() => { (window as any).__test.failSave(true); });
  const editor = page.locator(".cm-content");
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  await editor.fill("# Unsaved note");
  await goGlobal(page, "reMarkable");
  await expect(page.getByRole("region", { name: "reMarkable workspace" })).toHaveCount(0);
  await expect(editor).toContainText("Unsaved note");
});


test("reMarkable keeps a consumed registration when cloud authentication fails and retries without pairing again", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { (window as any).__test.remarkable.failList = true; });
  await goGlobal(page, "reMarkable");
  await page.getByLabel("One-time code").fill("abcdefgh");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Could not reach reMarkable Cloud");
  await expect(page.getByRole("button", { name: "Disconnect", exact: true })).toBeVisible();
  await expect(page.getByLabel("One-time code")).toHaveCount(0);
  await page.evaluate(() => { (window as any).__test.remarkable.failList = false; });
  await page.getByRole("button", { name: "Refresh reMarkable" }).click();
  await expect(page.getByRole("button", { name: "reMarkable folder Work", exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__test.remarkable.calls.filter((call: string) => call === "remarkable_pair").length)).toBe(1);
  await goGlobal(page, "All files");
  await goGlobal(page, "reMarkable");
  await expect(page.getByRole("button", { name: "reMarkable folder Work", exact: true })).toBeVisible();
  await expect(page.getByLabel("One-time code")).toHaveCount(0);
});


test("reMarkable folders can be browsed while the initial scan is running", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { const rm = (window as any).__test.remarkable; rm.connected = true; rm.pauseList = true; });
  await goGlobal(page, "reMarkable");
  await expect(page.getByRole("status").filter({ hasText: "4 / 6" })).toBeVisible();
  await page.getByRole("button", { name: "reMarkable folder Work", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Work", exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Toggle reMarkable folder Work", exact: true }).click();
  await expect(page.getByRole("button", { name: "reMarkable folder Work / Meetings", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Document Weekly notes", exact: true })).toBeDisabled();
  await page.evaluate(() => (window as any).__test.remarkable.finishList());
  await expect(page.getByRole("button", { name: "Document Weekly notes", exact: true })).toBeEnabled();
  await expect(page.getByRole("heading", { name: "Work", exact: false })).toBeVisible();
});

test("reMarkable discards partial results when the initial scan fails", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { const rm = (window as any).__test.remarkable; rm.connected = true; rm.pauseList = true; rm.failAfterProgress = true; });
  await goGlobal(page, "reMarkable");
  await page.getByRole("button", { name: "reMarkable folder Work", exact: true }).click();
  await page.evaluate(() => (window as any).__test.remarkable.finishList());
  await expect(page.getByRole("alert")).toContainText("Scan interrupted");
  await expect(page.getByRole("button", { name: "reMarkable folder Work", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "My files", exact: false })).toBeVisible();
});


test("reMarkable renders real v6 handwriting and text, loads pages lazily and zooms like the PDF viewer", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.evaluate((data) => { const rm = (window as any).__test.remarkable; rm.connected = true; rm.pageData[0] = data; }, readFileSync(new URL("./fixtures/remarkable/v6-sample.rm", import.meta.url)).toString("base64"));
  await goGlobal(page, "reMarkable");
  expect(await page.evaluate(() => (window as any).__test.remarkable.calls.some((call: string) => call.startsWith("remarkable_preview")))).toBe(false);
  await page.getByRole("button", { name: "reMarkable folder Work", exact: true }).click();
  await page.getByRole("button", { name: "Document Weekly notes", exact: true }).click();
  const image = page.getByRole("img", { name: "Notebook page 1", exact: true });
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  expect(await image.getAttribute("src")).toContain("Text%20small%20and%20hilight");
  expect(await page.evaluate(() => (window as any).__test.remarkable.calls.filter((call: string) => call.startsWith("remarkable_preview")))).toEqual(["remarkable_preview:note:0"]);
  await page.getByRole("button", { name: "Focus reMarkable viewer" }).click();
  await expect(page.getByRole("region", { name: "reMarkable documents" })).toBeHidden();
  const width = await image.evaluate((img) => img.getBoundingClientRect().width);
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await expect(page.getByText("125%", { exact: true })).toBeVisible();
  expect(await image.evaluate((img) => img.getBoundingClientRect().width)).toBeGreaterThan(width);
  await page.screenshot({ path: `/tmp/notesdive-rm-viewer-${testInfo.project.name}.png` });
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(page.getByRole("img", { name: "Notebook page 2", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  const blank = page.getByRole("img", { name: "Notebook page 3", exact: true });
  await expect(blank).toBeVisible();
  expect(await blank.getAttribute("src")).not.toContain("polyline");
  await page.getByRole("button", { name: "Show reMarkable folders" }).click();
  await expect(page.getByRole("region", { name: "reMarkable documents" })).toBeVisible();
});

test("reMarkable opens cloud PDFs with the existing PDF viewer", async ({ page }) => {
  await page.goto("/");
  await page.evaluate((pdf) => { const rm = (window as any).__test.remarkable; rm.connected = true; rm.fileType = "pdf"; rm.pdfData = btoa(pdf); }, samplePdf());
  await goGlobal(page, "reMarkable");
  await page.getByRole("button", { name: "Document Quick sheets", exact: true }).click();
  await expect(page.getByLabel("PDF page 1", { exact: true })).toBeVisible();
  await expect(page.getByText("Page 1 of 1", { exact: true })).toBeVisible();
  await expect(page.getByText("Original PDF · reMarkable annotations are not included.")).toBeVisible();
});

test("reMarkable recovers failed previews and rejects malformed notebook pages", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { const rm = (window as any).__test.remarkable; rm.connected = true; rm.failPreview = true; });
  await goGlobal(page, "reMarkable");
  await page.getByRole("button", { name: "Document Quick sheets", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Preview unavailable");
  await page.evaluate(() => { const rm = (window as any).__test.remarkable; rm.failPreview = false; rm.pageData[0] = btoa("broken rm"); });
  await page.getByRole("button", { name: "Retry preview" }).click();
  await expect(page.getByRole("alert")).toContainText("Truncated input");
  await page.evaluate(() => { const rm = (window as any).__test.remarkable; rm.pageData[0] = rm.pageData[1]; });
  await page.getByRole("button", { name: "Retry preview" }).click();
  await expect(page.getByRole("img", { name: "Notebook page 1", exact: true })).toBeVisible();
});

test("reMarkable ignores preview responses after switching documents", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { const rm = (window as any).__test.remarkable; rm.connected = true; rm.slowId = "note"; });
  await goGlobal(page, "reMarkable");
  await page.getByRole("button", { name: "reMarkable folder Work", exact: true }).click();
  await page.getByRole("button", { name: "Document Weekly notes", exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__test.remarkable.finishPreview))).toBe(true);
  await page.getByRole("button", { name: "My files", exact: true }).click();
  await page.getByRole("button", { name: "Document Quick sheets", exact: true }).click();
  await expect(page.getByRole("img", { name: "Notebook page 1", exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).__test.remarkable.finishPreview());
  await expect(page.getByRole("region", { name: "reMarkable document details" })).toContainText("Quick sheets");
  await expect(page.getByRole("img", { name: "Notebook page 1", exact: true })).toBeVisible();
});


async function sampleEpub() {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip");
  zip.file("META-INF/container.xml", '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file("OPS/book.opf", '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>NotesDive EPUB</dc:title></metadata><manifest><item id="second" href="Text/two.xhtml" media-type="application/xhtml+xml"/><item id="first" href="Text/one.xhtml" media-type="application/xhtml+xml"/><item id="image" href="Images/tiny.png" media-type="image/png"/></manifest><spine><itemref idref="first"/><itemref idref="second"/></spine></package>');
  zip.file("OPS/Text/one.xhtml", '<html><head><title>First chapter</title><script>window.__epubRan=true</script></head><body><h1>First chapter</h1><p>A quiet beginning.</p><img src="../Images/tiny.png" alt="Book illustration"/><img src="https://epub.invalid/tracker"/><p onclick="alert(1)">Safe reading.</p></body></html>');
  zip.file("OPS/Text/two.xhtml", '<html><head><title>Second chapter</title></head><body><h1>Second chapter</h1><p>The story continues.</p></body></html>');
  zip.file("OPS/Images/tiny.png", "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XZD8AAAAASUVORK5CYII=", { base64: true });
  return zip.generateAsync({ type: "base64" });
}

test("local EPUB uses spine order, embedded images and inert chapter navigation", async ({ page }) => {
  let remoteRequests = 0;
  await page.route("https://epub.invalid/**", (route) => { remoteRequests++; return route.abort(); });
  await page.goto("/");
  await page.evaluate((data) => (window as any).__test.external("book.epub", atob(data)), await sampleEpub());
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "book.epub", exact: true }).click();
  const chapter = page.frameLocator('iframe[title="EPUB chapter"]');
  await expect(chapter.getByRole("heading", { name: "First chapter" })).toBeVisible();
  await expect.poll(() => chapter.getByRole("img", { name: "Book illustration" }).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(chapter.locator("script")).toHaveCount(0);
  await expect(chapter.locator("[onclick]")).toHaveCount(0);
  await page.getByRole("button", { name: "Next chapter" }).click();
  await expect(chapter.getByRole("heading", { name: "Second chapter" })).toBeVisible();
  await page.getByRole("button", { name: "Larger text" }).click();
  await expect(page.getByText("125%", { exact: true })).toBeVisible();
  expect(remoteRequests).toBe(0);
});

test("reMarkable EPUB opens and exports the whole book or current chapter as PDF", async ({ page }) => {
  await page.goto("/");
  await page.evaluate((data) => { const rm = (window as any).__test.remarkable; rm.connected = true; rm.fileType = "epub"; rm.pdfData = data; }, await sampleEpub());
  await goGlobal(page, "reMarkable");
  await page.getByRole("button", { name: "Document Quick sheets", exact: true }).click();
  const chapter = page.frameLocator('iframe[title="EPUB chapter"]');
  await expect(chapter.getByRole("heading", { name: "First chapter" })).toBeVisible();
  await page.getByRole("button", { name: "Export PDF", exact: true }).click();
  let pdf = await exportedPdf(page);
  expect(pdf.pages.map((page) => page.text).join(" ")).toContain("A quiet beginning.");
  expect(pdf.pages.map((page) => page.text).join(" ")).toContain("The story continues.");
  await page.getByRole("button", { name: "Next chapter" }).click();
  await expect(chapter.getByRole("heading", { name: "Second chapter" })).toBeVisible();
  await page.getByLabel("PDF export scope").selectOption("current");
  await page.evaluate(() => { (window as any).__test.exportedPdf = null; });
  await page.getByRole("button", { name: "Export PDF", exact: true }).click();
  pdf = await exportedPdf(page);
  expect(pdf.pages.map((page) => page.text).join(" ")).toContain("The story continues.");
  expect(pdf.pages.map((page) => page.text).join(" ")).not.toContain("A quiet beginning.");
});

test("reMarkable notebook PDF export preserves page count, blank pages and vector text", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.evaluate((data) => { const rm = (window as any).__test.remarkable; rm.connected = true; rm.pageData[0] = data; }, readFileSync(new URL("./fixtures/remarkable/v6-sample.rm", import.meta.url)).toString("base64"));
  await goGlobal(page, "reMarkable");
  await page.getByRole("button", { name: "reMarkable folder Work", exact: true }).click();
  await page.getByRole("button", { name: "Document Weekly notes", exact: true }).click();
  await expect(page.getByRole("img", { name: "Notebook page 1", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Export PDF", exact: true }).click();
  let pdf = await exportedPdf(page);
  expect(pdf.pages).toHaveLength(4);
  expect(pdf.pages[0].text).toContain("Text small and hilight");
  expect(pdf.pages[2].text).toContain("3/4");
  await writeFile(testInfo.outputPath("generated-rm-notebook.pdf"), Buffer.from(pdf.data, "base64"));
  await testInfo.attach("generated-rm-notebook.pdf", { body: Buffer.from(pdf.data, "base64"), contentType: "application/pdf" });
  await page.getByLabel("PDF export scope").selectOption("current");
  await page.evaluate(() => { (window as any).__test.exportedPdf = null; });
  await page.getByRole("button", { name: "Export PDF", exact: true }).click();
  pdf = await exportedPdf(page);
  expect(pdf.pages).toHaveLength(1);
});

test("reMarkable PDF export saves the original bytes", async ({ page }) => {
  const original = Buffer.from(samplePdf()).toString("base64");
  await page.goto("/");
  await page.evaluate((data) => { const rm = (window as any).__test.remarkable; rm.connected = true; rm.fileType = "pdf"; rm.pdfData = data; }, original);
  await goGlobal(page, "reMarkable");
  await page.getByRole("button", { name: "Document Quick sheets", exact: true }).click();
  await expect(page.getByLabel("PDF page 1", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Export PDF", exact: true }).click();
  const pdf = await exportedPdf(page);
  expect(pdf.data).toBe(original);
});


test("reMarkable never saves partial notebook exports after a failure or cancellation", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { (window as any).__test.remarkable.connected = true; });
  await goGlobal(page, "reMarkable");
  await page.getByRole("button", { name: "reMarkable folder Work", exact: true }).click();
  await page.getByRole("button", { name: "Document Weekly notes", exact: true }).click();
  await expect(page.getByRole("img", { name: "Notebook page 1", exact: true })).toBeVisible();
  await page.evaluate(() => { (window as any).__test.remarkable.failPreview = true; });
  await page.getByRole("button", { name: "Export PDF", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Preview unavailable");
  expect(await page.evaluate(() => Boolean((window as any).__test.exportedPdf))).toBe(false);
  await page.evaluate(() => { const rm = (window as any).__test.remarkable; rm.failPreview = false; rm.slowId = "note"; });
  await page.getByRole("button", { name: "Export PDF", exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__test.remarkable.finishPreview))).toBe(true);
  await page.getByRole("button", { name: "Cancel PDF export" }).click();
  await page.evaluate(() => (window as any).__test.remarkable.finishPreview());
  await expect(page.getByRole("button", { name: "Export PDF", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => Boolean((window as any).__test.exportedPdf))).toBe(false);
});

test("EPUB reports malformed and encrypted books without displaying their resources", async ({ page }) => {
  const zip = await JSZip.loadAsync(await sampleEpub(), { base64: true });
  zip.file("META-INF/encryption.xml", '<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#"><CipherData><CipherReference URI="OPS/Text/one.xhtml"/></CipherData></EncryptedData></encryption>');
  const protectedBook = await zip.generateAsync({ type: "base64" });
  await page.goto("/");
  await page.evaluate((data) => { const app = (window as any).__test; app.external("protected.epub", atob(data)); app.external("broken.epub", "broken zip"); }, protectedBook);
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "protected.epub", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("encrypted");
  await page.getByRole("button", { name: "broken.epub", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.locator('iframe[title="EPUB chapter"]')).toHaveCount(0);
});

test("global navigation remains complete beside local, empty and cloud-only project contexts", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("test-projects")) return;
    const base = { description: "", color: "rose", pinned: false, archived: false, defaultFolder: null };
    localStorage.setItem("test-projects", JSON.stringify({active:null,library:null,revision:"legacy",projects:[
      {...base,id:"local",name:"Local only",folders:["/test/Fieldnotes"],defaultFolder:"/test/Fieldnotes"},
      {...base,id:"empty",name:"Empty project",folders:[]},
      {...base,id:"cloud",name:"Cloud only",folders:[],remarkableFolders:[{id:"work",name:"Work"}]},
    ]}));
  });
  await page.goto("/"); await page.reload();
  await page.evaluate((data) => {const app=(window as any).__test;app.remarkable.connected=true;app.remarkable.pageData=[null,data,null,null];app.files["Unique local.md"]="# Local\n- [ ] Local task";}, readFileSync(new URL("./fixtures/remarkable/v6-sample.rm", import.meta.url)).toString("base64"));
  const nav=page.getByRole("navigation",{name:"Main navigation"});
  const scope=page.locator(".omnibox-trigger .omnibox-scope");
  const files=page.getByRole("region",{name:"Notes overview"});
  await goGlobal(page, "reMarkable");
  await expect(page.getByRole("button",{name:"Document Quick sheets",exact:true})).toBeVisible();
  await goGlobal(page, "All files");
  await page.getByRole("button",{name:"Refresh files",exact:true}).click();
  await expect(files).toContainText("Unique local");
  await expect(files).toContainText("Quick sheets");
  await goGlobal(page, "All tasks");
  await expect(page.getByRole("checkbox",{name:"Complete: Checkbox",exact:true})).toHaveCount(3);
  await expect(page.getByRole("checkbox",{name:"Complete: Checkbox",exact:true}).first()).toBeDisabled();
  await expect(page.getByRole("checkbox",{name:"Complete: Local task",exact:true})).toBeEnabled();
  await goGlobal(page, "Projects");
  await page.locator(".project-select").filter({hasText:"Local only"}).click();
  const overview = page.getByRole("region", { name: "Projects workspace", exact: true });
  await overview.getByRole("tab", { name: /^reMarkable/ }).click();
  await expect(overview.getByRole("region", { name: "Project reMarkable documents" })).toContainText("No reMarkable folders linked");
  await overview.getByRole("button", { name: "Link reMarkable folders", exact: true }).click();
  await expect(overview.getByRole("form", { name: "Project settings", exact: true })).toBeVisible();
  await overview.getByRole("button", { name: "Cancel", exact: true }).click();
  await goProject(page, "Project files");
  await expect(scope).toContainText("Local only");
  await expect(files).toContainText("Unique local");
  await expect(files).not.toContainText("Quick sheets");
  // The selected project tab carries its own views; Home keeps the global ones.
  await expect(page.getByRole("group", { name: "Selected project" }).getByRole("button", { name: "Project files", exact: true })).toBeVisible();
  await expect(nav.getByRole("button", { name: "All files", exact: true })).toHaveCount(0);
  await expect(page.locator(".main-panel")).toHaveClass(/project-workspace project-rose/);
  await nav.getByRole("button",{name:"Home",exact:true}).click();
  await expect(page.locator(".main-panel")).not.toHaveClass(/project-workspace/);
  await page.evaluate(() => (window as any).__test.cancelFolderPicker());
  await addNotesFolder(page);
  await expect(page.getByRole("button",{name:"App settings",exact:true})).toHaveAttribute("aria-current", "page");
  await expect(page.getByLabel("Selected project")).toContainText("Local only");
  await page.getByRole("button",{name:"Add folder",exact:true}).click();
  await goGlobal(page, "All files");
  await expect(nav.getByRole("button",{name:"All files",exact:true})).toHaveAttribute("aria-current", "page");
  await expect(files).toContainText("Quick sheets");
  await page.getByRole("button",{name:"App settings",exact:true}).click();
  await page.locator(".settings-folder-row").getByRole("button").filter({hasText:"Fieldnotes"}).click();
  await expect(nav.getByRole("button",{name:"All files",exact:true})).toHaveAttribute("aria-current", "page");
  await expect(files).toContainText("Unique local");
  await expect(files).not.toContainText("Quick sheets");
  await goGlobal(page, "reMarkable");
  await expect(page.getByRole("button",{name:"Document Quick sheets",exact:true})).toBeVisible();
  await expect(scope).toHaveText("Everywhere");
  await expect(nav.getByRole("button",{name:"Project files",exact:true})).toHaveCount(0);
  await expect(page.getByLabel("Selected project")).toContainText("Local only");
  await goGlobal(page, "All files");
  await expect(files).toContainText("Quick sheets");
  await expect(files).toContainText("Unique local");
  await page.getByRole("button",{name:"Open project Local only",exact:true}).click();
  await expect(nav.getByRole("button",{name:"Project files",exact:true})).toBeVisible();
  await goGlobal(page, "Projects");
  await page.locator(".project-select").filter({hasText:"Empty project"}).click();
  await goProject(page, "Project files");
  await expect(page.getByRole("button",{name:"New note",exact:true})).toBeDisabled();
  await expect(scope).toHaveText("Empty project");
  await expect(files).not.toContainText("Unique local");
  await expect(files).not.toContainText("Quick sheets");
  await goProject(page, "Project tasks");
  await expect(page.getByRole("checkbox",{name:"Complete: Local task",exact:true})).toHaveCount(0);
  await goProject(page, "Project overview");
  await goGlobal(page, "Projects");
  await page.locator(".project-select").filter({hasText:"Cloud only"}).click();
  await goProject(page, "Project files");
  await expect(files).toContainText("Weekly notes");
  await expect(files).not.toContainText("Quick sheets");
  await expect(files).not.toContainText("Unique local");
  await expect(page.getByRole("button",{name:"New note",exact:true})).toBeDisabled();
  await page.setViewportSize({width:760,height:520});
  await expect(page.getByRole("button",{name:"App settings",exact:true})).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({path:`test-results/navigation-project-${testInfo.project.name}.png`});
  await page.getByRole("button",{name:"Close project Cloud only",exact:true}).click();
  await page.getByRole("button",{name:"Close project Empty project",exact:true}).click();
  await page.getByRole("button",{name:"Close project Local only",exact:true}).click();
  await expect(page.getByLabel("Selected project")).toHaveCount(0);
  await expect(nav.getByRole("button",{name:"Project files",exact:true})).toHaveCount(0);
  await expect(scope).toHaveText("Everywhere");
  await expect(files).toContainText("Quick sheets");
  await expect(files).toContainText("Unique local");
  await page.screenshot({path:`test-results/navigation-all-${testInfo.project.name}.png`});
});

test("All files and All tasks keep every registered source when opening, editing and creating across folders", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("test-projects",JSON.stringify({active:null,library:null,revision:"legacy",projects:[{id:"both",name:"Both",description:"",color:"blue",pinned:false,archived:false,folders:["/test/Fieldnotes","/test/Projects"],defaultFolder:"/test/Fieldnotes"}]}));
  });
  await page.goto("/"); await page.reload();
  await page.evaluate(() => {const app=(window as any).__test;app.files["Plan.md"]="# Field plan\n- [ ] Field task";app.secondFiles["Plan.md"]="# Research plan\n- [ ] Research task";});
  await goGlobal(page, "All files");
  await page.getByRole("button",{name:"Refresh files",exact:true}).click();
  const files=page.getByRole("region",{name:"Notes overview"});
  await expect(files).toContainText("Fieldnotes/Plan.md");
  await expect(files).toContainText("Projects/Plan.md");
  await files.getByRole("button",{name:"Plan",exact:true}).filter({hasText:"Projects/Plan.md"}).click();
  await expect(page.locator(".ProseMirror")).toContainText("Research plan");
  await expect(files).toContainText("Fieldnotes/Plan.md");
  await expect(page.locator(".omnibox-trigger .omnibox-scope")).toHaveText("Everywhere");
  await goGlobal(page, "All tasks");
  await expect(page.getByRole("checkbox",{name:"Complete: Field task",exact:true})).toBeVisible();
  await page.getByRole("checkbox",{name:"Complete: Research task",exact:true}).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.secondFiles["Plan.md"])).toContain("[x] Research task");
  expect(await page.evaluate(() => (window as any).__test.files["Plan.md"])).toContain("[ ] Field task");
  await goGlobal(page, "All files");
  await page.getByRole("combobox",{name:"New note folder",exact:true}).selectOption("/test/Fieldnotes");
  await page.getByRole("button",{name:"New note",exact:true}).click();
  await page.getByRole("textbox",{name:"Note name",exact:true}).fill("Chosen destination");
  await page.getByRole("button",{name:"Create note",exact:true}).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Chosen destination.md"])).toBeDefined();
  expect(await page.evaluate(() => (window as any).__test.secondFiles["Chosen destination.md"])).toBeUndefined();
});


test("navigation badges keep global and project counts independent and ignore search filters", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("test-projects", JSON.stringify({ library: null, revision: "legacy", active: "research", projects: [
      { id: "research", name: "Research", description: "", color: "blue", pinned: false, archived: false, defaultFolder: "/test/Projects", folders: ["/test/Projects"] },
      { id: "old", name: "Archived", description: "", color: "sage", pinned: false, archived: true, defaultFolder: "/test/Fieldnotes", folders: ["/test/Fieldnotes"] },
    ] }));
  });
  await page.goto("/");
  await page.reload();
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const count = (name: string) => nav.getByRole("button", { name, exact: true }).locator(".topbar-badge");
  await expect(count("Projects")).toHaveText("1");
  await expect(count("All files")).toHaveText("7");
  await expect(count("reMarkable")).toHaveText("0");
  await page.evaluate(() => (window as any).__test.external("Welcome.md", "# Local\n- [ ] Local task\n- [x] Finished task"));
  await expect(count("All tasks")).toHaveText("2");
  await openSelectedProject(page);
  await expect(count("Project files")).toHaveText("4");
  await expect(count("Project tasks")).toHaveText("1");
  await goProject(page, "Project files");
  await page.getByPlaceholder("Search names or content").fill("Research");
  await expect(count("Project files")).toHaveText("4");
  await goProject(page, "Project tasks");
  await page.getByRole("checkbox", { name: "Complete: Compare the sources", exact: true }).click();
  await expect(count("Project tasks")).toHaveText("0");
  await nav.getByRole("button", { name: "Home", exact: true }).click();
  await expect(count("All tasks")).toHaveText("1");
  await expect(count("All files")).toHaveText("7");
  await openSelectedProject(page);
  await expect(count("Project files")).toHaveText("4");
});

test("navigation badges refresh reMarkable documents without downloading pages and mark unread tasks", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const count = (name: string) => nav.getByRole("button", { name, exact: true }).locator(".topbar-badge");
  await expect(count("All files")).toHaveText("3");
  await expect(count("All tasks")).toHaveText("0");
  await page.evaluate(() => { (window as any).__test.remarkable.connected = true; });
  await goGlobal(page, "reMarkable");
  await expect(count("reMarkable")).toHaveText("3");
  await expect(count("All files")).toHaveText("6");
  await expect(count("All tasks")).toHaveText("0+");
  expect(await page.evaluate(() => (window as any).__test.remarkable.calls.filter((call: string) => call.startsWith("remarkable_preview")))).toEqual([]);
  await page.evaluate((data) => { (window as any).__test.remarkable.pageData = [data, data, data, data]; }, readFileSync(new URL("./fixtures/remarkable/v6-sample.rm", import.meta.url)).toString("base64"));
  await goGlobal(page, "All tasks");
  await expect(count("All tasks")).toHaveText("8");
  await goGlobal(page, "reMarkable");
  await page.evaluate(() => { const rm = (window as any).__test.remarkable; rm.items = rm.items.filter((item: any) => item.id !== "inbox"); });
  await page.getByRole("button", { name: "Refresh reMarkable", exact: true }).click();
  await expect(count("reMarkable")).toHaveText("2");
  await expect(count("All files")).toHaveText("5");
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(count("reMarkable")).toHaveText("0");
  await expect(count("All files")).toHaveText("3");
  await expect(count("All tasks")).toHaveText("0");
});


test("navigation badges include linked reMarkable folders without double-counting their tasks", async ({ page }) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("test-projects")) return;
    localStorage.setItem("test-projects", JSON.stringify({ library: null, revision: "legacy", active: "notebooks", projects: [
      { id: "notebooks", name: "Notebooks", description: "", color: "rose", pinned: false, archived: false, defaultFolder: null, folders: [], remarkableFolders: [{ id: "work", name: "Work" }] },
    ] }));
  });
  await page.goto("/"); await page.reload();
  await page.evaluate((data) => { const rm = (window as any).__test.remarkable; rm.connected = true; rm.pageData = [data, data, data, data]; window.dispatchEvent(new Event("notesdive-remarkable-changed")); }, readFileSync(new URL("./fixtures/remarkable/v6-sample.rm", import.meta.url)).toString("base64"));
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const count = (name: string) => nav.getByRole("button", { name, exact: true }).locator(".topbar-badge");
  await expect(count("All files")).toHaveText("6");
  await openSelectedProject(page);
  await expect(count("Project files")).toHaveText("2");
  await expect(count("Project tasks")).toHaveText("0+");
  await goProject(page, "Project tasks");
  await expect(count("Project tasks")).toHaveText("6");
  await nav.getByRole("button", { name: "Home", exact: true }).click();
  await expect(count("All tasks")).toHaveText("6+");
  await goGlobal(page, "All tasks");
  await expect(count("All tasks")).toHaveText("8");
  await openSelectedProject(page);
  await expect(count("Project tasks")).toHaveText("6");
});


test("project tabs keep multiple projects open, switch scope, persist and close individually", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("test-projects")) return;
    const base = { description: "", pinned: false, archived: false };
    localStorage.setItem("test-projects", JSON.stringify({ library: null, revision: "legacy", active: "field", projects: [
      { ...base, id: "field", name: "Field work", color: "rose", folders: ["/test/Fieldnotes"], defaultFolder: "/test/Fieldnotes" },
      { ...base, id: "research", name: "Research", color: "blue", folders: ["/test/Projects"], defaultFolder: "/test/Projects" },
    ] }));
  });
  await page.goto("/"); await page.reload();
  const nav = mainNav(page);
  const tabs = nav.locator('.topbar-tab[role="group"]');
  await expect(page.locator(".app-topbar")).toHaveCSS("height", "48px");
  await goGlobal(page, "Projects");
  await page.locator(".project-select").filter({ hasText: "Research" }).click();
  await expect(tabs).toHaveCount(2);
  await goProject(page, "Project files");
  await expect(nav.getByRole("button", { name: "Project files", exact: true }).locator(".topbar-badge")).toHaveText("4");
  await nav.getByRole("button", { name: "Open project Field work", exact: true }).click();
  await expect(nav.getByRole("button", { name: "Project files", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("button", { name: "Project files", exact: true }).locator(".topbar-badge")).toHaveText("3");
  await expect(nav.getByRole("button", { name: "Open project Field work", exact: true })).toHaveAttribute("aria-current", "true");
  await expect(nav.getByRole("button", { name: "Open project Research", exact: true })).not.toHaveAttribute("aria-current", "true");
  await nav.getByRole("button", { name: "Close project Research", exact: true }).click();
  await expect(tabs).toHaveCount(1);
  await expect(page.getByLabel("Selected project")).toContainText("Field work");
  await goGlobal(page, "Projects");
  await page.locator(".project-select").filter({ hasText: "Research" }).click();
  await nav.getByRole("button", { name: "Open project Field work", exact: true }).click();
  await page.reload();
  await expect(tabs).toHaveCount(2);
  await nav.getByRole("button", { name: "Open project Research", exact: true }).click();
  await expect(page.getByLabel("Selected project")).toContainText("Research");
  await page.setViewportSize({ width: 760, height: 520 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await goGlobal(page, "All tasks");
  await nav.getByRole("button", { name: "Open project Research", exact: true }).click();
  await expect(nav.getByRole("button", { name: "Project tasks", exact: true })).toHaveAttribute("aria-current", "page");
  await page.screenshot({ path: `test-results/multiple-project-tabs-${testInfo.project.name}.png` });
  await nav.getByRole("button", { name: "Close project Research", exact: true }).click();
  await expect(tabs).toHaveCount(1);
  await expect(page.getByLabel("Selected project")).toContainText("Field work");
  await nav.getByRole("button", { name: "Close project Field work", exact: true }).click();
  await expect(tabs).toHaveCount(0);
  await page.reload();
  await expect(tabs).toHaveCount(0);
  await nav.getByRole("button", { name: "Home", exact: true }).click();
  await openProject(page, "Research");
  await expect(tabs).toHaveCount(1);
  await expect(page.getByLabel("Selected project")).toContainText("Research");
  await nav.getByRole("button", { name: "Home", exact: true }).click();
  await expect(nav.getByRole("button", { name: "All files", exact: true }).locator(".topbar-badge")).toHaveText("7");
});

test("project tabs stay with their library and archived projects leave the top bar", async ({ page }) => {
  await page.goto("/");
  await createResearchProject(page);
  const nav = mainNav(page);
  const tabs = nav.locator('.topbar-tab[role="group"]');
  await expect(nav).toContainText("Research project");
  await showSettings(page);
  await page.getByRole("combobox", { name: "Current library" }).selectOption("");
  await expect(tabs).toHaveCount(0);
  await page.getByRole("combobox", { name: "Current library" }).selectOption("/test/libraries/Test library");
  await expect(nav).toContainText("Research project");
  await nav.getByRole("button", { name: "Open project Research project", exact: true }).click();
  await page.getByRole("button", { name: "Archive project", exact: true }).click();
  await expect(tabs).toHaveCount(0);
  await page.reload();
  await expect(tabs).toHaveCount(0);
});


test("the + button and ⌘P open a project picker that adds a tab without leaving the current view", async ({ page }) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("test-projects")) return;
    const base = { description: "", pinned: false, archived: false };
    localStorage.setItem("test-projects", JSON.stringify({ library: null, revision: "legacy", active: "field", projects: [
      { ...base, id: "field", name: "Field work", color: "rose", folders: ["/test/Fieldnotes"], defaultFolder: "/test/Fieldnotes" },
      { ...base, id: "research", name: "Research", color: "blue", folders: ["/test/Projects"], defaultFolder: "/test/Projects" },
      { ...base, id: "old", name: "Old work", color: "sage", archived: true, folders: [], defaultFolder: null },
    ] }));
  });
  await page.goto("/"); await page.reload();
  const nav = mainNav(page);
  await goGlobal(page, "Projects");
  await page.getByRole("button", { name: "Open another project (⌘P)" }).click();
  const picker = page.getByRole("dialog", { name: "Open a project" });
  await expect(picker.getByRole("option")).toHaveCount(2);
  await expect(picker).not.toContainText("Old work");
  await picker.getByRole("combobox", { name: "Find a project" }).fill("res");
  await expect(picker.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(picker).toHaveCount(0);
  await expect(page.getByLabel("Selected project")).toContainText("Research");
  await expect(nav.locator('.topbar-tab[role="group"]')).toHaveCount(2);
  await page.keyboard.press("ControlOrMeta+p");
  await expect(picker.getByRole("option", { name: /Research/ })).toContainText("open");
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open another project (⌘P)" })).toBeFocused();
  await page.keyboard.press("ControlOrMeta+p");
  await picker.getByRole("button", { name: "Manage projects" }).click();
  await expect(nav.getByRole("button", { name: "Projects", exact: true })).toHaveAttribute("aria-current", "page");
});

test("the selected project tab stays in view when many projects are open", async ({ page }) => {
  await page.addInitScript(() => {
    const projects = Array.from({ length: 8 }, (_, index) => ({ id: `project-${index}`, name: `Project ${index}`, description: "", color: "sage", pinned: false, archived: false, folders: [], defaultFolder: null }));
    if (!localStorage.getItem("test-projects")) localStorage.setItem("test-projects", JSON.stringify({ library: null, revision: "legacy", active: "project-7", projects }));
    localStorage.setItem("notesdive-open-projects", JSON.stringify({ null: projects.map((project) => project.id) }));
  });
  await page.setViewportSize({ width: 760, height: 520 });
  await page.goto("/"); await page.reload();
  const nav = mainNav(page);
  await expect(nav.locator('.topbar-tab[role="group"]')).toHaveCount(8);
  await expect(nav.getByRole("button", { name: "Open project Project 7", exact: true })).toBeInViewport();
  const more = page.getByRole("button", { name: /^Show \d+ more project tabs on the left$/ });
  await expect(more).toBeVisible();
  await more.click();
  await expect(page.getByRole("button", { name: /^Show \d+ more project tabs$/ })).toBeVisible();
  await goGlobal(page, "Projects");
  await page.locator(".project-select").filter({ hasText: /^Project 0/ }).click();
  await expect(nav.getByRole("button", { name: "Open project Project 0", exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("manual folder sync transfers a note and reports failures and conflicts", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("test-projects", JSON.stringify({ active: "summa", library: null, revision: "legacy", projects: [{
    id: "summa", name: "Summa", description: "", color: "sage", pinned: false, archived: false,
    folders: ["/test/Fieldnotes"], defaultFolder: "/test/Fieldnotes", remarkableFolders: [{ id: "work", name: "3.1 Summa" }],
    remarkableSync: [{ id: "ideas", localFolder: "/test/Fieldnotes", path: "Ideas", remoteParentId: "work", enabled: true }],
  }] })));
  await page.goto("/"); await page.reload();
  await page.evaluate((pdfData) => {
    const original = (window as any).__TAURI_INTERNALS__.invoke;
    (window as any).__syncTest = { fail: false, actions: [] };
    (window as any).__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
      if (command === "remarkable_sync_snapshot") {
        if ((window as any).__syncTest.fail) throw "reMarkable changed during sync. Run sync again.";
        return { id: "snapshot", notes: [{ mapping: { path: "Ideas/test.md", documentId: "be11a099-7c68-4216-94c8-1cc01591717a", pageId: "page", localHash: "", remoteHash: "" }, local: { content: "# Test\n\n- [ ] Check\n", revision: "first" } }], pdfs: [{ path: "Ideas/read.pdf", data: pdfData }, { path: "Ideas/broken.pdf", data: btoa("%PDF-broken") }] };
      }
      if (command === "remarkable_sync_apply") {
        (window as any).__syncTest.actions = args.actions;
        (window as any).__syncTest.pdfActions = args.pdfActions;
        const context = await original("load_projects");
        context.projects[0].remarkableSync[0].state = { files: [], folders: {}, lastSync: 1791144000000 };
        const saved = await original("save_projects", { config: context });
        return { context: saved, uploaded: 1, downloaded: 0, unchanged: 0, createdFolders: 1, conflicts: ["Ideas/test.remarkable-conflict-abc.md"], warnings: [] };
      }
      if (command === "remarkable_sync_cancel") return;
      return original(command, args);
    };
  }, Buffer.from(samplePdf()).toString("base64"));
  await goProject(page, "Project files");
  const tree = page.getByRole("navigation", { name: "File folders" });
  await tree.getByRole("button", { name: "Toggle folder Fieldnotes", exact: true }).click();
  await tree.getByRole("button", { name: "Folder Fieldnotes/Ideas", exact: true }).click();
  await page.getByRole("button", { name: "Sync setup for Ideas", exact: true }).click();
  const dialog = page.getByRole("dialog"); await dialog.getByRole("button", { name: "Sync now", exact: true }).click();
  await expect(dialog).toContainText("1 sent · 0 received · 0 up to date");
  await expect(dialog).toContainText("1 folders created on reMarkable.");
  await expect(dialog).toContainText("Sync never deletes files or folders on either device.");
  await expect(dialog).toContainText("Ideas/test.remarkable-conflict-abc.md");
  const actions = await page.evaluate(() => (window as any).__syncTest.actions);
  expect(actions[0].action).toBe("upload"); expect(Buffer.from(actions[0].data, "base64").subarray(0, 43).toString()).toContain("reMarkable .lines file, version=6");
  const pdfActions = await page.evaluate(() => (window as any).__syncTest.pdfActions);
  expect(pdfActions[0]).toEqual({ path: "Ideas/read.pdf", pageCount: 1, error: null });
  expect(pdfActions[1].error).toBeTruthy();
  await page.evaluate(() => { (window as any).__syncTest.fail = true; });
  await dialog.getByRole("button", { name: "Sync now", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("reMarkable changed during sync");
  await expect(dialog.getByRole("button", { name: "Sync now", exact: true })).toBeEnabled();
});

test("folder sync cloud twin opens the shared setup from its tree icon", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("test-projects", JSON.stringify({ active: "summa", library: null, revision: "legacy", projects: [{
    id: "summa", name: "Summa", description: "", color: "sage", pinned: false, archived: false,
    folders: ["/test/Fieldnotes"], defaultFolder: "/test/Fieldnotes", remarkableFolders: [{ id: "work", name: "Work" }],
    remarkableSync: [{ id: "ideas", localFolder: "/test/Fieldnotes", path: "Ideas", remoteParentId: "work", enabled: true,
      state: { files: [], folders: { Ideas: "meetings" } } }],
  }] })));
  await page.goto("/"); await page.reload();
  await page.evaluate(() => { (window as any).__test.remarkable.connected = true; window.dispatchEvent(new Event("notesdive-remarkable-changed")); });
  await goProject(page, "Project files");
  const tree = page.getByRole("navigation", { name: "File folders" });
  await tree.getByRole("button", { name: "Toggle folder Fieldnotes", exact: true }).click();
  await expect(tree.getByRole("button", { name: "Open sync for Fieldnotes/Ideas", exact: true })).toBeVisible();
  await tree.getByRole("button", { name: "Toggle folder reMarkable · Work", exact: true }).click();
  const cloudSync = tree.getByRole("button", { name: "Open sync for reMarkable · Work/Meetings", exact: true });
  await expect(cloudSync).toBeVisible();
  await cloudSync.focus(); await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Ideas, on both devices.");
  await expect(dialog).toContainText("Fieldnotes/Ideas");
  await expect(dialog.getByRole("button", { name: "Sync now", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(cloudSync).toBeFocused();
  await expect(tree.getByRole("button", { name: "Folder reMarkable · Work/Meetings", exact: true })).toHaveAttribute("aria-current", "page");
  await page.getByRole("switch", { name: "Sync Ideas with reMarkable", exact: true }).click();
  await dialog.getByRole("button", { name: "Pause sync", exact: true }).click();
  await expect(cloudSync).toHaveCount(0);
  await expect(tree.getByRole("button", { name: "Open sync for Fieldnotes/Ideas", exact: true })).toHaveCount(0);
});

test("list toolbar converts existing lists and preserves nested items", async ({ page }) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  await replaceFixture(page, "1. First\n2. Second\n   1. Nested\n3. Third\n");
  const editor = page.getByRole("textbox", { name: "Visual editor" });
  await expect(editor).toBeEditable();
  await editor.locator("p").filter({ hasText: /^Second$/ }).click();
  await page.getByRole("button", { name: "Bullet list", exact: true }).click();
  await expect(editor.locator(":scope > ul > li")).toHaveCount(3);
  await expect(editor.locator("ul ol > li")).toHaveText("Nested");
  await page.getByRole("button", { name: "Numbered list", exact: true }).click();
  await expect(editor.locator(":scope > ol > li")).toHaveCount(3);
  await editor.locator("p").filter({ hasText: /^Nested$/ }).click();
  await page.getByRole("button", { name: "Bullet list", exact: true }).click();
  await expect(editor.locator("ol ul > li")).toHaveText("Nested");
  await expect(editor.locator(":scope > ol > li")).toHaveCount(3);
  await page.getByRole("button", { name: "Save note" }).click();
  expect(await diskContent(page)).toMatch(/[-*] Nested/);
});


test("clipboard screenshots paste into both editors as local Markdown images", async ({ page }) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  await replaceFixture(page, "Screenshot here\n");
  const paste = async (label: string) => {
    const editor = page.getByRole("textbox", { name: label, exact: true });
    await editor.click();
    await page.keyboard.press("ControlOrMeta+End");
    await editor.evaluate((element) => {
      const data = new DataTransfer();
      const bytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1cAAAAASUVORK5CYII="), c => c.charCodeAt(0));
      data.items.add(new File([bytes], "Screenshot.png", { type: "image/png" }));
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
  };
  await paste("Visual editor");
  await expect(page.getByRole("textbox", { name: "Visual editor" }).locator(".image-placeholder img")).toHaveCount(1);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Visual editor" }).locator(".image-placeholder")).toHaveCount(0);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Visual editor" }).locator(".image-placeholder img")).toHaveCount(1);
  await page.getByRole("button", { name: "Save note" }).click();
  expect(await diskContent(page)).toContain("![Image](image-test.png)");
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  await replaceFixture(page, "Source screenshot\n");
  // replaceFixture reopens visual mode; switch back to the source editor.
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  await paste("Markdown editor");
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toContainText("![Image](image-test.png)");
  await page.getByRole("button", { name: "Save note" }).click();
  expect(await diskContent(page)).toContain("![Image](image-test.png)");
});


test("project toolbar creates todos and links in project index files and notes in the selected subfolder", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("test-projects", JSON.stringify({ active: "quick", library: null, revision: "legacy", projects: [{ id: "quick", name: "Quick project", description: "", color: "sage", pinned: false, archived: false, folders: ["/test/Fieldnotes", "/test/Projects"], defaultFolder: "/test/Fieldnotes" }] })));
  await page.goto("/"); await page.reload();
  await goGlobal(page, "Projects");
  await page.locator(".project-select").filter({ hasText: /^Quick project/ }).click();
  await page.getByRole("button", { name: "New todo", exact: true }).click();
  await page.getByRole("textbox", { name: "Task", exact: true }).fill("Call the supplier");
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await page.locator(".project-detail").getByRole("tab", { name: /^Tasks/ }).click();
  await expect(page.getByRole("checkbox", { name: "Complete Call the supplier in Fieldnotes" })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__test.files["TODO.md"])).toContain("- [ ] Call the supplier");
  await page.getByRole("button", { name: "New todo", exact: true }).click();
  await page.getByRole("textbox", { name: "Task", exact: true }).fill("Review the quote");
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Task", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__test.files["TODO.md"])).toBe("# Todo\n\n- [ ] Call the supplier\n- [ ] Review the quote\n");
  await page.getByRole("button", { name: "New link", exact: true }).click();
  await page.getByRole("textbox", { name: "Link title", exact: true }).fill("Supplier [catalog]");
  await page.getByRole("textbox", { name: "Link URL", exact: true }).fill("https://example.com/catalog");
  await page.getByRole("button", { name: "Add link", exact: true }).click();
  await page.locator(".project-detail").getByRole("tab", { name: /^Links/ }).click();
  await expect(page.getByRole("link", { name: /Supplier \[catalog\]/ })).toHaveAttribute("href", "https://example.com/catalog");
  expect(await page.evaluate(() => (window as any).__test.files["LINKS.md"])).toContain("https://example.com/catalog");
  await page.getByRole("button", { name: "New link", exact: true }).click();
  await page.getByRole("textbox", { name: "Link title", exact: true }).fill("Contact");
  await page.getByRole("textbox", { name: "Link URL", exact: true }).fill("https://example.com/contact");
  await page.getByRole("button", { name: "Add link", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Link title", exact: true })).toHaveCount(0);
  const links = await page.evaluate(() => (window as any).__test.files["LINKS.md"]);
  expect(links).toContain("https://example.com/catalog");
  expect(links).toContain("https://example.com/contact");
  await page.getByRole("tab", { name: /^Files/ }).click();
  const browser = page.locator(".project-file-browser");
  await browser.getByRole("button", { name: "Toggle folder Fieldnotes", exact: true }).click();
  await browser.getByRole("button", { name: "Folder Fieldnotes/Ideas", exact: true }).click();
  await page.getByRole("button", { name: "New project note", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Note name", exact: true })).toHaveValue("Ideas/");
  await page.getByRole("textbox", { name: "Note name", exact: true }).fill("Ideas/Supplier meeting");
  await page.getByRole("button", { name: "Create note", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__test.files["Ideas/Supplier meeting.md"])).toContain("Supplier meeting");
  expect(await page.evaluate(() => (window as any).__test.files["Supplier meeting.md"])).toBeUndefined();
  await browser.getByRole("button", { name: "Folder Projects", exact: true }).click();
  await page.getByRole("button", { name: "New project note", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Note name", exact: true })).toHaveValue("");
  await page.getByRole("textbox", { name: "Note name", exact: true }).fill("Other root");
  await page.getByRole("button", { name: "Create note", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__test.secondFiles["Other root.md"])).toContain("Other root");
  expect(await page.evaluate(() => (window as any).__test.files["Other root.md"])).toBeUndefined();
});

test("Marp renders themes, directives, speaker notes and local backgrounds without fetching note resources", async ({ page }, testInfo) => {
  const remoteRequests: string[] = [];
  await page.route("https://marp-tracker.invalid/**", (route) => { remoteRequests.push(route.request().url()); return route.abort(); });
  await page.goto("/");
  const markdown = `---
marp: true
theme: gaia
size: 4:3
paginate: true
footer: Workshop
style: |
  @import "https://marp-tracker.invalid/theme.css";
  section h1 { color: #123456; }
  .pdf-toolbar { display: none; }
  section { --tracker: u\\72l(https://marp-tracker.invalid/escaped); }
---
<!-- _class: lead -->
<!-- _paginate: false -->
# Eindkwaliteit en mobiele UI

## Prototype workshop 4

BIM2, week 8

Correcte werking en verzorgde bediening aantonen

<!--
Bespreek **mobiele bediening**.

---

Dit blijft een notitie op dia 1.
-->

---
# Tweede dia

[Workshop website](https://example.com/workshop)

![width:180px Local diagram](diagram.svg)

![bg](diagram.svg)

![Remote image](https://marp-tracker.invalid/image.png)



---
# Derde dia

<!-- _backgroundColor: #112233 -->
<!-- _color: white -->
`;
  await page.evaluate((markdown) => {
    (window as any).__test.external("Workshop.md", markdown);
    (window as any).__test.files["diagram.svg"] = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#81a178"/><circle cx="100" cy="100" r="55" fill="#fff"/></svg>';
  }, markdown);
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Workshop", exact: true }).click();
  await page.getByRole("button", { name: "Focus on document" }).click();
  const viewer = page.getByLabel("Marp slide viewer");
  const title = viewer.getByRole("heading", { name: "Eindkwaliteit en mobiele UI", exact: true });
  await expect(title).toBeVisible();
  await expect(viewer.locator('section[id="1"]')).toHaveCSS("width", "960px");
  await expect(title).toHaveCSS("text-align", "center");
  await expect(title).toHaveCSS("color", "rgb(18, 52, 86)");
  await expect(viewer.locator("section.lead")).toHaveCount(1);
  await expect(viewer.locator(".pdf-toolbar")).toBeVisible();
  await expect(viewer.locator('[data-marpit-pagination]')).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Speaker notes" })).toHaveCount(0);
  await page.getByRole("button", { name: "Show speaker notes" }).click();
  const notes = page.getByRole("complementary", { name: "Speaker notes" });
  await expect(notes).toContainText("Dit blijft een notitie op dia 1.");
  await expect(notes.locator("strong")).toHaveText("mobiele bediening");
  await expect.poll(() => viewer.locator(".marp-slide").evaluate((el) => el.getBoundingClientRect().height <= el.parentElement!.getBoundingClientRect().height + 1)).toBe(true);
  await page.screenshot({ path: `test-results/marp-theme-notes-${testInfo.project.name}.png` });
  await page.getByRole("button", { name: "Next slide" }).click();
  await expect(viewer.getByRole("heading", { name: "Tweede dia", exact: true })).toBeVisible();
  await expect(notes).toContainText("No speaker notes for this slide.");
  await expect(viewer.locator('section[id="2"]')).toHaveAttribute("data-marpit-pagination", "2");
  await expect(viewer.locator('img[data-marp-image="diagram.svg"]')).toHaveAttribute("src", /^data:image\/svg\+xml;base64,/);
  await expect(viewer.locator('img[data-marp-image="diagram.svg"]')).toHaveCSS("width", "180px");
  await expect(viewer.locator("[data-marp-background]")).toHaveCSS("background-image", /data:image\/svg\+xml;base64,/);
  await viewer.getByRole("link", { name: "Workshop website" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.openedWebLink)).toBe("https://example.com/workshop");
  await page.keyboard.press("End");
  await expect(viewer.getByRole("heading", { name: "Derde dia", exact: true })).toBeVisible();
  await expect(viewer.locator('section[id="3"]')).toHaveCSS("background-color", "rgb(17, 34, 51)");
  await page.getByRole("button", { name: "Show slide grid" }).click();
  await expect(viewer.getByRole("button", { name: /^Open slide/ })).toHaveCount(3);
  await viewer.getByRole("button", { name: "Open slide 1", exact: true }).click();
  await expect(title).toBeVisible();
  await page.setViewportSize({ width: 800, height: 620 });
  await expect(title).toBeVisible();
  await expect.poll(() => viewer.locator(".marp-slide").evaluate((element) => {
    const slide = element.getBoundingClientRect();
    const host = element.parentElement!.getBoundingClientRect();
    return slide.left >= host.left - 1 && slide.right <= host.right + 1 && slide.top >= host.top - 1 && slide.bottom <= host.bottom + 1;
  })).toBe(true);
  expect(await page.evaluate(() => (window as any).__test.files["Workshop.md"])).toBe(markdown);
  expect(remoteRequests).toEqual([]);
});

test("Marp lays out split and multiple backgrounds at their specified sizes", async ({ page }) => {
  const slides = [
    { title: "Right 38%", images: "![bg right:38% contain](assets/portrait.svg)", left: 0.62, width: 0.38, sizes: ["contain"], content: { left: 0, width: 0.62 } },
    { title: "Left 30%", images: "![bg left:30% cover](assets/portrait.svg)", left: 0, width: 0.3, sizes: ["cover"], content: { left: 0.3, width: 0.7 } },
    { title: "Left half", images: "![bg left](assets/portrait.svg)", left: 0, width: 0.5, sizes: ["cover"], content: { left: 0.5, width: 0.5 } },
    { title: "Right half", images: "![bg right](assets/portrait.svg)", left: 0.5, width: 0.5, sizes: ["cover"], content: { left: 0, width: 0.5 } },
    { title: "Whole slide", images: "![bg](assets/portrait.svg)", left: 0, width: 1, sizes: ["cover"], content: { left: 0, width: 1 } },
    { title: "Two images", images: "![bg contain](assets/portrait.svg)\n![bg cover](assets/landscape.svg)", left: 0, width: 0.5, sizes: ["contain", "cover"], content: { left: 0, width: 1 } },
  ];
  const markdown = `---\nmarp: true\n---\n${slides.map(({ title, images }) => `# ${title}\n\n${images}`).join("\n\n---\n\n")}`;
  await page.goto("/");
  await page.evaluate((markdown) => {
    const app = (window as any).__test;
    app.files["assets/portrait.svg"] = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="200"><rect width="100" height="200" fill="green"/></svg>';
    app.files["assets/landscape.svg"] = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="blue"/></svg>';
    app.external("Background layout.md", markdown);
  }, markdown);
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Background layout", exact: true }).click();
  await page.getByRole("button", { name: "Focus on document" }).click();
  const viewer = page.getByLabel("Marp slide viewer");

  for (const [index, slide] of slides.entries()) {
    if (index > 0) await viewer.getByRole("button", { name: "Next slide" }).click();
    const heading = viewer.getByRole("heading", { name: slide.title, exact: true });
    await expect(heading).toBeVisible();
    const backgrounds = viewer.locator("[data-marp-background]");
    await expect(backgrounds).toHaveCount(slide.sizes.length);
    for (const [imageIndex, size] of slide.sizes.entries()) {
      const image = backgrounds.nth(imageIndex);
      await expect(image).toHaveCSS("background-image", /data:image\/svg\+xml;base64,/);
      await expect(image).toHaveCSS("background-size", size);
      const geometry = await image.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const surface = element.getRootNode() as ShadowRoot;
        const slide = surface.host.getBoundingClientRect();
        return { left: (bounds.left - slide.left) / slide.width, width: bounds.width / slide.width };
      });
      expect(geometry.left).toBeCloseTo(slide.left + imageIndex * slide.width, 2);
      expect(geometry.width).toBeCloseTo(slide.width, 2);
    }
    const content = await heading.evaluate((element) => {
      const bounds = element.closest("section")!.getBoundingClientRect();
      const slide = (element.getRootNode() as ShadowRoot).host.getBoundingClientRect();
      return { left: (bounds.left - slide.left) / slide.width, width: bounds.width / slide.width };
    });
    expect(content.left).toBeCloseTo(slide.content.left, 2);
    expect(content.width).toBeCloseTo(slide.content.width, 2);
  }
});

test("Marp paints inline SVG diagrams without admitting executable markup", async ({ page }) => {
  const remoteRequests: string[] = [];
  await page.route("https://marp-tracker.invalid/**", (route) => { remoteRequests.push(route.request().url()); return route.abort(); });
  await page.goto("/");
  await page.evaluate(() => {
    (window as any).__test.external("Inline SVG.md", `---
marp: true
---
# Diagram

<svg id="diagram" viewBox="0 0 200 100" width="200" height="100" xmlns="http://www.w3.org/2000/svg" onload="window.svgExecuted=true">
  <defs><marker id="tip" viewBox="0 0 10 10" markerWidth="5" markerHeight="5" refX="10" refY="5" orient="auto"><path d="M 0 0 L 10 5 L 0 10 z" /></marker></defs>
  <g transform="translate(5 5)">
    <rect x="0" y="0" width="100" height="70" rx="4" fill="#243b45" onclick="window.svgExecuted=true" />
    <text x="50" y="40" fill="white" text-anchor="middle"><tspan>Omzet</tspan></text>
    <line x1="110" y1="35" x2="150" y2="35" stroke="#243b45" marker-end="url(#tip)" />
    <circle cx="160" cy="35" r="5" fill="url(https://marp-tracker.invalid/paint#shape)" />
  </g>
  <foreignObject width="20" height="20"><div>HTML inside the SVG</div></foreignObject>
  <script>window.svgExecuted=true</script>
</svg>
`);
  });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Inline SVG", exact: true }).click();
  const diagram = page.getByLabel("Marp slide viewer").locator("svg#diagram");
  await expect(diagram).toHaveAttribute("viewBox", "0 0 200 100");
  await expect(diagram.locator("rect")).toBeVisible();
  await expect(diagram.locator("rect")).toHaveCSS("fill", "rgb(36, 59, 69)");
  await expect(diagram.locator("text tspan")).toHaveText("Omzet");
  await expect(diagram.locator("marker")).toHaveAttribute("markerWidth", "5");
  await expect(diagram.locator("line")).toHaveAttribute("marker-end", "url(#tip)");
  await expect(diagram.locator('circle[fill*="marp-tracker.invalid"]')).toHaveCount(0);
  await expect(diagram.locator("foreignObject, script, [onload], [onclick]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).svgExecuted)).toBeUndefined();
  expect(remoteRequests).toEqual([]);
});

test("Marp renders HTML columns, inline styles and local images without executing HTML or fetching resources", async ({ page }, testInfo) => {
  const remoteRequests: string[] = [];
  await page.route("https://marp-tracker.invalid/**", (route) => { remoteRequests.push(route.request().url()); return route.abort(); });
  await page.goto("/");
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.files["diagram.svg"] = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="green"/></svg>';
    app.external("HTML slides.md", `---
marp: true
style: |
  .twee-kanten { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; }
---
# Jij bepaalt, de AI helpt bouwen

<div class="twee-kanten"><div><h2>Jij houdt de regie</h2><ul><li>Kiest de gebruikershandeling</li><li>Beslist en bewaart</li></ul></div><div><h2>AI helpt bouwen</h2><ul><li>Stelt code en schermen voor</li><li>Helpt een fout onderzoeken</li></ul></div></div>

Een <strong style="color: #c6002a">prompt</strong> is de opdracht die je aan de AI geeft.

<img src="diagram.svg" width="80" onload="window.htmlExecuted=true">
<img src="https://marp-tracker.invalid/image" srcset="https://marp-tracker.invalid/other 2x" onerror="window.htmlExecuted=true">
<div style="background-image:url(https://marp-tracker.invalid/background)"></div>
<a href="https://example.com/html" onclick="window.htmlExecuted=true">HTML website</a>
<script>window.htmlExecuted=true</script>
`);
  });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "HTML slides", exact: true }).click();
  await page.getByRole("button", { name: "Focus on document" }).click();
  const viewer = page.getByLabel("Marp slide viewer");
  const columns = viewer.locator(".twee-kanten");
  await expect(columns).toHaveCSS("display", "grid");
  await expect(columns.locator(":scope > div")).toHaveCount(2);
  await expect(columns.getByRole("heading", { name: "Jij houdt de regie" })).toBeVisible();
  expect(await columns.evaluate((element) => {
    const [left, right] = Array.from(element.children).map((child) => child.getBoundingClientRect());
    return right.left > left.left && Math.abs(right.top - left.top) < 1;
  })).toBe(true);
  await expect(viewer.locator("strong")).toHaveCSS("color", "rgb(198, 0, 42)");
  await expect(viewer.locator('img[data-marp-image="diagram.svg"]')).toHaveAttribute("src", /^data:image\/svg\+xml;base64,/);
  await viewer.getByRole("link", { name: "HTML website" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.openedWebLink)).toBe("https://example.com/html");
  await page.screenshot({ path: testInfo.outputPath("marp-html-columns.png") });
  await page.getByRole("button", { name: "Start presentation", exact: true }).click();
  const presentation = page.getByRole("dialog", { name: "Presentation", exact: true });
  await expect(presentation.locator(".twee-kanten")).toHaveCSS("display", "grid");
  await expect(presentation.getByRole("heading", { name: "AI helpt bouwen", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => (window as any).htmlExecuted)).toBeUndefined();
  expect(remoteRequests).toEqual([]);
});

test("Marp presents fullscreen, hides notes, navigates and returns to editable slides", async ({ page }, testInfo) => {
  const markdown = "---\nmarp: true\ntheme: uncover\nsize: 4:3\n---\n# First slide\n<!-- Private speaker note -->\n---\n# Second slide\n---\n# Third slide";
  await page.goto("/");
  await page.evaluate((text) => (window as any).__test.external("Present.md", text), markdown);
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Present", exact: true }).click();
  const viewer = page.getByLabel("Marp slide viewer");
  await expect(viewer.getByRole("heading", { name: "First slide" })).toBeVisible();
  await viewer.getByRole("button", { name: "Show speaker notes" }).click();
  await expect(page.getByRole("complementary", { name: "Speaker notes" })).toContainText("Private speaker note");
  await viewer.getByRole("button", { name: "Next slide" }).click();
  await viewer.getByRole("button", { name: "Show slide grid" }).click();
  await viewer.getByRole("button", { name: "Start presentation" }).click();
  const presentation = page.getByRole("dialog", { name: "Presentation", exact: true });
  await expect(presentation.getByRole("heading", { name: "Second slide" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__test.fullscreen.active)).toBe(true);
  await expect(page.getByRole("complementary", { name: "Speaker notes" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit Markdown", exact: true })).toHaveCount(0);
  expect(await presentation.boundingBox()).toEqual({ x: 0, y: 0, width: 1280, height: 820 });
  await expect.poll(() => presentation.locator(".marp-slide").evaluate((element) => {
    const slide = element.getBoundingClientRect();
    return slide.left >= -1 && slide.right <= innerWidth + 1 && slide.top >= -1 && slide.bottom <= innerHeight + 1;
  })).toBe(true);
  await page.keyboard.press("Space");
  await expect(presentation.getByRole("heading", { name: "Third slide" })).toBeVisible();
  await expect(presentation.getByRole("button", { name: "Next slide" })).toBeDisabled();
  await page.keyboard.press("ArrowRight");
  await expect(presentation.getByRole("heading", { name: "Third slide" })).toBeVisible();
  await page.keyboard.press("Shift+Space");
  await expect(presentation.getByRole("heading", { name: "Second slide" })).toBeVisible();
  await page.keyboard.press("Home");
  await expect(presentation.getByRole("heading", { name: "First slide" })).toBeVisible();
  await expect(presentation.getByRole("button", { name: "Previous slide" })).toBeDisabled();
  await page.keyboard.press("PageDown");
  await expect(presentation.getByRole("heading", { name: "Second slide" })).toBeVisible();
  await expect(presentation.locator(".marp-presentation-controls")).toHaveCSS("opacity", "0");
  await page.screenshot({ path: `test-results/marp-fullscreen-${testInfo.project.name}.png` });
  await page.mouse.move(20, 20);
  await expect(presentation.locator(".marp-presentation-controls")).toHaveCSS("opacity", "1");
  await page.keyboard.press("Escape");
  await expect(presentation).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).__test.fullscreen.calls)).toEqual([true, false]);
  await expect(viewer.getByRole("heading", { name: "Second slide" })).toBeVisible();
  await expect(viewer.getByRole("button", { name: "Start presentation" })).toBeFocused();
  // Entering from an already fullscreen window keeps that window fullscreen.
  await page.evaluate(() => { (window as any).__test.fullscreen.active = true; });
  await viewer.getByRole("button", { name: "Start presentation" }).click();
  await page.keyboard.press("Shift+Tab");
  await expect(presentation.getByRole("button", { name: "Exit presentation" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(presentation).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__test.fullscreen.active)).toBe(true);
  expect(await page.evaluate(() => (window as any).__test.fullscreen.calls)).toEqual([true, false]);
  await page.getByRole("button", { name: "Edit Markdown", exact: true }).click();
  await expect(page.locator(".cm-editor")).toContainText("Private speaker note");
  expect(await page.evaluate(() => (window as any).__test.files["Present.md"])).toBe(markdown);
});

test("Marp restores the viewer on fullscreen failure and on closing during entry", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.external("Present.md", "---\nmarp: true\n---\n# Presentation");
    app.fullscreen.fail = true;
  });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Present", exact: true }).click();
  const start = page.getByRole("button", { name: "Start presentation" });
  await start.click();
  await expect(page.getByRole("alert")).toContainText("Could not start fullscreen presentation");
  await expect(page.getByRole("dialog", { name: "Presentation", exact: true })).toHaveCount(0);
  expect(await page.locator("#root").evaluate((element) => (element as HTMLElement).inert)).toBe(false);
  await page.evaluate(() => { const fs = (window as any).__test.fullscreen; fs.fail = false; fs.delay = true; });
  await start.click();
  await expect.poll(() => page.evaluate(() => !!(window as any).__test.fullscreen.finish)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Presentation", exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).__test.fullscreen.finish());
  await expect.poll(() => page.evaluate(() => (window as any).__test.fullscreen.calls)).toEqual([true, false]);
  await expect(start).toBeFocused();
});

test("Marp supports default and uncover themes and keeps malformed CSS editable", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => (window as any).__test.external("Themes.md", "---\nmarp: true\ntheme: default\n---\n# Theme preview"));
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Themes", exact: true }).click();
  const title = page.getByRole("heading", { name: "Theme preview", exact: true });
  await expect(title).toBeVisible();
  const defaultFont = await title.evaluate((element) => getComputedStyle(element).fontFamily);
  await page.evaluate(() => (window as any).__test.external("Themes.md", "---\nmarp: true\ntheme: uncover\n---\n# Theme preview"));
  await expect(title).toHaveCSS("text-align", "center");
  expect(await title.evaluate((element) => getComputedStyle(element).fontFamily)).not.toBe(defaultFont);
  await page.evaluate(() => (window as any).__test.external("Themes.md", "---\nmarp: true\nstyle: |\n  section { color: ; }}\n---\n# Invalid CSS"));
  await expect(page.getByRole("heading", { name: "Invalid CSS", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit Markdown", exact: true }).click();
  await expect(page.locator(".cm-editor")).toContainText("Invalid CSS");
});

test("Marp themes are shared through the library folder, can be reloaded and preserve notes", async ({ page }, testInfo) => {
  await page.goto("/");
  await createLibrary(page, "Work");
  const themes = page.getByRole("region", { name: "Presentation themes" });
  await expect(themes).toContainText("/test/libraries/Work/themes");
  await expect(themes).toContainText("No custom themes yet");
  const markdown = "---\nmarp: true\ntheme: workshop\n---\n# Shared theme";
  await page.evaluate((markdown) => {
    const app = (window as any).__test;
    app.libraryFiles["/test/libraries/Work"] = { "themes/workshop.css": '/* @theme workshop */\n@import "default";\nsection h1 { color: #be1234; }\nsection { background: #eef5ec; }' };
    app.external("Shared slides.md", markdown);
  }, markdown);
  await themes.getByRole("button", { name: "Reload library themes" }).click();
  await expect(themes).toContainText("workshop.css");
  await expect(themes).toContainText("theme: workshop");
  await page.screenshot({ path: `test-results/library-themes-${testInfo.project.name}.png` });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Shared slides", exact: true }).click();
  const title = page.getByRole("heading", { name: "Shared theme", exact: true });
  await expect(title).toHaveCSS("color", "rgb(190, 18, 52)");
  await page.evaluate(() => { (window as any).__test.libraryFiles["/test/libraries/Work"]["themes/workshop.css"] = '/* @theme workshop */\n@import "default";\nsection h1 { color: #123456; }'; });
  await page.getByRole("button", { name: "Reload presentation theme" }).click();
  await expect(title).toHaveCSS("color", "rgb(18, 52, 86)");
  await page.evaluate(() => { (window as any).__test.libraryFiles["/test/libraries/Work"]["themes/workshop.css"] += '/*' + ' '.repeat(8 * 1024 * 1024) + '*/'; });
  await page.getByRole("button", { name: "Reload presentation theme" }).click();
  await expect(title).toHaveCSS("color", "rgb(18, 52, 86)");
  await expect(page.locator(".marp-theme-status")).toHaveCount(0);
  await page.evaluate(() => { (window as any).__test.libraryFiles["/test/libraries/Work"]["themes/workshop.css"] += ' '.repeat(8 * 1024 * 1024); });
  await page.getByRole("button", { name: "Reload presentation theme" }).click();
  const themeStatus = page.getByRole("status").filter({ hasText: 'Theme "workshop" could not be loaded' });
  await expect(themeStatus).toContainText("exceeds the 16 MiB limit");
  await expect(themeStatus).toContainText("/test/libraries/Work/themes/workshop.css");
  await expect(themeStatus).toContainText("Showing the default theme");
  await page.evaluate(() => { delete (window as any).__test.libraryFiles["/test/libraries/Work"]["themes/workshop.css"]; });
  await page.getByRole("button", { name: "Reload presentation theme" }).click();
  await expect(page.getByRole("status").filter({ hasText: 'Theme "workshop" not found' })).toContainText("Showing the default theme");
  await expect(title).toBeVisible();
  expect(await page.evaluate(() => (window as any).__test.files["Shared slides.md"])).toBe(markdown);
  await showSettings(page);
  await page.evaluate(() => (window as any).__test.themeFolders.delete("/test/libraries/Work"));
  await themes.getByRole("button", { name: "Reload library themes" }).click();
  await themes.getByRole("button", { name: "Create themes folder" }).click();
  await expect(themes).toContainText("No custom themes yet");
  expect(await page.evaluate(() => (window as any).__test.themeFolders.has("/test/libraries/Work"))).toBe(true);
});

test("Marp companion theme images load from the CSS folder, reload and work fullscreen", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => { if (request.url().startsWith("https://example.com/")) requests.push(request.url()); });
  await page.goto("/");
  await createLibrary(page, "Work");
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.libraryFiles["/test/libraries/Work"] = {
      "themes/workshop.css": '/* @theme workshop */\n@import "default"; section { background-image: url("workshop/background.svg"), url("https://example.com/track.png"); background-size: cover; }',
      "themes/workshop/background.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#eef5ec"/></svg>',
    };
    app.external("Shared graphics.md", "---\nmarp: true\ntheme: workshop\n---\n# Local theme artwork");
  });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Shared graphics", exact: true }).click();
  const viewer = page.getByLabel("Marp slide viewer");
  await expect(viewer.locator("section")).toHaveCSS("background-image", /data:image\/svg\+xml;base64,/);
  const original = await viewer.locator("section").evaluate((element) => getComputedStyle(element).backgroundImage);
  await viewer.getByRole("button", { name: "Start presentation" }).click();
  const presentation = page.getByRole("dialog", { name: "Presentation", exact: true });
  await expect(presentation.locator("section")).toHaveCSS("background-image", /data:image\/svg\+xml;base64,/);
  await page.keyboard.press("Escape");
  await page.evaluate(() => { (window as any).__test.libraryFiles["/test/libraries/Work"]["themes/workshop/background.svg"] = '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#123456"/></svg>'; });
  await viewer.getByRole("button", { name: "Reload presentation theme" }).click();
  await expect.poll(() => viewer.locator("section").evaluate((element) => getComputedStyle(element).backgroundImage)).not.toBe(original);
  await page.evaluate(() => { delete (window as any).__test.libraryFiles["/test/libraries/Work"]["themes/workshop/background.svg"]; });
  await viewer.getByRole("button", { name: "Reload presentation theme" }).click();
  await expect(viewer.getByRole("status")).toContainText("theme images are unavailable");
  await expect(viewer.getByRole("heading", { name: "Local theme artwork" })).toBeVisible();
  expect(requests).toEqual([]);
});

test("day overview groups real Markdown actions and saved tag streams filter them", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as any).__test.external("Cockpit.md", "# Cockpit\n\n- [ ] Overdue decision [due:: 2000-01-01] #decisions\n- [ ] Waiting on input [stage:: blocked] #review\n- [ ] High priority action [priority:: high] #decisions\n- [x] Completed decision [due:: 2000-01-01] #decisions\n");
  });
  const overview = page.getByRole("region", { name: "Day overview" });
  const heading = page.locator(".home-day-heading");
  const overdue = overview.getByRole("region", { name: "Overdue" });
  await expect(overdue.getByRole("checkbox")).toHaveCount(1);
  await expect(overdue).toContainText("Overdue decision");
  await expect(overdue).toContainText("Cockpit");
  await expect(heading).toContainText("1 overdue");
  const progress = overview.getByRole("region", { name: "In progress" });
  await expect(progress).toContainText("Waiting on input");
  await expect(progress).toContainText("Blocked");
  await expect(overview).not.toContainText("Completed decision");
  await expect(overview.getByRole("button", { name: /Later or no date/ })).toBeVisible();
  const streams = page.locator(".home-streams");
  await expect(streams).toHaveAttribute("open", "");
  await streams.getByRole("button", { name: "Add stream" }).click();
  await streams.getByRole("textbox", { name: "Stream name" }).fill("Decisions");
  await streams.getByRole("textbox", { name: "Stream task tag" }).fill("#decisions");
  await streams.getByRole("button", { name: "Save stream" }).click();
  await expect(streams.getByRole("button", { name: "Decisions", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(streams.locator(".home-stream-list")).toContainText("Overdue decision");
  await expect(streams.locator(".home-stream-list")).toContainText("High priority action");
  await expect(streams.locator(".home-stream-list")).not.toContainText("Waiting on input");
  await expect(streams.locator(".home-stream-list")).not.toContainText("Completed decision");
  await overdue.getByRole("checkbox", { name: "Complete Overdue decision", exact: true }).click();
  await expect(heading).toContainText("nothing overdue");
  expect(await page.evaluate(() => (window as any).__test.files["Cockpit.md"])).toContain("- [x] Overdue decision [due:: 2000-01-01] #decisions");
  await page.reload();
  await expect(streams.getByRole("button", { name: "Decisions", exact: true })).toBeVisible();
  await streams.getByRole("button", { name: "Decisions", exact: true }).click();
  await streams.getByRole("button", { name: "Remove this stream" }).click();
  await expect(streams.getByRole("button", { name: "Decisions", exact: true })).toHaveCount(0);
  await expect(streams.getByRole("button", { name: "Recent work", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("Home suggests tasks from recent files, plans them with one click and groups unplanned work by project", async ({ page }) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("test-projects")) return;
    localStorage.setItem("test-projects", JSON.stringify({ library: null, revision: "legacy", active: null, projects: [
      { id: "research", name: "Research", description: "", color: "blue", pinned: false, archived: false, folders: ["/test/Projects"], defaultFolder: "/test/Projects" },
    ] }));
  });
  await page.goto("/");
  await page.reload();
  await page.evaluate(() => { (window as any).__test.secondFiles["Plan.md"] = "# Plan\n- [ ] Write the intro\n- [ ] Check sources #work\n"; });
  const today = await page.evaluate(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Refresh files", exact: true }).click();
  await page.getByRole("region", { name: "Notes overview" }).getByRole("button", { name: "Plan", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText("Write the intro");
  await page.getByRole("button", { name: "Home", exact: true }).click();
  const overview = page.getByRole("region", { name: "Day overview" });
  const upNext = overview.getByRole("region", { name: "Up next" });
  await expect(upNext).toContainText("Write the intro");
  await expect(upNext).toContainText("Check sources");
  await upNext.getByRole("button", { name: "Due today: Write the intro" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.secondFiles["Plan.md"])).toContain(`- [ ] Write the intro [due:: ${today}]`);
  await expect(overview.getByRole("region", { name: "Today" })).toContainText("Write the intro");
  await upNext.getByRole("button", { name: "Doing: Check sources" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.secondFiles["Plan.md"])).toContain("- [ ] Check sources #work [stage:: doing]");
  await expect(overview.getByRole("region", { name: "In progress" })).toContainText("Check sources");
  const continueList = page.getByRole("region", { name: "Continue" });
  await expect(continueList.getByRole("button").first()).toContainText("Plan");
  await expect(continueList.getByRole("button").first()).toContainText("Research");
  await continueList.getByRole("button").first().click();
  await expect(page.getByLabel("Selected project")).toContainText("Research");
  await expect(mainNav(page).getByRole("button", { name: "Project files", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".ProseMirror")).toContainText("Write the intro");
  await page.getByRole("button", { name: "Home", exact: true }).click();
  const projects = overview.getByRole("region", { name: "Unplanned by project" });
  await expect(projects.getByRole("article", { name: "Research" })).toContainText("open");
  await projects.getByRole("article", { name: "Research" }).getByRole("button", { name: /Research/ }).first().click();
  await expect(mainNav(page).getByRole("button", { name: "Project tasks", exact: true })).toHaveAttribute("aria-current", "page");
});

test("Home groups unchecked sources, downloads cloud-only notes on request and removes missing folders", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.files["Cloud/Taken.md"] = "# Taken\n- [ ] Hidden in the cloud\n";
    app.files["Cloud/Lijst.md"] = "# Lijst\n- [ ] Also in the cloud\n";
    app.cloudOnly = ["/test/Fieldnotes/Cloud/Taken.md", "/test/Fieldnotes/Cloud/Lijst.md"];
  });
  await page.reload();
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.files["Cloud/Taken.md"] = "# Taken\n- [ ] Hidden in the cloud\n";
    app.files["Cloud/Lijst.md"] = "# Lijst\n- [ ] Also in the cloud\n";
    app.cloudOnly = ["/test/Fieldnotes/Cloud/Taken.md", "/test/Fieldnotes/Cloud/Lijst.md"];
  });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Refresh files", exact: true }).click();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  const summary = page.locator(".home-warnings > summary");
  await expect(summary).toHaveText("2 not checked");
  await summary.click();
  const warnings = page.locator(".scan-warnings");
  await expect(warnings).toContainText("2 notes are stored in the cloud only");
  await expect(warnings).toContainText("Nothing is changed or downloaded unless you choose an action.");
  await warnings.getByRole("button", { name: "Download 2 files" }).click();
  await expect(page.locator(".document-toast")).toContainText("2 of 2 files from Fieldnotes downloaded.");
  expect(await page.evaluate(() => (window as any).__test.cloudOnly)).toEqual([]);
  await expect(summary).toHaveCount(0);
});

test("day overview keeps undated work in one row and Continue stays short", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.goto("/");
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.external("Scrolling.md", "# Scrolling\n" + Array.from({ length: 40 }, (_, i) => `- [ ] Action ${i}`).join("\n"));
    app.external(".github/ISSUE_TEMPLATE/bug_report.md", "# Bug\n- [ ] Template check [stage:: doing]\n");
    for (let i = 0; i < 20; i++) app.external(`Document ${i}.md`, `# Document ${i}\nExample content`);
  });
  const overview = page.getByRole("region", { name: "Day overview" });
  const later = overview.getByRole("button", { name: /Later or no date/ });
  await expect(later).toContainText(/[4-9]\d tasks/);
  await expect(overview.getByRole("region", { name: "In progress" }).getByRole("checkbox")).toHaveCount(0);
  await expect(overview.getByRole("region", { name: "Unplanned by project" })).toContainText("Action");
  await expect(overview).not.toContainText("Template check");
  expect(await page.getByRole("region", { name: "Continue" }).getByRole("button").count()).toBeGreaterThan(8);
  await page.screenshot({ path: "test-results/home-day-overview.png" });
  await later.click();
  await expect(mainNav(page).getByRole("button", { name: "All tasks", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".task-results")).toContainText("Action 0");
});


test("Files opens a read-only preview; double-click or Edit opens the editor", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("notesdive:open-mode", "preview"));
  await page.goto("/");
  await page.evaluate(() => { (window as any).__test.files["Plan.md"] = "Intro line\n\n- [ ] Draft the plan\n- [x] Done already\n"; });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Refresh files", exact: true }).click();
  const files = page.getByRole("region", { name: "Notes overview" });
  await expect(files.getByRole("button", { name: "Plan", exact: true })).toContainText("1 task");
  await files.getByRole("button", { name: "Plan", exact: true }).click();
  const preview = page.getByRole("region", { name: "Document preview" });
  await expect(preview.getByRole("heading", { name: "Plan", exact: true })).toBeVisible();
  await expect(preview).toContainText("1 open task");
  await expect(preview).toContainText("Intro line");
  await expect(page.getByRole("textbox", { name: "Visual editor" })).toHaveCount(0);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText("Intro line");
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(preview).toBeVisible();
  await preview.locator(".document-preview-body").dblclick();
  await expect(page.locator(".ProseMirror")).toContainText("Intro line");
  await files.getByRole("button", { name: "Welcome", exact: true }).click();
  await expect(preview).toBeVisible();
  await files.getByRole("button", { name: "Welcome", exact: true }).dblclick();
  await expect(page.locator(".ProseMirror")).toBeVisible();
  await page.getByRole("combobox", { name: "Open files in" }).selectOption("edit");
  await files.getByRole("button", { name: "Plan", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText("Intro line");
  await page.screenshot({ path: "test-results/files-preview.png" });
});

test("a folder that only holds subfolders lists the files inside them", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { (window as any).__test.files["Nest/Inner/Only.md"] = "# Only"; });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Refresh files", exact: true }).click();
  const folders = page.getByRole("navigation", { name: "File folders" });
  await folders.getByRole("button", { name: "Toggle folder Fieldnotes", exact: true }).click();
  await folders.getByRole("button", { name: "Folder Fieldnotes/Nest", exact: true }).click();
  const files = page.getByRole("region", { name: "Notes overview" });
  await expect(files).toContainText("No files directly in this folder");
  await expect(files.getByRole("button", { name: "Only", exact: true })).toBeVisible();
});

test("folders can be renamed, moved to Trash with confirmation and restored", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.files["Archive/Old notes.md"] = "# Old notes";
    app.files["Archive/Deep/Older.md"] = "# Older";
  });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Refresh files", exact: true }).click();
  const folders = page.getByRole("navigation", { name: "File folders" });
  await folders.getByRole("button", { name: "Toggle folder Fieldnotes", exact: true }).click();
  await expect(folders.getByRole("button", { name: "Actions for folder Fieldnotes", exact: true })).toHaveCount(0);
  await folders.getByRole("button", { name: "Actions for folder Fieldnotes/Archive", exact: true }).click();
  await page.getByRole("group", { name: "Folder actions" }).getByRole("button", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "Folder name" }).fill("Archived");
  await page.getByRole("textbox", { name: "Folder name" }).press("Enter");
  await expect(folders.getByRole("button", { name: "Folder Fieldnotes/Archived", exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__test.files["Archived/Deep/Older.md"])).toBe("# Older");
  await folders.getByRole("button", { name: "Actions for folder Fieldnotes/Archived", exact: true }).click();
  const menu = page.getByRole("group", { name: "Folder actions" });
  await menu.getByRole("button", { name: "Move to Trash" }).click();
  await expect(menu).toContainText("everything in it");
  await menu.getByRole("button", { name: "Move folder to Trash" }).click();
  await expect(folders.getByRole("button", { name: "Folder Fieldnotes/Archived", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys((window as any).__test.files).some((key) => key.startsWith("Archived/")))).toBe(false);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Archived/Old notes.md"])).toBe("# Old notes");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await page.getByRole("button", { name: "Actions for open document Welcome.md", exact: true }).click();
  await expect(page.getByRole("group", { name: "Document actions" }).getByRole("button", { name: "Move to Trash" })).toBeVisible();
});

test("document actions rename, trash and undo from the document list", async ({ page }) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Actions for Welcome.md", exact: true }).click();
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await page.getByRole("textbox", { name: "Document name", exact: true }).fill("Renamed welcome");
  await page.getByRole("textbox", { name: "Document name", exact: true }).press("Enter");
  const renamed = page.getByRole("button", { name: "Actions for Renamed welcome.md", exact: true });
  await expect(renamed).toBeVisible();
  await renamed.click();
  await page.getByRole("button", { name: "Move to Trash", exact: true }).click();
  await expect(renamed).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(renamed).toBeVisible();
});

test("project workspace tabs browse trees and edit documents inline", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.files["Ideas/Deep/Project draft.md"] = "# Project draft\n\nEditable here.\n";
    app.files["Planning.md"] = "# Planning\n- [ ] Prepare the workshop\n";
    app.files["Links.md"] = "# References\n[Project board](https://board.example/project)\n";
    app.dates["Ideas/Deep/Project draft.md"] = Date.now();
    app.remarkable.connected = true;
  });
  await createResearchProject(page);
  const workspace = page.getByRole("region", { name: "Projects workspace" });
  await workspace.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Choose reMarkable folders", exact: true }).click();
  await page.getByRole("group", { name: "Choose reMarkable project folders" }).getByRole("checkbox", { name: "Work", exact: true }).check();
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(workspace.getByRole("region", { name: "Recently changed" })).toBeVisible();
  await workspace.getByRole("heading", { name: "Research project", exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/project-workspace-overview-${testInfo.project.name}.png` });
  // Searching the project shows its matching documents, tasks and links as a stream.
  await workspace.getByRole("textbox", { name: "Search project" }).fill("Project draft");
  await expect(workspace.getByRole("heading", { name: "Project stream" })).toBeVisible();
  await workspace.locator(".project-stream-list > button, .project-stream-list > .document-action-row > button:first-child").filter({ hasText: "Project draft.md" }).click();
  await expect(workspace.getByRole("tab", { name: /^Files/ })).toHaveAttribute("aria-selected", "true");
  const files = workspace.getByRole("region", { name: "Project files" });
  await expect(files.getByRole("button", { name: "Folder Fieldnotes/Ideas/Deep", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(files.locator(".document-rows")).toContainText("Project draft.md");
  await expect(files.locator(".document-rows")).not.toContainText("Welcome.md");
  await files.getByRole("button", { name: "Folder Fieldnotes/Ideas", exact: true }).click();
  await expect(files.locator(".document-rows")).toContainText("A quieter workspace.md");
  await expect(files.locator(".document-rows")).not.toContainText("Project draft.md");
  await files.getByRole("button", { name: "Folder Fieldnotes", exact: true }).click();
  await expect(files.locator(".document-rows")).toContainText("Welcome.md");
  await expect(files.locator(".document-rows")).not.toContainText("A quieter workspace.md");
  await expect(files.locator(".document-rows")).not.toContainText("Project draft.md");
  await files.getByRole("button", { name: "Folder Fieldnotes/Ideas/Deep", exact: true }).click();
  await files.getByRole("button", { name: "Pin Project draft.md", exact: true }).click();
  await files.locator(".document-rows .document-action-row > button:first-child").first().click();
  const reader = workspace.getByRole("complementary", { name: "Project document" });
  await expect(reader.locator(".ProseMirror")).toContainText("Editable here.");
  await expect(workspace.getByRole("tab", { name: /^Files/ })).toHaveAttribute("aria-selected", "true");
  await reader.locator(".ProseMirror").fill("Edited inside the project.");
  await reader.getByRole("button", { name: "Save note", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Ideas/Deep/Project draft.md"])).toContain("Edited inside the project.");
  await expect(reader.getByLabel("Download note")).toBeVisible();
  await exportNotePdf(page);
  const documentPdf = await exportedPdf(page);
  expect(documentPdf.filename).toMatch(/^Project_draft_\d{8}\.pdf$/);
  const pdfText = documentPdf.pages.map((sheet) => sheet.text).join(" ");
  expect(pdfText).toContain("Edited inside the project.");
  expect(pdfText).not.toContain("Prepare the workshop");
  expect(pdfText).not.toContain("Recent activity");
  await page.screenshot({ path: `test-results/project-workspace-files-${testInfo.project.name}.png` });
  await reader.getByRole("button", { name: "Back to notes", exact: true }).click();
  await workspace.getByRole("tab", { name: "Overview", exact: true }).click();
  await workspace.getByRole("textbox", { name: "Search project" }).fill("Weekly notes");
  await workspace.locator(".project-stream-list > button, .project-stream-list > .document-action-row > button:first-child").filter({ hasText: "Meetings/Weekly notes" }).click();
  const cloud = workspace.getByRole("region", { name: "Project reMarkable documents" });
  await expect(cloud.getByRole("button", { name: "Folder reMarkable · Work/Meetings", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(cloud.locator(".document-rows .document-action-row")).toHaveCount(1);
  await cloud.locator(".document-rows .document-action-row > button:first-child").click();
  await expect(reader.getByRole("img", { name: "Notebook page 1", exact: true })).toBeVisible();
  await expect(reader.locator(".notes-reader-header").getByRole("button", { name: "Export PDF", exact: true })).toBeVisible();
  await expect(workspace.getByRole("tab", { name: /^reMarkable/ })).toHaveAttribute("aria-selected", "true");
  await page.screenshot({ path: `test-results/project-workspace-remarkable-${testInfo.project.name}.png` });
  await workspace.getByRole("tab", { name: /^Files/ }).click();
  await expect(files.getByRole("button", { name: "Folder Fieldnotes/Ideas/Deep", exact: true })).toHaveAttribute("aria-current", "page");
  await workspace.getByRole("tab", { name: /^Tasks/ }).click();
  const tasks = workspace.getByRole("region", { name: "Project tasks" });
  await expect(tasks).toContainText("Prepare the workshop");
  await tasks.getByRole("checkbox", { name: "Complete Prepare the workshop in Fieldnotes", exact: true }).click();
  await expect(tasks.getByRole("checkbox", { name: "Complete Prepare the workshop in Fieldnotes", exact: true })).toHaveCount(0);
  await tasks.getByRole("button", { name: "Completed", exact: true }).click();
  await expect(tasks.getByRole("checkbox", { name: "Reopen Prepare the workshop in Fieldnotes", exact: true })).toBeChecked();
  await tasks.getByRole("checkbox", { name: "Reopen Prepare the workshop in Fieldnotes", exact: true }).click();
  await expect(tasks.getByRole("checkbox", { name: "Reopen Prepare the workshop in Fieldnotes", exact: true })).toHaveCount(0);
  await tasks.getByRole("button", { name: "Open", exact: true }).click();
  await expect(tasks).toContainText("Prepare the workshop");
  await workspace.getByRole("tab", { name: /^Links/ }).click();
  await expect(workspace.getByRole("region", { name: "Project links" })).toContainText("Project board");
  await workspace.getByRole("tab", { name: "Overview", exact: true }).click();
  await expect(workspace.getByRole("region", { name: "Continue working" })).toContainText("Project draft.md");
  await workspace.getByRole("button", { name: "New project note", exact: true }).click();
  await page.getByRole("textbox", { name: "Note name", exact: true }).fill("Inline project note");
  await page.getByRole("button", { name: "Create note", exact: true }).click();
  await expect(reader.locator(".ProseMirror")).toContainText("Inline project note");
  await expect(workspace.getByRole("tab", { name: "Overview", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.setViewportSize({ width: 760, height: 620 });
  expect(await workspace.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});


test("project trees discover and remove empty subfolders without restarting", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await createResearchProject(page);
  const workspace = page.getByRole("region", { name: "Projects workspace" });
  await workspace.getByRole("tab", { name: /^Files/ }).click();
  const files = workspace.getByRole("region", { name: "Project files" });
  await expect(files.getByRole("button", { name: "Folder Fieldnotes", exact: true })).toBeVisible();
  await files.getByRole("button", { name: "Toggle folder Fieldnotes", exact: true }).click();
  await page.evaluate(() => { (window as any).__test.directories["/test/Fieldnotes"] = ["Empty", "Empty/Nested"]; });
  // No watcher notification: linked roots must also update on the periodic scan.
  await page.clock.runFor(15050);
  const empty = files.getByRole("button", { name: "Folder Fieldnotes/Empty", exact: true });
  await expect(empty).toBeVisible();
  await expect(empty.locator("b")).toHaveText("0");
  await files.getByRole("button", { name: "Toggle folder Fieldnotes/Empty", exact: true }).click();
  await files.getByRole("button", { name: "Folder Fieldnotes/Empty/Nested", exact: true }).click();
  await expect(files.locator(".document-rows .document-action-row")).toHaveCount(0);
  await page.evaluate(() => { (window as any).__test.directories["/test/Fieldnotes"] = ["Renamed"]; });
  await page.clock.runFor(15050);
  await expect(empty).toHaveCount(0);
  await expect(files.getByRole("button", { name: "Folder Fieldnotes/Renamed", exact: true })).toBeVisible();
  await page.evaluate(() => { (window as any).__test.directories["/test/Fieldnotes"] = []; });
  await page.clock.runFor(15050);
  await expect(files.getByRole("button", { name: "Folder Fieldnotes/Renamed", exact: true })).toHaveCount(0);
});

test("background scans preserve counts and content while detecting external changes", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const filesCount = nav.getByRole("button", { name: "All files", exact: true }).locator(".topbar-badge");
  const tasksCount = nav.getByRole("button", { name: "All tasks", exact: true }).locator(".topbar-badge");
  await expect(filesCount).toHaveText("3");
  await expect(page.getByText("Checking…", { exact: true })).toHaveCount(0);
  await page.evaluate(() => {
    const scans = (window as any).__test.scans;
    scans.lists = 0; scans.reads = 0; scans.paused = true;
  });
  await page.clock.runFor(15050);
  await expect.poll(() => page.evaluate(() => (window as any).__test.scans.releases.length)).toBe(1);
  await expect(filesCount).toHaveText("3");
  await expect(tasksCount).toHaveText("0");
  await expect(page.getByText("Checking tasks…", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Checking…", { exact: true })).toHaveCount(0);
  await page.evaluate(() => {
    const scans = (window as any).__test.scans;
    scans.paused = false; scans.releases.splice(0).forEach((release: () => void) => release());
  });
  await expect.poll(() => page.evaluate(() => (window as any).__test.scans.lists)).toBe(2);
  expect(await page.evaluate(() => (window as any).__test.scans.reads)).toBe(0);

  // Polling detects changed timestamps even without a watcher notification.
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.files["Welcome.md"] = "# Welcome\n- [ ] Polled task";
    app.dates["Welcome.md"] = 1;
  });
  await page.clock.runFor(15050);
  await expect(tasksCount).toHaveText("1");
  await expect(page.getByRole("button", { name: /Later or no date/ })).toContainText("1 tasks");

  // Both watcher events and several saves at one timestamp form one scan.
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.scans.lists = 0; app.scans.reads = 0;
    app.external("Welcome.md", "# Welcome\n- [ ] Intermediate task");
    app.external("Welcome.md", "# Welcome\n- [ ] Latest task\n- [ ] Another task");
  });
  await page.clock.runFor(1000);
  await expect(tasksCount).toHaveText("2");
  await expect(page.getByRole("button", { name: /Later or no date/ })).toContainText("2 tasks");
  expect(await page.evaluate(() => (window as any).__test.scans.lists)).toBe(2);
  expect(await page.evaluate(() => (window as any).__test.scans.reads)).toBe(3);
});

test("project background scans keep the workspace still and task controls usable", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("test-projects", JSON.stringify({ active: "quiet", library: null, revision: "legacy", projects: [{
    id: "quiet", name: "Quiet project", description: "", color: "sage", pinned: false, archived: false,
    folders: ["/test/Projects"], defaultFolder: "/test/Projects",
  }] })));
  await page.clock.install();
  await page.goto("/");
  await page.reload();
  await openProject(page, "Quiet project");
  const workspace = page.getByRole("region", { name: "Projects workspace" });
  await expect(workspace.getByRole("heading", { name: "Quiet project", exact: true })).toBeVisible();
  await expect(page.getByText("Checking project folders…", { exact: true })).toHaveCount(0);
  const stream = workspace.locator(".project-dashboard");
  const bounds = await stream.boundingBox();
  await page.evaluate(() => { (window as any).__test.scans.paused = true; });
  await page.clock.runFor(15050);
  await expect.poll(() => page.evaluate(() => (window as any).__test.scans.releases.length)).toBeGreaterThan(0);
  await expect(page.getByText("Checking project folders…", { exact: true })).toHaveCount(0);
  expect(await stream.boundingBox()).toEqual(bounds);
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await expect(nav.getByRole("button", { name: "Project tasks", exact: true }).locator(".topbar-badge")).toHaveText("1");
  await goProject(page, "Project tasks");
  await expect(page.getByRole("checkbox", { name: "Complete: Compare the sources", exact: true })).toBeEnabled();
  await page.evaluate(() => {
    const scans = (window as any).__test.scans;
    scans.paused = false; scans.releases.splice(0).forEach((release: () => void) => release());
  });
  await page.clock.runFor(1000);
});

test("project folder pane resizes by dragging and keyboard and remembers its width", async ({ page }) => {
  await page.goto("/");
  await createResearchProject(page);
  const workspace = page.getByRole("region", { name: "Projects workspace" });
  await workspace.getByRole("tab", { name: /^Files/ }).click();
  const divider = workspace.getByRole("separator", { name: "Resize project folder pane" });
  await expect(divider).toBeVisible();
  const initial = Number(await divider.getAttribute("aria-valuenow"));
  const box = (await divider.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + 30);
  await page.mouse.up();
  await expect(divider).toHaveAttribute("aria-valuenow", String(initial + 60));
  await divider.press("ArrowLeft");
  await expect(divider).toHaveAttribute("aria-valuenow", String(initial + 40));
  const maximum = (await divider.getAttribute("aria-valuemax"))!;
  await workspace.getByRole("tab", { name: "Overview", exact: true }).click();
  await workspace.getByRole("tab", { name: /^Files/ }).click();
  await expect(divider).toHaveAttribute("aria-valuenow", String(initial + 40));
  // Wait for ResizeObserver to measure the reopened pane before using its limit.
  await expect(divider).toHaveAttribute("aria-valuemax", maximum);
  await divider.press("End");
  await expect(divider).toHaveAttribute("aria-valuenow", maximum);
  await divider.dblclick();
  await expect(divider).toHaveAttribute("aria-valuenow", "210");
});

test("Finder cold-start opens an external Markdown file for viewing and editing in place", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("test-finder-files", JSON.stringify([{ id: "startup", path: "Research.md" }])));
  await page.goto("/");
  await expect(page.locator(".notes-reader-path")).toHaveText(/(^|\/)Research\.md$/);
  await expect(page.getByRole("textbox", { name: "Visual editor" })).toContainText("A cross-folder discovery");
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  await page.getByRole("textbox", { name: "Markdown editor" }).fill("# Edited from Finder\n\nKept in its original folder.");
  await expect.poll(() => page.evaluate(() => (window as any).__test.secondFiles["Research.md"])).toContain("Edited from Finder");
  expect(await page.evaluate(() => (window as any).__test.files["Research.md"])).toBeUndefined();
});

test("Finder warm-open saves a draft and preserves it if a later open cannot save", async ({ page }) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await editor.fill("# Saved before Finder open");
  await page.evaluate(() => (window as any).__test.finderOpen("Research.md"));
  await expect(editor).toContainText("A cross-folder discovery");
  expect(await diskContent(page)).toContain("Saved before Finder open");
  await page.evaluate(() => (window as any).__test.failSave(true));
  await editor.fill("# Keep this unsaved draft");
  await page.evaluate(() => (window as any).__test.finderOpen("Welcome.md"));
  await expect(page.getByRole("alert")).toContainText("Disk is read-only");
  await expect(page.locator(".notes-reader-path")).toHaveText(/(^|\/)Research\.md$/);
  await expect(editor).toContainText("Keep this unsaved draft");
});

test("Finder startup document stays visible after a slow library restore", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("test-slow-projects", "true");
    localStorage.setItem("test-projects", JSON.stringify({ active: null, projects: [], library: "/test/library", revision: "1" }));
    localStorage.setItem("test-finder-files", JSON.stringify([{ id: "startup", path: "Research.md" }]));
  });
  await page.goto("/");
  await page.reload();
  await expect(page.locator(".notes-reader-path")).toHaveText(/(^|\/)Research\.md$/);
  await expect.poll(() => page.evaluate(() => (window as any).__test.scans.lists)).toBeGreaterThan(0);
  // Wait for the deliberately delayed library restoration, then check again.
  await page.waitForTimeout(400);
  await expect(page.getByRole("textbox", { name: "Visual editor" })).toContainText("A cross-folder discovery");
  await expect(page.locator(".notes-reader-path")).toHaveText(/(^|\/)Research\.md$/);
});

test("Finder warm-open reveals an outside file while browsing a project", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("test-projects", JSON.stringify({ active: "work", library: null, revision: "legacy", projects: [
    { id: "work", name: "Work", description: "", color: "sage", pinned: false, archived: false, defaultFolder: "/test/Fieldnotes", folders: ["/test/Fieldnotes"] },
  ] })));
  await page.goto("/");
  await page.reload();
  await goProject(page, "Project files");
  await expect(mainNav(page).getByRole("button", { name: "Project files", exact: true })).toHaveAttribute("aria-current", "page");
  await page.evaluate(() => (window as any).__test.finderOpen("Research.md"));
  await expect(page.getByRole("textbox", { name: "Visual editor" })).toContainText("A cross-folder discovery");
  await expect(page.locator(".notes-reader-path")).toHaveText(/(^|\/)Research\.md$/);
});


test("Marp edits one slide with live preview, navigation and preserved full source", async ({ page }, testInfo) => {
  const markdown = "---\nmarp: true\ntheme: uncover\n---\n# First slide\n<!-- Private note -->\n---\n# Second slide\n---\n# Third slide";
  await page.goto("/");
  await page.evaluate((text) => (window as any).__test.external("Editing.md", text), markdown);
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Editing", exact: true }).click();
  const viewer = page.getByLabel("Marp slide viewer");
  await viewer.getByRole("button", { name: "Next slide", exact: true }).click();
  await viewer.getByRole("button", { name: "Edit slide", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toContainText("# Second slide");
  await expect(editor).not.toContainText("Private note");
  await expect(viewer.locator(".marp-stage")).toBeInViewport();
  await expect(editor).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("slide-editor.png") });
  await editor.fill("# Updated second");
  await expect(viewer.getByRole("heading", { name: "Updated second", exact: true })).toBeVisible();
  await viewer.getByRole("button", { name: "Next slide", exact: true }).click();
  await expect(editor).toContainText("# Third slide");
  await viewer.getByRole("button", { name: "Previous slide", exact: true }).click();
  await expect(editor).toContainText("# Updated second");
  await viewer.getByRole("combobox", { name: "Go to slide" }).selectOption("0");
  await expect(editor).toContainText("Private note");
  await viewer.getByRole("combobox", { name: "Go to slide" }).selectOption("1");
  await page.getByRole("button", { name: "Edit Markdown", exact: true }).click();
  await expect(editor).toContainText("theme: uncover");
  await page.getByRole("button", { name: "Slides", exact: true }).click();
  await expect(viewer.getByRole("heading", { name: "Updated second", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Editing.md"])).toBe(markdown.replace("# Second slide", "# Updated second"));
});

test("Marp inserts, removes and restores slides while preserving notes and settings", async ({ page }, testInfo) => {
  const markdown = "---\nmarp: true\ntheme: uncover\n---\n# First slide\n<!-- Keep this note -->\n---\n# Middle slide\n<!-- Remove with slide -->\n---\n# Last slide";
  await page.goto("/");
  await page.evaluate((text) => (window as any).__test.external("Structure.md", text), markdown);
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Structure", exact: true }).click();
  const viewer = page.getByLabel("Marp slide viewer");
  await viewer.getByRole("button", { name: "Next slide", exact: true }).click();
  await viewer.getByRole("button", { name: "Edit slide", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await viewer.getByRole("button", { name: "Insert before", exact: true }).click();
  await expect(viewer).toContainText("Slide 2 of 4");
  await expect(editor).toContainText("# New slide");
  await editor.fill("# Inserted slide");
  await viewer.getByRole("button", { name: "Next slide", exact: true }).click();
  await expect(editor).toContainText("# Middle slide");
  await viewer.getByRole("button", { name: "Delete slide", exact: true }).click();
  await expect(viewer).toContainText("Slide 3 of 3");
  await expect(editor).toContainText("# Last slide");
  await viewer.getByRole("button", { name: "Undo slide change", exact: true }).click();
  await expect(editor).toContainText("Remove with slide");
  await viewer.getByRole("button", { name: "Delete slide", exact: true }).click();
  await viewer.getByRole("button", { name: "Insert after", exact: true }).click();
  await expect(viewer).toContainText("Slide 4 of 4");
  await expect(editor).toContainText("# New slide");
  await page.screenshot({ path: testInfo.outputPath("slide-actions.png") });
  await viewer.getByRole("button", { name: "Delete slide", exact: true }).click();
  await expect(editor).toContainText("# Last slide");
  await viewer.getByRole("combobox", { name: "Go to slide" }).selectOption("0");
  await viewer.getByRole("button", { name: "Delete slide", exact: true }).click();
  await expect(editor).toContainText("# Inserted slide");
  await viewer.getByRole("button", { name: "Delete slide", exact: true }).click();
  await expect(editor).toContainText("# Last slide");
  await viewer.getByRole("button", { name: "Clear slide", exact: true }).click();
  await expect(editor.locator(".cm-placeholder")).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Structure.md"])).toBe("---\nmarp: true\ntheme: uncover\n---\n");
  await viewer.getByRole("button", { name: "Undo slide change", exact: true }).click();
  await expect(editor).toContainText("# Last slide");
});

test("Marp reorders slides with notes and keeps the moved slide selected", async ({ page }, testInfo) => {
  const markdown = "---\nmarp: true\ntheme: uncover\n---\n# First slide\n<!-- First note -->\n---\n# Second slide\n<!-- Second note -->\n---\n# Third slide";
  await page.goto("/");
  await page.evaluate((text) => (window as any).__test.external("Reorder.md", text), markdown);
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Reorder", exact: true }).click();
  const viewer = page.getByLabel("Marp slide viewer");
  await viewer.getByRole("button", { name: "Edit slide", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  const earlier = viewer.getByRole("button", { name: "Move earlier", exact: true });
  const later = viewer.getByRole("button", { name: "Move later", exact: true });
  await expect(earlier).toBeDisabled();
  await later.click();
  await expect(viewer).toContainText("Slide 2 of 3");
  await expect(editor).toContainText("First note");
  await expect(viewer.getByRole("heading", { name: "First slide", exact: true })).toBeVisible();
  await later.click();
  await expect(viewer).toContainText("Slide 3 of 3");
  await expect(later).toBeDisabled();
  await expect(editor).toContainText("First note");
  await earlier.click();
  await expect(viewer).toContainText("Slide 2 of 3");
  await viewer.getByRole("button", { name: "Undo slide change", exact: true }).click();
  await expect(viewer).toContainText("Slide 3 of 3");
  await expect(editor).toContainText("First note");
  await viewer.getByRole("combobox", { name: "Go to slide" }).selectOption("0");
  await expect(editor).toContainText("Second note");
  await expect(earlier).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath("slide-reorder.png") });
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Reorder.md"])).toBe("---\nmarp: true\ntheme: uncover\n---\n# Second slide\n<!-- Second note -->\n\n\n---\n# Third slide\n\n---\n# First slide\n<!-- First note -->\n");
});


test("each project resumes its own view, folder and document across switches and reloads", async ({ page }) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("test-projects")) return;
    const base = { description: "", pinned: false, archived: false };
    localStorage.setItem("test-projects", JSON.stringify({ library: null, revision: "legacy", active: "field", projects: [
      { ...base, id: "field", name: "Field work", color: "rose", folders: ["/test/Fieldnotes"], defaultFolder: "/test/Fieldnotes" },
      { ...base, id: "research", name: "Research", color: "blue", folders: ["/test/Projects"], defaultFolder: "/test/Projects" },
    ] }));
  });
  await page.goto("/"); await page.reload();
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await page.getByRole("button", { name: "Open project Field work", exact: true }).click();
  const workspace = page.getByRole("region", { name: "Projects workspace" });
  await workspace.getByRole("tab", { name: /^Files/ }).click();
  const files = workspace.getByRole("region", { name: "Project files" });
  await files.getByRole("button", { name: "Folder Fieldnotes", exact: true }).click();
  await files.getByRole("button", { name: "Folder Fieldnotes/Ideas", exact: true }).click();
  await files.locator(".document-rows .document-action-row > button:first-child").filter({ hasText: "A quieter workspace" }).click();
  await expect(workspace.locator(".ProseMirror")).toContainText("Less noise.");
  await workspace.locator(".ProseMirror").fill("Remember this project draft.");
  // Switching must flush the edit before restoring another project's location.
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('notesdive:project-location:[null,"field"]:workspace') ?? '{}').document?.path)).toBe("Ideas/A quieter workspace.md");
  await goGlobal(page, "Projects");
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('notesdive:project-location:[null,"field"]:workspace') ?? '{}').document?.path)).toBe("Ideas/A quieter workspace.md");
  await page.locator(".project-select").filter({ hasText: "Research" }).click();
  await expect(workspace.getByRole("tab", { name: "Overview", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Open project Field work", exact: true }).click();
  await expect(workspace.getByRole("tab", { name: /^Files/ })).toHaveAttribute("aria-selected", "true");
  await expect(files.getByRole("button", { name: "Folder Fieldnotes/Ideas", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(workspace.locator(".ProseMirror")).toContainText("Remember this project draft.");
  await page.getByRole("button", { name: "Open project Research", exact: true }).click();
  await goProject(page, "Project tasks");
  await expect(nav.getByRole("button", { name: "Project tasks", exact: true })).toHaveAttribute("aria-current", "page");
  await page.reload();
  await page.getByRole("button", { name: "Open project Field work", exact: true }).click();
  await expect(workspace.getByRole("tab", { name: /^Files/ })).toHaveAttribute("aria-selected", "true");
  await expect(workspace.locator(".ProseMirror")).toContainText("Less noise.");
  await page.getByRole("button", { name: "Open project Research", exact: true }).click();
  await expect(nav.getByRole("button", { name: "Project tasks", exact: true })).toHaveAttribute("aria-current", "page");
});

test("workspace panels align in height and all screens fit desktop and compact windows", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("test-projects")) return;
    localStorage.setItem("test-projects", JSON.stringify({ active: "layout", library: null, revision: "legacy", projects: [{
      id: "layout", name: "Layout review", description: "A project with long lists and linked notebooks.", color: "sage", pinned: false, archived: false,
      folders: ["/test/Fieldnotes"], defaultFolder: "/test/Fieldnotes", remarkableFolders: [{ id: "work", name: "Work" }],
    }] }));
  });
  await page.goto("/"); await page.reload();
  await page.evaluate(() => {
    const app = (window as any).__test;
    app.remarkable.connected = true;
    app.files["TODO.md"] = "# Tasks\n" + Array.from({ length: 40 }, (_, i) => `- [ ] Task ${i}`).join("\n");
    app.files["LINKS.md"] = "# Links\n[Board](https://example.com/board)\n";
    for (let i = 0; i < 45; i++) app.files[`Folder ${i}/Note.md`] = `# Note ${i}`;
  });
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const workspace = page.getByRole("region", { name: "Projects workspace" });
  const fits = async () => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.locator(".app-shell").evaluate((element) => element.getBoundingClientRect().bottom <= innerHeight + 1)).toBe(true);
  };
  for (const size of [{ width: 1600, height: 1000 }, { width: 1280, height: 820 }, { width: 760, height: 620 }]) {
    await page.setViewportSize(size);
    for (const name of ["Home", "All files", "All tasks", "reMarkable", "Projects", "App settings"]) {
      await (name === "App settings" ? page : nav).getByRole("button", { name, exact: true }).click();
      await fits();
      await page.screenshot({ path: `test-results/layout-${name.replaceAll(" ", "-")}-${size.width}-${testInfo.project.name}.png` });
    }
    await page.getByRole("button", { name: "Open project Layout review", exact: true }).click();
    await goProject(page, "Project overview");
    await workspace.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(workspace.locator(".project-settings")).toBeVisible();
    await fits();
    await page.screenshot({ path: `test-results/layout-project-settings-${size.width}-${testInfo.project.name}.png` });
    await workspace.getByRole("button", { name: "Cancel", exact: true }).click();
    await workspace.getByRole("tab", { name: /^Files/ }).click();
    await workspace.getByRole("region", { name: "Project files", exact: true }).locator(".document-rows .document-action-row > button:first-child").filter({ hasText: "Welcome.md" }).click();
    await expect(workspace.locator(".ProseMirror")).toContainText("A little room to think");
    for (const name of [/^Files/, /^reMarkable/, /^Tasks/, /^Links/, /^Overview/]) {
      await workspace.getByRole("tab", { name }).click();
      await fits();
      const cockpit = await workspace.locator(".project-cockpit").boundingBox();
      const reader = await workspace.locator(".project-document-pane").boundingBox();
      expect(Math.abs(cockpit!.height - reader!.height)).toBeLessThan(2);
      if (size.width > 1100) expect(Math.abs(cockpit!.y - reader!.y)).toBeLessThan(2);
      else expect(reader!.y).toBeGreaterThanOrEqual(cockpit!.y + cockpit!.height);
      await page.screenshot({ path: `test-results/layout-project-${name.source.replaceAll("^", "")}-${size.width}-${testInfo.project.name}.png` });
    }
    await goProject(page, "Project files"); await fits();
    await page.screenshot({ path: `test-results/layout-project-files-page-${size.width}-${testInfo.project.name}.png` });
    await goProject(page, "Project tasks"); await fits();
    await page.screenshot({ path: `test-results/layout-project-tasks-page-${size.width}-${testInfo.project.name}.png` });
  }
});


test("the Web tab saves a Tavily key, searches and adds results to notes and project links", async ({ page }) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("test-projects")) return;
    localStorage.setItem("test-projects", JSON.stringify({ library: null, revision: "legacy", active: "web", projects: [
      { id: "web", name: "Web project", description: "", color: "teal", pinned: false, archived: false, folders: ["/test/Fieldnotes"], defaultFolder: "/test/Fieldnotes" },
    ] }));
  });
  await page.goto("/"); await page.reload();
  await page.getByRole("button", { name: "Open Web search" }).click();
  const web = page.getByRole("region", { name: "Web search" });
  await expect(web).toContainText("Only the words you search for are sent to Tavily");
  await web.getByLabel("Tavily API key").fill("not-a-key-0123456789");
  await web.getByRole("button", { name: "Save key" }).click();
  await expect(web.getByRole("alert")).toContainText("valid Tavily API key");
  await web.getByLabel("Tavily API key").fill("tvly-0123456789abcdef");
  await web.getByRole("button", { name: "Save key" }).click();
  await web.getByRole("searchbox", { name: "Search the web" }).fill("secure by design");
  await web.getByRole("button", { name: "Search", exact: true }).click();
  await expect(web).toContainText("About secure by design.");
  await expect(web.getByRole("list", { name: "Web results" }).getByRole("listitem")).toHaveCount(2);
  await expect(web.locator(".web-usage")).toContainText("1 of 1,000 free searches used in November");
  expect(await page.evaluate(() => (window as any).__test.webQueries)).toEqual(["secure by design"]);
  await expect(web.getByRole("button", { name: "Add First source to the open note" })).toBeDisabled();
  await openSelectedProject(page);
  await goProject(page, "Project files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText("A little room");
  await web.getByRole("button", { name: "Add First source to the open note" }).click();
  await expect(web.getByRole("status")).toContainText("Added to");
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Welcome.md"])).toContain("- [First source](<https://example.com/first>)");
  await web.getByRole("button", { name: "Save Second source to project links" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["LINKS.md"])).toContain("https://example.org/second");
  await web.getByRole("button", { name: "Ask Qwen about these results" }).click();
  await expect(page.getByRole("tab", { name: "Research" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("dialog", { name: "Search, ask or do" }).getByRole("combobox").fill("> web zero trust");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: /^Web/ })).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => page.evaluate(() => (window as any).__test.webQueries)).toEqual(["secure by design", "zero trust"]);
});

test("research web search sends only the query and saves a selected result", async ({ page }) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await toggleResearch(page);
  const panel = page.getByRole("complementary", { name: "Research assistant" });
  await panel.getByRole("button", { name: "Done", exact: true }).click();
  await panel.getByText("Web search and sources", { exact: true }).click();
  await panel.getByText("Web search", { exact: true }).click();
  await panel.getByLabel("Search terms").fill("dutch research & sources");
  await panel.getByRole("button", { name: "DuckDuckGo ↗" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.openedWebLink)).toBe("https://duckduckgo.com/?q=dutch%20research%20%26%20sources");
  await expect(panel.getByRole("button", { name: "Search Google here" })).toBeDisabled();
  await panel.getByLabel("Serper API key").fill("mock-serper-key-not-a-secret");
  await panel.getByRole("button", { name: "Save Serper key" }).click();
  await panel.getByRole("button", { name: "Search Google here" }).click();
  await expect(panel.getByRole("link", { name: "Source page" })).toBeVisible();
  await expect(panel.getByText("Invalid link")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__test.searchRequest)).toEqual({ query: "dutch research & sources" });
  await panel.getByRole("button", { name: "Add to note", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Welcome.md"]))
    .toContain("[Source page](<https://example.com/article>)\n\n> Search snippet: A useful search snippet");
});

test("research reviews free-model answers and appends sources with autosave", async ({ page }) => {
  await page.goto("/");
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await toggleResearch(page);
  const panel = page.getByRole("complementary", { name: "Research assistant" });
  await panel.getByLabel("OpenRouter API key").fill("test-key-not-a-real-secret");
  await panel.getByRole("button", { name: "Connect", exact: true }).click();
  await panel.getByRole("button", { name: "OpenRouter settings" }).click();
  await expect(panel.getByLabel("OpenRouter API key")).toHaveValue("");
  await panel.getByRole("button", { name: "OpenRouter settings" }).click();
  await panel.getByText("Web search and sources", { exact: true }).click();
  await panel.getByText("Supply source links and excerpts", { exact: false }).click();
  await panel.getByLabel("Source title", { exact: true }).fill("Evidence page");
  await panel.getByLabel("Source URL", { exact: true }).fill("https://example.com/evidence");
  await panel.getByLabel("Source excerpt", { exact: true }).fill("An excerpt supplied by the user.");
  await panel.getByRole("button", { name: "Add source", exact: true }).click();
  await panel.getByLabel("Research question").fill("Explain the evidence");
  await panel.getByRole("button", { name: "Ask OpenRouter", exact: true }).click();
  await expect(panel.getByText("A useful", { exact: false }).first()).toBeVisible();
  const request = await page.evaluate(() => (window as any).__test.research.requests[0]);
  expect(request.model).toBe("test/research:free");
  expect(request.messages[0].content).toContain("An excerpt supplied by the user.");
  expect(request.messages[0].content).not.toContain("A little room to think");
  await panel.getByRole("link", { name: "a source", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.openedWebLink)).toBe("https://example.com/evidence");
  await panel.getByText("Edit text to insert", { exact: true }).click();
  await panel.getByLabel("Edit research answer 1").fill("Reviewed research answer.");
  await panel.getByRole("button", { name: "Append answer + sources to note" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Welcome.md"])).toContain("Reviewed research answer.");
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Welcome.md"])).toContain("[Evidence page](<https://example.com/evidence>)");
  await panel.getByLabel("Include this note as context").check();
  await panel.getByLabel("Research question").fill("Give a shorter explanation");
  await panel.getByRole("button", { name: "Ask follow-up" }).click();
  await expect(panel.getByRole("button", { name: "Append answer + sources to note" })).toHaveCount(2);
  const followup = await page.evaluate(() => (window as any).__test.research.requests[1]);
  expect(followup.messages.length).toBe(3);
  expect(followup.messages[1].content).toContain("A useful **research answer**");
  expect(followup.messages[2].content).toContain("User-supplied note context");
  expect(followup.messages[2].content).toContain("Reviewed research answer.");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: "test-results/research-desktop.png" });
  await panel.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Append answer + sources to note" })).toHaveCount(0);
  await page.setViewportSize({ width: 760, height: 520 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const panelBox = await panel.boundingBox();
  expect(panelBox).not.toBeNull();
  expect(panelBox!.y + panelBox!.height).toBeLessThanOrEqual(520);
  expect(panelBox!.y).toBeLessThan(400);
  await page.screenshot({ path: "test-results/research-compact.png" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await panel.getByRole("button", { name: "Close research" }).click();
  await page.getByRole("button", { name: "Back to notes", exact: true }).click();
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toContainText("AI draft · OpenRouter");
});

test("research preserves pending answers across navigation and only appends on request", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { (window as any).__test.research.connected = true; (window as any).__test.research.fail = true; });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await toggleResearch(page);
  const panel = page.getByRole("complementary", { name: "Research assistant" });
  await panel.getByLabel("Research question").fill("Keep my question");
  await panel.getByRole("button", { name: "Ask OpenRouter", exact: true }).click();
  await expect(panel.getByRole("alert")).toContainText("request limit");
  await expect(panel.getByLabel("Research question")).toHaveValue("Keep my question");
  await page.evaluate(() => { (window as any).__test.research.fail = false; (window as any).__test.research.paused = true; });
  await panel.getByRole("button", { name: "Ask OpenRouter", exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!(window as any).__test.research.finish)).toBe(true);
  await panel.getByRole("button", { name: "Close research" }).click();
  await page.getByRole("button", { name: "Back to notes", exact: true }).click();
  await page.getByRole("button", { name: "A quieter workspace", exact: true }).click();
  await page.evaluate(() => (window as any).__test.research.finish());
  await toggleResearch(page);
  await expect(panel.getByRole("button", { name: "Append answer + sources to note" })).toHaveCount(1);
  await expect(panel.locator(".research-target")).toContainText("A quieter workspace.md");
  expect(await page.evaluate(() => (window as any).__test.files["Ideas/A quieter workspace.md"])).not.toContain("research answer");
  await panel.getByRole("button", { name: "Append answer + sources to note" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Ideas/A quieter workspace.md"])).toContain("research answer");
});


test("Research in the AI dock works on every screen and retains the conversation when hidden", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { (window as any).__test.research.connected = true; });
  const panel = page.getByRole("complementary", { name: "Research assistant" });
  const dock = page.getByRole("complementary", { name: "Local AI" });
  const workspace = page.getByRole("main");
  const closedWidth = (await workspace.boundingBox())!.width;
  const expectDockedResearch = async () => {
    const workspaceBox = (await workspace.boundingBox())!;
    const dockBox = (await dock.boundingBox())!;
    expect(workspaceBox.x + workspaceBox.width).toBeCloseTo(dockBox.x, 0);
    expect(dockBox.width).toBeCloseTo(340, 0);
    return workspaceBox.width;
  };
  await toggleResearch(page);
  expect(await expectDockedResearch()).toBeLessThan(closedWidth);
  await expect(page.getByRole("button", { name: "Home", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(panel.getByLabel("Include this note as context")).toBeDisabled();
  await panel.getByLabel("Research question").fill("A question from Home");
  await panel.getByRole("button", { name: "Ask OpenRouter", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Append answer + sources to note" })).toBeDisabled();
  await goGlobal(page, "All files");
  await expect(page.getByRole("tab", { name: "Research" })).toHaveAttribute("aria-selected", "true");
  await expect(panel.getByRole("heading", { name: "A question from Home", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  for (const screen of ["Projects", "All tasks", "All files", "reMarkable", "App settings", "Home"]) {
    await panel.getByRole("button", { name: "Close research" }).click();
    await expect(panel).not.toBeVisible();
    await page.getByRole("button", { name: screen, exact: true }).click();
    await toggleResearch(page);
    await expect(panel.getByRole("heading", { name: "A question from Home", exact: true })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Append answer + sources to note" })).toBeDisabled();
  }
  await panel.getByLabel("Research question").fill("Keep this draft too");
  await panel.getByLabel("Research question").press("Escape");
  await expect(page.getByRole("button", { name: /^Open Research/ })).toBeFocused();
  await expect(panel).not.toBeVisible();
  expect((await workspace.boundingBox())!.width).toBe(closedWidth);
  await toggleResearch(page);
  await expect(panel.getByLabel("Research question")).toHaveValue("Keep this draft too");
  await panel.getByRole("button", { name: "Close research" }).click();
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await toggleResearch(page);
  await panel.getByLabel("Include this note as context").check();
  await panel.getByRole("button", { name: "Close research" }).click();
  await page.getByRole("button", { name: "Back to notes", exact: true }).click();
  await page.getByRole("button", { name: "A quieter workspace", exact: true }).click();
  await toggleResearch(page);
  await expect(panel.getByLabel("Include this note as context")).not.toBeChecked();
  await expect(panel.locator(".research-target")).toContainText("A quieter workspace.md");
  await page.screenshot({ path: "test-results/research-global-desktop.png", animations: "disabled" });
  await page.setViewportSize({ width: 760, height: 520 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // Narrow windows show the dock over the workspace instead of squeezing it.
  expect((await workspace.boundingBox())!.width).toBeGreaterThan(700);
  await page.screenshot({ path: "test-results/research-global-compact.png", animations: "disabled" });
});


test("the AI dock opens at 340 pixels, collapses to a strip and remembers its state", async ({ page }) => {
  await page.goto("/");
  const dock = page.getByRole("complementary", { name: "Local AI" });
  const workspace = page.getByRole("main");
  await expect(dock).toHaveCSS("width", "49px");
  const collapsedWorkspace = (await workspace.boundingBox())!.width;
  await toggleResearch(page);
  await expect(dock).toHaveCSS("width", "340px");
  expect((await workspace.boundingBox())!.width).toBe(collapsedWorkspace - (340 - 49));
  await page.getByRole("tab", { name: /^Whisper/ }).click();
  await page.reload();
  await expect(page.getByRole("tab", { name: /^Whisper/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "Local transcription" })).toBeVisible();
  await page.getByRole("button", { name: "Collapse AI panel" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: /^Open Research/ })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(page.getByRole("tab", { name: "Research" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ControlOrMeta+j");
  await expect(page.getByRole("button", { name: /^Open Research/ })).toBeVisible();
});

test("research retains partial answers and marks inserted text as incomplete", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { (window as any).__test.research.connected = true; (window as any).__test.research.truncated = true; });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await toggleResearch(page);
  const panel = page.getByRole("complementary", { name: "Research assistant" });
  await panel.getByLabel("Research question").fill("ping");
  await panel.getByRole("button", { name: "Ask OpenRouter", exact: true }).click();
  await expect(panel.getByRole("status")).toContainText("Partial answer");
  await expect(panel.locator(".research-answer")).toContainText("research answer");
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await panel.getByRole("button", { name: "Append answer + sources to note" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Welcome.md"])).toContain("> Partial AI answer: generation stopped or reached its output limit.");
});


test("research shows waiting time and scrolls a substantive follow-up into view", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { const state = (window as any).__test.research; state.connected = true; state.content = "Long earlier answer.\n\n".repeat(80); });
  await toggleResearch(page);
  const panel = page.getByRole("complementary", { name: "Research assistant" });
  await panel.getByLabel("Research question").fill("ping");
  await panel.getByRole("button", { name: "Ask OpenRouter", exact: true }).click();
  await expect(panel.getByRole("heading", { name: "ping", exact: true })).toBeVisible();
  await page.evaluate(() => { const state = (window as any).__test.research; state.paused = true; state.content = "A visible substantive answer."; });
  await panel.getByLabel("Research question").fill("Waarom maar 10000 regels uit sql fabric");
  await panel.getByRole("button", { name: "Ask follow-up" }).click();
  await expect(panel.getByRole("status")).toContainText("Waiting for OpenRouter");
  await expect(panel.getByRole("status")).toBeInViewport();
  await expect(panel.getByRole("status")).toContainText("1s elapsed");
  await expect(panel.getByLabel("Research question")).toHaveValue("Waarom maar 10000 regels uit sql fabric");
  await page.evaluate(() => (window as any).__test.research.finish());
  const answer = panel.locator(".research-turn").last();
  await expect(answer).toContainText("A visible substantive answer.");
  await expect(answer.getByRole("heading")).toBeInViewport();
  await expect(panel.getByText("Waiting for OpenRouter", { exact: false })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__test.research.requests.length)).toBe(2);
});


test("local transcription imports, edits, saves and retains its session", async ({ page }, testInfo) => {
  await page.goto("/");
  await openTranscription(page);
  const panel = page.getByRole("region", { name: "Local transcription" });
  await panel.getByRole("button", { name: "Choose recording", exact: true }).click();
  await panel.getByRole("button", { name: "Transcribe locally", exact: true }).click();
  await expect(panel.getByLabel("Transcript · Team meeting.m4a")).toHaveValue("Dit is een lokaal transcript.");
  await panel.getByLabel("Transcript · Team meeting.m4a").fill("Reviewed transcript.");
  await panel.getByRole("button", { name: "Save as Markdown" }).click();
  expect(await page.evaluate(() => (window as any).__test.transcription.saved)).toBe("# Transcript — Team meeting\n\nReviewed transcript.\n");
  await page.screenshot({ path: testInfo.outputPath("local-transcription.png") });
  await page.getByRole("button", { name: "Collapse AI panel" }).click();
  await openTranscription(page);
  await expect(panel.getByLabel("Transcript · Team meeting.m4a")).toHaveValue("Reviewed transcript.");
  await page.evaluate(() => { (window as any).__test.transcription.paused = true; });
  await panel.getByRole("button", { name: "Replace transcript" }).click();
  await panel.getByRole("button", { name: "Cancel transcription" }).click();
  await expect(panel.getByRole("alert")).toHaveText("Transcription cancelled.");
  await expect(panel.getByLabel("Transcript · Team meeting.m4a")).toHaveValue("Reviewed transcript.");
  await page.getByRole("button", { name: "Collapse AI panel" }).click();
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await openTranscription(page);
  await panel.getByRole("button", { name: "Add to Welcome.md", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Welcome.md"]))
    .toContain("# Transcript — Team meeting\n\nReviewed transcript.");
});

test("microphone recording continues while the AI panel is collapsed and can be stopped, saved and transcribed", async ({ page }) => {
  await page.addInitScript(() => {
    const track = { stop: () => { (window as any).__micStopped = true; } };
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
    class Recorder {
      static isTypeSupported() { return true; }
      state = "inactive"; mimeType = "audio/webm;codecs=opus";
      ondataavailable: any; onstop: any;
      start() { this.state = "recording"; }
      stop() { this.state = "inactive"; this.ondataavailable?.({ data: new Blob(["microphone audio"]) }); this.onstop?.(); }
    }
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: Recorder });
  });
  await page.goto("/");
  await openTranscription(page);
  const panel = page.getByRole("region", { name: "Local transcription" });
  await panel.getByRole("button", { name: "Record microphone" }).click();
  await expect(panel.getByRole("button", { name: "Stop recording" })).toBeVisible();
  await page.getByRole("button", { name: "Collapse AI panel" }).click();
  await expect(page.getByRole("button", { name: "Open Whisper, rec" })).toBeVisible();
  await goGlobal(page, "All files");
  expect(await page.evaluate(() => (window as any).__micStopped)).toBeUndefined();
  await openTranscription(page);
  await panel.getByRole("button", { name: "Stop recording" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__micStopped)).toBe(true);
  await panel.getByRole("button", { name: "Save recording", exact: true }).click();
  expect(await page.evaluate(() => (window as any).__test.transcription.recordingSaved)).toBe(true);
  await panel.getByRole("button", { name: "Transcribe locally", exact: true }).click();
  await expect(panel.locator("textarea")).toHaveValue("Dit is een lokaal transcript.");
  expect(await page.evaluate(() => (window as any).__test.transcription.requests[0].audio)).toBe("/temp/microphone.webm");
});


test("transcription requires setup and retains the reviewed text on engine failure", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { (window as any).__test.transcription.configured = false; });
  await openTranscription(page);
  const panel = page.getByRole("region", { name: "Local transcription" });
  await panel.getByRole("button", { name: "Choose recording", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Transcribe locally" })).toBeDisabled();
  await panel.getByRole("button", { name: "Choose GGML model" }).click();
  await panel.getByRole("button", { name: "Transcribe locally" }).click();
  await panel.locator("textarea").fill("Keep this reviewed text.");
  await page.evaluate(() => { (window as any).__test.transcription.fail = true; });
  await panel.getByRole("button", { name: "Replace transcript" }).click();
  await expect(panel.getByRole("alert")).toContainText("invalid model");
  await expect(panel.locator("textarea")).toHaveValue("Keep this reviewed text.");
});

test("a pending microphone request survives collapsing the AI panel and starts recording in the background", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => new Promise((resolve) => {
      (window as any).__grantMic = () => resolve({ getTracks: () => [{ stop: () => { (window as any).__micStopped = true; } }] });
    }) } });
    class Recorder {
      static isTypeSupported() { return true; }
      state = "inactive"; mimeType = "audio/webm;codecs=opus";
      ondataavailable: any; onstop: any;
      start() { this.state = "recording"; (window as any).__recorderStarted = true; }
      stop() { this.state = "inactive"; this.ondataavailable?.({ data: new Blob(["late audio"]) }); this.onstop?.(); }
    }
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: Recorder });
  });
  await page.goto("/");
  await openTranscription(page);
  const panel = page.getByRole("region", { name: "Local transcription" });
  await panel.getByRole("button", { name: "Record microphone" }).click();
  await expect(panel.getByRole("button", { name: "Waiting for microphone…" })).toBeVisible();
  await page.getByRole("button", { name: "Collapse AI panel" }).click();
  await page.evaluate(() => (window as any).__grantMic());
  await expect.poll(() => page.evaluate(() => (window as any).__recorderStarted)).toBe(true);
  await expect(page.getByRole("button", { name: "Open Whisper, rec" })).toBeVisible();
  await openTranscription(page);
  await panel.getByRole("button", { name: "Stop recording" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__micStopped)).toBe(true);
});


test("project audio action writes the selected subfolder and retains text when saving fails", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("test-projects", JSON.stringify({ library: null, revision: "legacy", active: "audio", projects: [
      { id: "audio", name: "Audio project", description: "", color: "blue", pinned: false, archived: false, defaultFolder: "/test/Fieldnotes", folders: ["/test/Fieldnotes"] },
    ] }));
  });
  await page.goto("/");
  await page.reload();
  await openProject(page, "Audio project");
  await page.getByRole("tab", { name: /^Files/ }).click();
  await page.getByRole("button", { name: "Toggle folder Fieldnotes", exact: true }).click();
  await page.getByRole("button", { name: "Folder Fieldnotes/Ideas", exact: true }).click();
  const action = page.getByRole("button", { name: "Transcribe into selected folder", exact: true });
  await page.screenshot({ path: testInfo.outputPath("project-audio-action.png") });
  await action.click();
  const panel = page.getByRole("region", { name: "Local transcription" });
  await expect(panel.locator(".transcription-destination")).toContainText("Fieldnotes/Ideas");
  await panel.getByRole("combobox", { name: "Whisper model" }).selectOption("/local/ggml-large-v3.bin");
  await page.evaluate(() => { (window as any).__test.transcription.audio = "/recordings/2026_11_18 15∶00∶07.m4a"; });
  await panel.getByRole("button", { name: "Choose recording", exact: true }).click();
  await page.evaluate(() => { (window as any).__test.transcription.paused = true; });
  await panel.getByRole("button", { name: "Transcribe into folder", exact: true }).click();
  await page.getByRole("button", { name: "Collapse AI panel" }).click();
  await page.getByRole("button", { name: "Folder Fieldnotes", exact: true }).click();
  await expect(action).toBeDisabled();
  await page.evaluate(() => { const state = (window as any).__test.transcription; state.paused = false; state.finish(); });
  await openTranscription(page);
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Ideas/transcribt-20261118-1500.md"]))
    .toContain("Dit is een lokaal transcript.");
  expect(await page.evaluate(() => (window as any).__test.transcription.model)).toBe("/local/ggml-large-v3.bin");
  await expect(panel.getByRole("status", { name: "Saved transcript" })).toContainText("Transcript saved automatically");
  await expect(panel.getByRole("button", { name: "Open saved transcript" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("transcript-saved-confirmation.png") });
  await panel.locator("textarea").fill("Reviewed text.");
  await expect(panel.getByRole("status", { name: "Saved transcript" })).toContainText("Changes have not been saved yet");
  await panel.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Ideas/transcribt-20261118-1500.md"]))
    .toContain("Reviewed text.");
  expect(await page.evaluate(() => (window as any).__test.transcription.created.length)).toBe(1);
  await panel.getByRole("button", { name: "Open saved transcript" }).click();
  await expect(panel).not.toBeVisible();
  await expect(page.locator(".ProseMirror")).toContainText("Reviewed text.");
  await openTranscription(page);
  await expect(panel.getByRole("status", { name: "Saved transcript" })).toContainText("transcribt-20261118-1500.md");
  await page.getByRole("button", { name: "Collapse AI panel" }).click();
  await goProject(page, "Project overview");
  await page.getByRole("button", { name: "Folder Fieldnotes/Ideas", exact: true }).click();
  await action.click();
  await page.evaluate(() => { (window as any).__test.transcription.saveFail = true; });
  await panel.getByRole("button", { name: "Transcribe again into folder", exact: true }).click();
  await expect(panel.getByRole("alert")).toContainText("destination folder is unavailable");
  await expect(panel.locator("textarea")).toHaveValue("Dit is een lokaal transcript.");
  await page.evaluate(() => { (window as any).__test.transcription.saveFail = false; });
  await panel.getByRole("button", { name: "Save transcript in selected folder" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Ideas/transcribt-20261118-1500-2.md"]))
    .toContain("Dit is een lokaal transcript.");
  await panel.getByRole("button", { name: "Save manually instead" }).click();
  await expect(panel.locator(".transcription-destination")).toContainText("Default save folder");
  await panel.getByRole("button", { name: "Replace transcript" }).click();
  await expect(panel.getByRole("button", { name: "Replace transcript" })).toBeEnabled();
  expect(await page.evaluate(() => (window as any).__test.transcription.created.length)).toBe(2);
});


test("transcription reports phase percentages and formats timestamps and editable speaker names", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.evaluate(() => { const state = (window as any).__test.transcription; state.structured = true; state.paused = true; state.audio = "/recordings/2026_11_18 15∶00∶07.mp3"; });
  await openTranscription(page);
  const panel = page.getByRole("region", { name: "Local transcription" });
  await expect(panel.getByRole("checkbox", { name: "Timestamps", exact: true })).toBeChecked();
  await expect(panel.getByRole("checkbox", { name: "Speaker labels", exact: true })).toBeChecked();
  await panel.getByLabel("Number of speakers").fill("2");
  await panel.getByRole("button", { name: "Choose recording", exact: true }).click();
  await panel.getByRole("button", { name: "Transcribe locally", exact: true }).click();
  await expect(panel.getByRole("progressbar", { name: "Current transcription step" })).toHaveAttribute("value", "42");
  await expect(panel.locator(".transcription-progress")).toContainText("Transcribing · 42%");
  await page.evaluate(() => { (window as any).__test.transcription.progress = { phase: "speakers", percent: 18 }; });
  await expect(panel.locator(".transcription-progress")).toContainText("Recognizing speakers · 18%");
  await page.evaluate(() => { const state = (window as any).__test.transcription; state.paused = false; state.finish(); });
  await expect(panel.locator("textarea")).toHaveValue(/\[00:00:03–00:00:06\] \*\*Speaker 1:\*\*/);
  await panel.getByLabel("Name for speaker 1").fill("Mark");
  await expect(panel.locator("textarea")).toHaveValue(/Mark \(Speaker 1\)/);
  const edited = (await panel.locator("textarea").inputValue()).replace("lokaal", "gecontroleerd");
  await panel.locator("textarea").fill(edited);
  await panel.getByLabel("Name for speaker 2").fill("Alex");
  await expect(panel.locator("textarea")).toHaveValue(/gecontroleerd/);
  await expect(panel.locator("textarea")).toHaveValue(/Alex \(Speaker 2\)/);
  await panel.getByRole("button", { name: "Save as Markdown", exact: true }).click();
  await expect(panel.getByRole("status", { name: "Saved transcript" })).toContainText("transcribt-20261118-1500.md");
  const request = await page.evaluate(() => (window as any).__test.transcription.requests[0]);
  expect(request.options).toEqual({ timestamps: true, speakers: true, speakerCount: 2 });
  await page.screenshot({ path: testInfo.outputPath("timestamped-speaker-transcript.png") });
});

test("timestamps remain available when optional speaker analysis is not installed", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => { (window as any).__test.transcription.speakersAvailable = false; });
  await openTranscription(page);
  const panel = page.getByRole("region", { name: "Local transcription" });
  await expect(panel.getByRole("checkbox", { name: "Speaker labels", exact: true })).toBeDisabled();
  await expect(panel.getByRole("checkbox", { name: "Timestamps", exact: true })).toBeChecked();
  await panel.getByRole("button", { name: "Choose recording", exact: true }).click();
  await panel.getByRole("button", { name: "Transcribe locally", exact: true }).click();
  await expect(panel.locator("textarea")).toHaveValue("Dit is een lokaal transcript.");
  expect(await page.evaluate(() => (window as any).__test.transcription.requests[0].options.speakers)).toBe(false);
});


test("voice save dialog defaults to the selected project subfolder", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("test-projects", JSON.stringify({ library: null, revision: "legacy", active: "audio", projects: [
      { id: "audio", name: "Audio project", description: "", color: "blue", pinned: false, archived: false, defaultFolder: "/test/Fieldnotes", folders: ["/test/Fieldnotes"] },
    ] }));
  });
  await page.goto("/"); await page.reload();
  await openProject(page, "Audio project");
  await page.getByRole("tab", { name: /^Files/ }).click();
  await page.getByRole("button", { name: "Toggle folder Fieldnotes", exact: true }).click();
  await page.getByRole("button", { name: "Folder Fieldnotes/Ideas", exact: true }).click();
  await openTranscription(page);
  const panel = page.getByRole("region", { name: "Local transcription" });
  await expect(panel.locator(".transcription-destination")).toContainText("/test/Fieldnotes/Ideas");
  await panel.getByRole("button", { name: "Choose recording", exact: true }).click();
  await panel.getByRole("button", { name: "Transcribe locally", exact: true }).click();
  await panel.getByRole("button", { name: "Save as Markdown", exact: true }).click();
  expect(await page.evaluate(() => (window as any).__test.transcription.saveLocation)).toEqual({ folder: "/test/Fieldnotes", directory: "Ideas" });
  await page.getByRole("button", { name: "Collapse AI panel" }).click();
  await page.getByRole("button", { name: "Folder Fieldnotes", exact: true }).click();
  await openTranscription(page);
  await panel.getByRole("button", { name: "Export a Markdown copy…", exact: true }).click();
  expect(await page.evaluate(() => (window as any).__test.transcription.saveLocation)).toEqual({ folder: "/test/Fieldnotes", directory: "" });
});


test("Qwen3.5 uses 16k by default and supports 32k for long notes", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("test-local-qwen", "true"));
  await page.goto("/");
  await toggleResearch(page);
  const panel = page.getByRole("complementary", { name: "Research assistant" });
  await panel.getByRole("button", { name: "Download Qwen3.5 4B", exact: true }).click();
  await expect(panel.getByText("Qwen3.5 4B · local", { exact: true })).toBeVisible();
  await panel.getByLabel("Research question").fill("Welke informatie heb je?");
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel.locator(".research-turn")).toHaveCount(1);
  await panel.getByRole("button", { name: "Local AI settings", exact: true }).click();
  await expect(panel.getByLabel("Local context")).toHaveValue("16384");
  await panel.getByLabel("Local context").selectOption("32768");
  await panel.getByRole("button", { name: "Done" }).click();
  await panel.getByLabel("Research question").fill("En welke details?");
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel.locator(".research-turn")).toHaveCount(2);
  const result = await page.evaluate(() => {
    const research = (window as any).__test.research;
    return { requests: research.localRequests, online: research.requests };
  });
  expect(result.requests.map(({ id, contextTokens }: any) => [id, contextTokens])).toEqual([
    ["qwen3.5-4b", 16384], ["qwen3.5-4b", 32768],
  ]);
  expect(result.online).toEqual([]);
});

test("downloading Qwen3.5 9B keeps 4B selected until explicitly switched", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("test-local-qwen", "true"));
  await page.goto("/");
  await toggleResearch(page);
  const panel = page.getByRole("complementary", { name: "Research assistant" });
  await panel.getByRole("button", { name: "Download Qwen3.5 4B", exact: true }).click();
  await panel.getByRole("button", { name: "Local AI settings", exact: true }).click();
  const model = panel.getByLabel("Local research model");
  const context = panel.getByLabel("Local context");
  await context.selectOption("32768");
  await panel.getByRole("button", { name: "Download Qwen3.5 9B", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Remove Qwen3.5 9B", exact: true })).toBeVisible();
  await expect(model).toHaveValue("qwen3.5-4b");
  await expect(context).toHaveValue("32768");
  await model.selectOption("qwen3.5-9b");
  await expect(context).toHaveValue("16384");
  await expect(panel.getByText(/finish any Whisper transcription/)).toBeVisible();
  await panel.getByRole("button", { name: "Done" }).click();
  await panel.getByLabel("Research question").fill("Vat dit kort samen.");
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel.locator(".research-turn")).toHaveCount(1);
  const result = await page.evaluate(() => {
    const research = (window as any).__test.research;
    return { request: research.localRequests[0], online: research.requests };
  });
  expect(result.request).toMatchObject({ id: "qwen3.5-9b", contextTokens: 16384 });
  expect(result.online).toEqual([]);
});

test("local Qwen installs from the app and uses note context without cloud requests", async ({ page }) => {
  let updates = 0;
  await page.route("https://api.github.com/**", (route) => { updates++; return route.abort(); });
  await page.addInitScript(() => localStorage.setItem("test-local-qwen", "true"));
  await page.goto("/");
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await toggleResearch(page);
  const panel = page.getByRole("complementary", { name: "Research assistant" });
  await expect(panel.getByLabel("AI provider")).toHaveValue("local");
  await expect(panel.getByText("Web search", { exact: true })).toHaveCount(0);
  await panel.getByRole("button", { name: "Download Qwen3 4B", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Document", exact: true })).toHaveAttribute("aria-pressed", "true");
  await panel.getByLabel("Research question").fill("Vat mijn notitie samen");
  await page.evaluate(() => { (window as any).__test.research.paused = true; });
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel.getByText("Lokaal concept", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Stop local AI", exact: true }).click();
  await expect(panel.locator(".research-turn")).toContainText("Een lokaal Qwen-antwoord");
  const state = await page.evaluate(() => (window as any).__test.research);
  expect(state.localRequests[0].messages[0].content).toContain("A little room to think");
  expect(state.requests).toHaveLength(0);
  expect(updates).toBe(0);
  await panel.getByRole("button", { name: "Add to document" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__test.files["Welcome.md"])).toContain("AI draft · Local Qwen");
  await page.screenshot({ path: "test-results/local-qwen.png", animations: "disabled" });
  await panel.getByRole("button", { name: "Local AI settings", exact: true }).click();
  await panel.getByLabel("AI provider").selectOption("openrouter");
  await expect(panel.locator(".research-turn")).toHaveCount(0);
  await expect(panel.getByLabel("OpenRouter API key")).toBeVisible();
  await panel.getByLabel("AI provider").selectOption("local");
  await panel.getByRole("button", { name: "Remove Qwen3 4B", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Download Qwen3 4B", exact: true })).toBeVisible();
});

test("local Qwen keeps failed questions and never falls back to a cloud model", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("test-local-qwen", "true"));
  await page.goto("/");
  await page.evaluate(() => { const r = (window as any).__test.research; r.installed = true; r.fail = true; });
  await toggleResearch(page);
  const panel = page.getByRole("complementary", { name: "Research assistant" });
  await panel.getByLabel("Research question").fill("Een lange notitie");
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel.getByRole("alert")).toContainText("too long");
  await expect(panel.getByLabel("Research question")).toHaveValue("Een lange notitie");
  expect(await page.evaluate(() => (window as any).__test.research.requests)).toHaveLength(0);
});


test("local Qwen can search the web first and answers with numbered Tavily sources", async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem("test-local-qwen", "true"); localStorage.setItem("test-tavily-key", "saved"); });
  await page.goto("/");
  await page.evaluate(() => { (window as any).__test.research.installed = true; });
  await toggleResearch(page);
  const panel = page.getByRole("complementary", { name: "Research assistant" });
  await panel.getByRole("button", { name: "General question", exact: true }).click();
  const toggle = panel.getByRole("checkbox", { name: /Search the web first/ });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(panel.getByText("0/1000 this month")).toBeVisible();
  await panel.getByLabel("Research question").fill("Latest NIS2 news");
  await panel.getByLabel("Research question").press("Enter");
  await expect(panel.locator(".research-turn")).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).__test.webQueries)).toEqual(["Latest NIS2 news"]);
  const sent = await page.evaluate(() => (window as any).__test.research.localRequests[0]);
  const content = sent.messages.at(-1).content as string;
  expect(content).toContain("Latest NIS2 news");
  expect(content).toContain("retrieved through Tavily");
  expect(content).toContain("[1] First source");
  expect(content).toContain("https://example.org/second");
  await expect(panel.getByText("1/1000 this month")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("notesdive:research-web"))).toBe("true");
});

test("compact local assistant defaults to the selected document and isolates general questions", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("test-local-qwen", "true"));
  await page.goto("/");
  await page.evaluate(() => { (window as any).__test.research.installed = true; });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await toggleResearch(page);
  const panel = page.getByRole("complementary", { name: "Research assistant" });
  await expect(panel.getByRole("button", { name: "Document", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByLabel("AI provider")).toHaveCount(0);
  await expect(panel.getByLabel("Local research model")).toHaveCount(0);
  await expect(panel.locator(".research-document")).toContainText("Welcome.md");
  await panel.getByRole("button", { name: "Summarize", exact: true }).click();
  await expect(panel.locator(".research-turn")).toContainText("Een lokaal Qwen-antwoord");
  const first = await page.evaluate(() => (window as any).__test.research.localRequests[0]);
  expect(first.messages[0].content).toContain("A little room to think");
  expect(first.messages[0].content).toContain("Summarize this document");
  await page.screenshot({ path: "test-results/local-assistant-document.png", animations: "disabled" });
  await panel.getByRole("button", { name: "General question", exact: true }).click();
  await expect(panel.locator(".research-turn")).toHaveCount(0);
  await panel.getByLabel("Research question").fill("Leg Markdown uit");
  await panel.getByLabel("Research question").press("Enter");
  await expect(panel.locator(".research-turn")).toHaveCount(1);
  const general = await page.evaluate(() => (window as any).__test.research.localRequests[1]);
  expect(general.messages).toHaveLength(1);
  expect(general.messages[0].content).toBe("Leg Markdown uit");
  await panel.getByRole("button", { name: "Document", exact: true }).click();
  await expect(panel.locator(".research-turn")).toHaveCount(0);
  await panel.getByLabel("Research question").fill("Eerste regel");
  await panel.getByLabel("Research question").press("Shift+Enter");
  await expect(panel.getByLabel("Research question")).toHaveValue("Eerste regel\n");
  expect(await page.evaluate(() => (window as any).__test.research.localRequests.length)).toBe(2);
  await page.setViewportSize({ width: 760, height: 520 });
  await expect(panel.getByLabel("Research question")).toBeInViewport();
  await expect(panel.getByRole("button", { name: "Send", exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "test-results/local-assistant-compact.png", animations: "disabled" });
});

test("local document changes cancel old answers and start with fresh document context", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("test-local-qwen", "true"));
  await page.goto("/");
  await page.evaluate(() => { const r = (window as any).__test.research; r.installed = true; r.paused = true; });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Welcome", exact: true }).click();
  await toggleResearch(page);
  const panel = page.getByRole("complementary", { name: "Research assistant" });
  await panel.getByRole("button", { name: "Summarize", exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!(window as any).__test.research.finish)).toBe(true);
  await page.getByRole("button", { name: "Close research", exact: true }).click();
  await page.getByRole("button", { name: "Back to notes", exact: true }).click();
  await page.getByRole("button", { name: "A quieter workspace", exact: true }).click();
  await toggleResearch(page);
  await expect(panel.locator(".research-document")).toContainText("A quieter workspace.md");
  await expect(panel.locator(".research-turn")).toHaveCount(0);
  await page.evaluate(() => { (window as any).__test.research.paused = false; });
  await panel.getByRole("button", { name: "Summarize", exact: true }).click();
  await expect(panel.locator(".research-turn")).toHaveCount(1);
  const next = await page.evaluate(() => (window as any).__test.research.localRequests[1]);
  expect(next.messages).toHaveLength(1);
  expect(next.messages[0].content).toContain("Less noise. More focus.");
  expect(next.messages[0].content).not.toContain("A little room to think");
});

test("Marp embedded theme fonts load offline in previews and fullscreen and are cleaned up", async ({ page }) => {
  const { marpFontFixture } = await import("./marpFontFixture");
  const font = marpFontFixture();
  const requests: string[] = [];
  page.on("request", (request) => { if (request.url().startsWith("https://example.com/")) requests.push(request.url()); });
  await page.goto("/");
  await createLibrary(page, "Work");
  await page.evaluate((font) => {
    const app = (window as any).__test;
    app.libraryFiles["/test/libraries/Work"] = {
      "themes/workshop.css": `/* @theme workshop */ @import "default"; @import url("https://example.com/fonts.css"); @font-face { font-family: EmbeddedDemo; src: url("https://example.com/font.woff"), url("${font}"); } section h1 { font-family: EmbeddedDemo, monospace; }`,
    };
    app.external("Embedded fonts.md", "---\nmarp: true\ntheme: workshop\n---\n# Embedded font");
  }, font);
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Embedded fonts", exact: true }).click();
  const viewer = page.getByLabel("Marp slide viewer");
  await expect(viewer.getByRole("heading", { name: "Embedded font" })).toHaveCSS("font-family", /EmbeddedDemo/);
  await expect.poll(() => page.evaluate(async () => (await document.fonts.load('32px EmbeddedDemo')).length)).toBe(1);
  await expect(page.locator(".marp-theme-status")).toHaveCount(0);
  await viewer.getByRole("button", { name: "Start presentation" }).click();
  const presentation = page.getByRole("dialog", { name: "Presentation", exact: true });
  await expect(presentation.getByRole("heading", { name: "Embedded font" })).toHaveCSS("font-family", /EmbeddedDemo/);
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    const original = document.createElement;
    document.createElement = new Proxy(original, {
      apply(target, receiver, args) {
        const element = Reflect.apply(target, receiver, args);
        if (element instanceof HTMLIFrameElement) element.addEventListener("load", () => {
          const fonts = element.contentDocument?.fonts;
          const observer = new MutationObserver(() => {
            const faces = fonts ? Array.from(fonts) : [];
            if (faces.some((font) => font.family === "EmbeddedDemo")) {
              (window as any).__marpPdfFonts = faces;
              observer.disconnect();
            }
          });
          if (element.contentDocument) observer.observe(element.contentDocument.head, { childList: true });
        });
        return element;
      },
    });
    (window as any).__restoreMarpFontTest = () => { document.createElement = original; };
  });
  await exportNotePdf(page);
  const pdf = await exportedPdf(page);
  expect(pdf.pages).toHaveLength(1);
  expect(await page.evaluate(() => ((window as any).__marpPdfFonts as FontFace[]).filter((font) => font.status === "loaded").map((font) => font.family))).toContain("EmbeddedDemo");
  await page.evaluate(() => (window as any).__restoreMarpFontTest());
  await page.evaluate(() => { (window as any).__test.libraryFiles["/test/libraries/Work"]["themes/workshop.css"] = '/* @theme workshop */ @import "default";'; });
  await viewer.getByRole("button", { name: "Reload presentation theme" }).click();
  await expect.poll(() => page.evaluate(async () => (await document.fonts.load('32px EmbeddedDemo')).length)).toBe(0);
  expect(requests).toEqual([]);
});

async function exportNotePdf(page: import("@playwright/test").Page) {
  await page.getByLabel("Download note").click();
  const pdf = page.getByRole("button", { name: "PDF", exact: true });
  const opensSubmenu = await pdf.getAttribute("aria-expanded") !== null;
  await pdf.click();
  if (opensSubmenu) await page.getByRole("group", { name: "PDF orientation" }).getByRole("button", { name: /Suggested$/ }).click();
}

test("finds matches in the current note in Visual and Markdown modes", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as any).__test.external("Find me.md", "# Finding\n\nA blue **moon**. Another BLUE moon.\n");
  });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Find me", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Visual editor" })).toBeVisible();
  await page.keyboard.press("Meta+f");
  const find = page.getByRole("searchbox", { name: "Find in note" });
  await expect(find).toBeFocused();
  await find.fill("blue moon");
  await expect(page.getByText("1 / 2", { exact: true })).toBeVisible();
  await find.press("Enter");
  await expect(page.getByText("2 / 2", { exact: true })).toBeVisible();
  await find.press("Shift+Enter");
  await expect(page.getByText("1 / 2", { exact: true })).toBeVisible();
  await find.press("Escape");
  await expect(find).toHaveCount(0);
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  await page.keyboard.press("Control+f");
  await expect(page.locator(".cm-search input[name=search]")).toBeFocused();
  await page.locator(".cm-search input[name=search]").pressSequentially("moon");
  await expect(page.locator(".cm-searchMatch")).toHaveCount(2);
});

test("downloads a note as a real Word document and editable PowerPoint", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as any).__test.external("Office export.md", "# Office & Markdown\n\n**Editable report text**\n\n| Name | Value |\n| --- | --- |\n| Launch | Ready |\n\n## Second section\n\nText for the second slide.");
  });
  await goGlobal(page, "All files");
  await page.getByRole("button", { name: "Office export", exact: true }).click();
  async function download(format: string) {
    await page.getByLabel("Download note").click();
    await page.getByRole("button", { name: format === "docx" ? "Word (DOCX)" : "PowerPoint (PPTX)", exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__test.exportedOffice?.extension)).toBe(format);
    const result = await page.evaluate(() => (window as any).__test.exportedOffice);
    expect(result.filename).toMatch(new RegExp(`^Office_export_\\d{8}\\.${format}$`));
    return JSZip.loadAsync(result.data, { base64: true });
  }
  const word = await download("docx");
  const xml = await word.file("word/document.xml")!.async("string");
  expect(xml).toContain("Office &amp; Markdown");
  expect(xml).toContain("<w:b/>");
  expect(xml).toContain("<w:tbl>");
  const deck = await download("pptx");
  expect(await deck.file("ppt/slides/slide1.xml")!.async("string")).toContain("Editable report text");
  expect(await deck.file("ppt/slides/slide2.xml")!.async("string")).toContain("Text for the second slide.");
});
