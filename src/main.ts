import "./style.css";

import { basicSetup } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { oneDark } from "@codemirror/theme-one-dark";
import { vim } from "@replit/codemirror-vim";

import { DEFAULT_DOC } from "../shared/default-doc";
import {
  ENGINES,
  type CompileResult,
  type Engine,
  type StatusResponse,
} from "../shared/types";
import { latexLanguage } from "./latex";

const STORAGE_ENGINE = "underleaf.engine";
const STORAGE_SPLIT = "underleaf.split";
const STORAGE_VIM = "underleaf.vim";
const DEBOUNCE_MS = 2500;

const ENGINE_LABELS: Record<Engine, string> = {
  pdflatex: "pdfLaTeX",
  xelatex: "XeLaTeX",
  lualatex: "LuaLaTeX",
};

function el<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing element: ${selector}`);
  return node;
}

const editorHost = el<HTMLDivElement>("#editor");
const engineSelect = el<HTMLSelectElement>("#engine");
const compileButton = el<HTMLButtonElement>("#compile");
const downloadButton = el<HTMLButtonElement>("#download");
const logButton = el<HTMLButtonElement>("#log-toggle");
const vimButton = el<HTMLButtonElement>("#vim-toggle");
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
let lastCompiledSource: string | null = null;
let compileTimer: number | undefined;
let requestSeq = 0;
let pdfAvailable = false;
let lastLog = "";
let lastErrors: string[] = [];

const vimCompartment = new Compartment();
let vimEnabled = localStorage.getItem(STORAGE_VIM) === "1";

// ---------------------------------------------------------------------------
// Tiny helpers
// ---------------------------------------------------------------------------

function isEngine(value: string | null): value is Engine {
  return value !== null && (ENGINES as readonly string[]).includes(value);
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
// Compilation
// ---------------------------------------------------------------------------

function scheduleCompile(): void {
  window.clearTimeout(compileTimer);
  compileTimer = window.setTimeout(() => {
    void compileNow();
  }, DEBOUNCE_MS);
}

async function compileNow(force = false): Promise<void> {
  window.clearTimeout(compileTimer);
  const source = view.state.doc.toString();
  if (!force && source === lastCompiledSource) return;

  const seq = ++requestSeq;
  setStatus("compiling", "Compiling…");
  compileButton.disabled = true;

  try {
    const result = await api<CompileResult>("/api/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source, engine }),
    });

    if (seq !== requestSeq || result.superseded) return;
    lastCompiledSource = source;
    applyResult(result);
  } catch (error) {
    if (seq !== requestSeq) return;
    lastCompiledSource = null;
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
        basicSetup,
        latexLanguage,
        oneDark,
        vimCompartment.of(vimEnabled ? vim({ status: true }) : []),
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
          if (!update.docChanged) return;
          updateDocMeta();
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
    showLog(`Could not clean the build directory.\n\n${error instanceof Error ? error.message : String(error)}`);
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

async function loadSource(): Promise<string> {
  try {
    return (await api<{ source: string }>("/api/source")).source;
  } catch {
    return DEFAULT_DOC;
  }
}

async function loadStatus(): Promise<StatusResponse | null> {
  try {
    return await api<StatusResponse>("/api/status");
  } catch {
    return null;
  }
}

async function init(): Promise<void> {
  setStatus("idle", "Loading…");
  setEngineOptions([...ENGINES], "pdflatex");
  vimButton.classList.toggle("active", vimEnabled);
  restoreSplit();

  const [source, status] = await Promise.all([loadSource(), loadStatus()]);

  if (status) {
    setEngineOptions(status.engines, status.defaultEngine);
    if (status.hasPdf) {
      pdfAvailable = true;
      downloadButton.disabled = false;
      previewBody.classList.add("has-pdf");
      pdfFrame.src = `/api/pdf?t=${Date.now()}#view=FitH&toolbar=0`;
    }
  }

  view = createEditor(source);
  updateDocMeta();
  setStatus("idle", "Ready");
  void compileNow(true);
}

void init();
