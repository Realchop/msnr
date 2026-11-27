import "./style.css";

import { basicSetup } from "codemirror";
import { indentLess, insertTab } from "@codemirror/commands";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { oneDark } from "@codemirror/theme-one-dark";
import { vim } from "@replit/codemirror-vim";

import { DEFAULT_DOC } from "../shared/default-doc";
import {
  ENGINES,
  type CompileResult,
  type Engine,
  type FileResponse,
  type ProjectFile,
  type StatusResponse,
} from "../shared/types";
import { bibtexLanguage } from "./bibtex";
import { latexLanguage, setCitationKeys } from "./latex";

const STORAGE_ENGINE = "underleaf.engine";
const STORAGE_SPLIT = "underleaf.split";
const STORAGE_VIM = "underleaf.vim";
const STORAGE_AUTO = "underleaf.auto";
const DEBOUNCE_MS = 2500;
const SAVE_DEBOUNCE_MS = 1000;

const ENGINE_LABELS: Record<Engine, string> = {
  pdflatex: "pdfLaTeX",
  xelatex: "XeLaTeX",
  lualatex: "LuaLaTeX",
};

const BIB_TEMPLATE = `@article{example2024,
  author  = {Doe, Jane},
  title   = {An Example Article},
  journal = {Journal of Examples},
  year    = {2024},
  volume  = {1},
  pages   = {1--10},
}
`;

function el<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing element: ${selector}`);
  return node;
}

const editorHost = el<HTMLDivElement>("#editor");
const fileTabs = el<HTMLDivElement>("#file-tabs");
const newBibButton = el<HTMLButtonElement>("#new-bib");
const engineSelect = el<HTMLSelectElement>("#engine");
const compileButton = el<HTMLButtonElement>("#compile");
const downloadButton = el<HTMLButtonElement>("#download");
const logButton = el<HTMLButtonElement>("#log-toggle");
const vimButton = el<HTMLButtonElement>("#vim-toggle");
const autoButton = el<HTMLButtonElement>("#auto-toggle");
const cleanButton = el<HTMLButtonElement>("#clean");
const statusEl = el<HTMLSpanElement>("#status");
const statusText = el<HTMLSpanElement>("#status-text");
const docMeta = el<HTMLSpanElement>("#doc-meta");
const buildMeta = el<HTMLSpanElement>("#build-meta");
const pdfFrame = el<HTMLIFrameElement>("#pdf");
const previewBody = el<HTMLDivElement>(".preview-body");
const logPanel = el<HTMLElement>("#log-panel");
const logEl = el<HTMLPreElement>("#log");
const logMeta = el<HTMLSpanElement>("#log-meta");
const logClose = el<HTMLButtonElement>("#log-close");
const panes = el<HTMLDivElement>("#panes");
const splitter = el<HTMLDivElement>("#splitter");

let view!: EditorView;
let engine: Engine = "pdflatex";
let files: string[] = ["main.tex"];
let activeFile = "main.tex";
let switchingFile = false;
let lastCompiledSignature: string | null = null;
let compileTimer: number | undefined;
let saveTimer: number | undefined;
let requestSeq = 0;
let pdfAvailable = false;
let lastLog = "";
let lastErrors: string[] = [];

const docs = new Map<string, string>();
const savedDocs = new Map<string, string>();

const vimCompartment = new Compartment();
const languageCompartment = new Compartment();
let vimEnabled = localStorage.getItem(STORAGE_VIM) === "1";
let autoCompileEnabled = localStorage.getItem(STORAGE_AUTO) === "1";

// ---------------------------------------------------------------------------
// Tiny helpers
// ---------------------------------------------------------------------------

function isEngine(value: string | null): value is Engine {
  return value !== null && (ENGINES as readonly string[]).includes(value);
}

function isBibFile(name: string): boolean {
  return name.toLowerCase().endsWith(".bib");
}

function languageFor(name: string): Extension {
  return isBibFile(name) ? bibtexLanguage : latexLanguage;
}

function sortFileNames(names: string[]): string[] {
  return [...new Set(names)].sort((a, b) => {
    if (a === "main.tex") return -1;
    if (b === "main.tex") return 1;
    return a.localeCompare(b);
  });
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === "string") message = body.error;
    } catch {
      // response wasn't JSON
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

type StatusKind = "idle" | "compiling" | "ok" | "error" | "offline";

function setStatus(kind: StatusKind, text: string): void {
  statusEl.dataset.kind = kind;
  statusText.textContent = text;
}

function setLogOpen(open: boolean): void {
  logPanel.hidden = !open;
  logButton.classList.toggle("active", open);
}

function renderLog(text: string, errors: string[] = []): void {
  const fragment = document.createDocumentFragment();

  if (errors.length) {
    for (const error of errors) {
      const span = document.createElement("span");
      span.className = "log-error log-summary";
      span.textContent = `✗ ${error}\n`;
      fragment.append(span);
    }
    const rule = document.createElement("span");
    rule.className = "log-rule";
    rule.textContent = `${"─".repeat(60)}\n`;
    fragment.append(rule);
  }

  for (const line of (text || "(no compiler output)").split("\n")) {
    const span = document.createElement("span");
    if (/^\s*!|^l\.\d+|^[^:\s]+\.(?:tex|sty|cls|bib|aux):\d+:/.test(line)) {
      span.className = "log-error";
    } else if (/warning/i.test(line)) {
      span.className = "log-warn";
    }
    span.textContent = `${line}\n`;
    fragment.append(span);
  }

  logEl.replaceChildren(fragment);
  logEl.scrollTop = errors.length ? 0 : logEl.scrollHeight;
}

function showLog(text: string, errors: string[] = []): void {
  lastLog = text;
  lastErrors = errors;
  setLogOpen(true);
  renderLog(text, errors);
}

// ---------------------------------------------------------------------------
// Project files
// ---------------------------------------------------------------------------

function projectSignature(): string {
  return [...docs.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, content]) => `${name}\u0000${content}`)
    .join("\u0000");
}

function refreshCitationKeys(): void {
  const keys = new Set<string>();
  for (const [name, content] of docs) {
    if (!isBibFile(name)) continue;
    for (const match of content.matchAll(/@[A-Za-z]+\s*[{(]\s*([^,\s]+)\s*,/g)) {
      keys.add(match[1]);
    }
  }
  setCitationKeys([...keys]);
}

function renderTabs(): void {
  fileTabs.replaceChildren(
    ...files.map((name) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "file-tab";
      button.classList.toggle("active", name === activeFile);
      if (isBibFile(name)) button.classList.add("bib");
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", String(name === activeFile));
      button.title = name;

      const dot = document.createElement("span");
      dot.className = "tab-dot";
      const label = document.createElement("span");
      label.textContent = name;
      button.append(dot, label);

      button.addEventListener("click", () => {
        void switchFile(name);
      });
      return button;
    }),
  );

  fileTabs.querySelector(".file-tab.active")?.scrollIntoView({
    block: "nearest",
    inline: "nearest",
  });
}

async function switchFile(name: string): Promise<void> {
  if (!view || name === activeFile) return;

  const previousFile = activeFile;
  docs.set(previousFile, view.state.doc.toString());

  let content = docs.get(name);
  if (content === undefined) {
    try {
      content = (await api<FileResponse>(`/api/files/${encodeURIComponent(name)}`)).content;
      docs.set(name, content);
      savedDocs.set(name, content);
    } catch {
      content = "";
    }
  }

  activeFile = name;
  switchingFile = true;
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: content },
    effects: languageCompartment.reconfigure(languageFor(name)),
    selection: { anchor: 0 },
  });
  switchingFile = false;

  refreshCitationKeys();
  renderTabs();
  updateDocMeta();
  view.focus();
}

async function createBibFile(): Promise<void> {
  if (!view) return;

  const answer = window.prompt("New bibliography file name", "references.bib");
  if (answer === null) return;

  let name = answer.trim();
  if (!name) return;
  if (!name.toLowerCase().endsWith(".bib")) name += ".bib";

  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.bib$/.test(name)) {
    window.alert("Use letters, digits, dots, dashes or underscores, ending in .bib.");
    return;
  }

  if (docs.has(name)) {
    await switchFile(name);
    return;
  }

  try {
    const created = await api<{ ok: boolean; exists?: boolean }>(
      `/api/files/${encodeURIComponent(name)}?createOnly=1`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: BIB_TEMPLATE }),
      },
    );

    // The name already existed on disk — open it instead of overwriting it.
    const content = created.ok
      ? BIB_TEMPLATE
      : (await api<FileResponse>(`/api/files/${encodeURIComponent(name)}`)).content;

    docs.set(name, content);
    savedDocs.set(name, content);
    files = sortFileNames([...files, name]);
    refreshCitationKeys();
    renderTabs();
    setStatus("idle", created.ok ? `Created ${name}` : `Opened ${name}`);
    await switchFile(name);
  } catch (error) {
    setStatus("offline", "Server offline");
    showLog(
      `Could not create ${name}.\n\n${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Persistence + compilation
// ---------------------------------------------------------------------------

async function saveDocs(): Promise<void> {
  for (const [name, content] of docs) {
    if (savedDocs.get(name) === content) continue;
    await api<{ ok: boolean }>(`/api/files/${encodeURIComponent(name)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    });
    savedDocs.set(name, content);
  }
}

function scheduleSave(): void {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    void saveDocs().catch(() => {
      // The next compile retries; don't spam the UI while typing.
    });
  }, SAVE_DEBOUNCE_MS);
}

function scheduleCompile(): void {
  window.clearTimeout(compileTimer);
  if (!autoCompileEnabled) return;
  compileTimer = window.setTimeout(() => {
    void compileNow();
  }, DEBOUNCE_MS);
}

async function compileNow(force = false): Promise<void> {
  window.clearTimeout(compileTimer);
  window.clearTimeout(saveTimer);

  const source = docs.get("main.tex") ?? "";
  const signature = projectSignature();
  if (!force && signature === lastCompiledSignature) return;

  const seq = ++requestSeq;
  setStatus("compiling", "Compiling…");
  compileButton.disabled = true;

  try {
    await saveDocs();

    const result = await api<CompileResult>("/api/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source, engine }),
    });

    if (seq !== requestSeq || result.superseded) return;
    lastCompiledSignature = signature;
    applyResult(result);
  } catch (error) {
    if (seq !== requestSeq) return;
    lastCompiledSignature = null;
    setStatus("offline", "Server offline");
    showLog(
      "Could not reach the Underleaf compile server.\n\n" +
        `${error instanceof Error ? error.message : String(error)}\n\n` +
        "Start it with: npm run dev",
    );
  } finally {
    if (seq === requestSeq) compileButton.disabled = false;
  }
}

function applyResult(result: CompileResult): void {
  lastLog = result.log;
  lastErrors = result.errors;
  buildMeta.textContent = `${ENGINE_LABELS[result.engine]} · ${result.durationMs} ms`;
  logMeta.textContent = result.errors.length
    ? `${result.errors.length} ${result.errors.length === 1 ? "error" : "errors"}`
    : "no errors";

  // Serve partial PDFs too, like Overleaf does when a document has errors.
  if (result.pdf && result.buildId > 0) {
    pdfAvailable = true;
    downloadButton.disabled = false;
    previewBody.classList.add("has-pdf");
    pdfFrame.src = `/api/pdf?build=${result.buildId}#view=FitH&toolbar=0`;
  }

  if (result.ok) {
    setStatus("ok", `Compiled in ${result.durationMs} ms`);
    if (!logPanel.hidden) renderLog(result.log);
  } else {
    const count = result.errors.length;
    setStatus(
      "error",
      count ? `Compile failed — ${count} ${count === 1 ? "error" : "errors"}` : "Compile failed",
    );
    showLog(result.log || "The compiler produced no output.", result.errors);
  }
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

function updateDocMeta(): void {
  const text = view.state.doc.toString();
  const words = text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  docMeta.textContent = `${words.toLocaleString()} words · ${text.length.toLocaleString()} chars`;
}

function createEditor(doc: string): EditorView {
  return new EditorView({
    parent: editorHost,
    state: EditorState.create({
      doc,
      extensions: [
        // Vim must come before other keymaps so it can stop those events.
        vimCompartment.of(vimEnabled ? vim({ status: true }) : []),
        basicSetup,
        languageCompartment.of(languageFor(activeFile)),
        oneDark,
        EditorView.lineWrapping,
        EditorView.theme({
          "&": {
            height: "100%",
            fontSize: "14px",
          },
          ".cm-scroller": {
            fontFamily: "var(--mono)",
            lineHeight: "1.7",
          },
          ".cm-content": {
            padding: "14px 0",
          },
          ".cm-gutters": {
            backgroundColor: "transparent",
            border: "none",
            paddingLeft: "10px",
          },
          ".cm-activeLine": {
            backgroundColor: "rgba(255, 255, 255, 0.035)",
          },
          ".cm-activeLineGutter": {
            backgroundColor: "rgba(255, 255, 255, 0.035)",
          },
        }),
        keymap.of([
          // Keep Tab inside the editor instead of moving focus. When a snippet
          // is active its (higher-precedence) keymap still handles Tab.
          { key: "Tab", run: insertTab, shift: indentLess },
          {
            key: "Mod-Enter",
            run: () => {
              void compileNow(true);
              return true;
            },
          },
          {
            key: "Mod-s",
            run: () => {
              void compileNow(true);
              return true;
            },
          },
        ]),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged || switchingFile) return;
          docs.set(activeFile, update.state.doc.toString());
          if (isBibFile(activeFile)) refreshCitationKeys();
          updateDocMeta();
          scheduleSave();
          scheduleCompile();
        }),
      ],
    }),
  });
}

// ---------------------------------------------------------------------------
// Header controls
// ---------------------------------------------------------------------------

function setEngineOptions(engines: Engine[], preferred: Engine): void {
  const options = engines.length ? engines : [preferred];
  engineSelect.replaceChildren(
    ...options.map((option) => {
      const node = document.createElement("option");
      node.value = option;
      node.textContent = ENGINE_LABELS[option];
      return node;
    }),
  );

  const saved = localStorage.getItem(STORAGE_ENGINE);
  const chosen = isEngine(saved) && options.includes(saved) ? saved : preferred;
  engine = chosen;
  engineSelect.value = chosen;
}

engineSelect.addEventListener("change", () => {
  if (!isEngine(engineSelect.value)) return;
  engine = engineSelect.value;
  localStorage.setItem(STORAGE_ENGINE, engine);
  void compileNow(true);
});

compileButton.addEventListener("click", () => {
  void compileNow(true);
});

newBibButton.addEventListener("click", () => {
  void createBibFile();
});

downloadButton.addEventListener("click", () => {
  if (!pdfAvailable) return;
  const link = document.createElement("a");
  link.href = "/api/pdf?download=1";
  link.download = "main.pdf";
  link.click();
});

logButton.addEventListener("click", () => {
  if (logPanel.hidden) {
    setLogOpen(true);
    renderLog(lastLog, lastErrors);
  } else {
    setLogOpen(false);
  }
});

vimButton.addEventListener("click", () => {
  if (!view) return;
  vimEnabled = !vimEnabled;
  view.dispatch({
    effects: vimCompartment.reconfigure(vimEnabled ? vim({ status: true }) : []),
  });
  vimButton.classList.toggle("active", vimEnabled);
  localStorage.setItem(STORAGE_VIM, vimEnabled ? "1" : "0");
  view.focus();
});

function updateAutoButton(): void {
  autoButton.classList.toggle("active", autoCompileEnabled);
  autoButton.title = autoCompileEnabled
    ? "Automatic compilation is on — click to disable"
    : "Automatic compilation is off — click to enable";
}

autoButton.addEventListener("click", () => {
  autoCompileEnabled = !autoCompileEnabled;
  localStorage.setItem(STORAGE_AUTO, autoCompileEnabled ? "1" : "0");
  updateAutoButton();
  if (autoCompileEnabled) {
    // Catch up on anything edited while auto-compile was off.
    void compileNow();
  } else {
    window.clearTimeout(compileTimer);
  }
});

logClose.addEventListener("click", () => {
  setLogOpen(false);
});

cleanButton.addEventListener("click", async () => {
  cleanButton.disabled = true;
  try {
    await api<{ ok: boolean }>("/api/clean", { method: "POST" });
    pdfAvailable = false;
    downloadButton.disabled = true;
    previewBody.classList.remove("has-pdf");
    pdfFrame.src = "about:blank";
    buildMeta.textContent = "";
    logMeta.textContent = "";
    setStatus("idle", "Build artifacts cleaned");
    showLog("Removed the build directory. Compile to generate a new PDF.");
  } catch (error) {
    setStatus("offline", "Server offline");
    showLog(
      `Could not clean the build directory.\n\n${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    cleanButton.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Splitter
// ---------------------------------------------------------------------------

function setSplit(percent: number): void {
  const clamped = Math.min(75, Math.max(25, percent));
  document.documentElement.style.setProperty("--editor-width", `${clamped}%`);
  localStorage.setItem(STORAGE_SPLIT, String(clamped));
}

function restoreSplit(): void {
  const saved = Number(localStorage.getItem(STORAGE_SPLIT));
  if (Number.isFinite(saved) && saved >= 25 && saved <= 75 && saved !== 0) {
    document.documentElement.style.setProperty("--editor-width", `${saved}%`);
  }
}

let dragging = false;

splitter.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  dragging = true;
  splitter.setPointerCapture(event.pointerId);
  document.body.classList.add("dragging");
});

splitter.addEventListener("pointermove", (event) => {
  if (!dragging) return;
  const rect = panes.getBoundingClientRect();
  setSplit(((event.clientX - rect.left) / rect.width) * 100);
});

function endDrag(event: PointerEvent): void {
  if (!dragging) return;
  dragging = false;
  document.body.classList.remove("dragging");
  if (splitter.hasPointerCapture(event.pointerId)) {
    splitter.releasePointerCapture(event.pointerId);
  }
}

splitter.addEventListener("pointerup", endDrag);
splitter.addEventListener("pointercancel", endDrag);
splitter.addEventListener("dblclick", () => setSplit(50));

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function loadStatus(): Promise<StatusResponse | null> {
  try {
    return await api<StatusResponse>("/api/status");
  } catch {
    return null;
  }
}

async function loadProject(): Promise<void> {
  try {
    const list = await api<{ files: ProjectFile[] }>("/api/files");
    const names = sortFileNames(["main.tex", ...list.files.map((file) => file.name)]);

    const loaded = await Promise.all(
      names.map(async (name) => {
        try {
          const file = await api<FileResponse>(`/api/files/${encodeURIComponent(name)}`);
          return [name, file.content] as const;
        } catch {
          return [name, name === "main.tex" ? DEFAULT_DOC : ""] as const;
        }
      }),
    );

    for (const [name, content] of loaded) {
      docs.set(name, content);
      savedDocs.set(name, content);
    }
    files = names;
  } catch {
    files = ["main.tex"];
    docs.set("main.tex", DEFAULT_DOC);
    savedDocs.set("main.tex", DEFAULT_DOC);
  }
}

async function init(): Promise<void> {
  setStatus("idle", "Loading…");
  setEngineOptions([...ENGINES], "pdflatex");
  vimButton.classList.toggle("active", vimEnabled);
  updateAutoButton();
  restoreSplit();

  const [, status] = await Promise.all([loadProject(), loadStatus()]);

  if (status) {
    setEngineOptions(status.engines, status.defaultEngine);
    if (status.hasPdf) {
      pdfAvailable = true;
      downloadButton.disabled = false;
      previewBody.classList.add("has-pdf");
      pdfFrame.src = `/api/pdf?t=${Date.now()}#view=FitH&toolbar=0`;
    }
  }

  activeFile = "main.tex";
  view = createEditor(docs.get("main.tex") ?? DEFAULT_DOC);
  refreshCitationKeys();
  renderTabs();
  updateDocMeta();
  setStatus("idle", "Ready");
  void compileNow(true);
}

void init();
