import express from "express";
import { execFileSync, spawn } from "node:child_process";
import { access, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_DOC } from "../shared/default-doc";
import { ENGINES, type CompileResult, type Engine, type StatusResponse } from "../shared/types";

const ROOT = path.resolve(import.meta.dirname, "..");
const WORKSPACE = process.env.UNDERLEAF_WORKSPACE
  ? path.resolve(process.env.UNDERLEAF_WORKSPACE)
  : path.join(ROOT, "workspace");
const MAIN_TEX = path.join(WORKSPACE, "main.tex");
const BUILD_DIR = path.join(WORKSPACE, "build");
const PDF_PATH = path.join(BUILD_DIR, "main.pdf");
const PORT = Number(process.env.PORT ?? 3001);
const COMPILE_TIMEOUT_MS = Number(process.env.UNDERLEAF_TIMEOUT_MS ?? 60_000);
const HAS_LATEXMK = commandExists("latexmk");
const EDITABLE_EXTENSIONS = new Set([".tex", ".bib"]);

// Make sure a project exists so the file list always has a main document.
await mkdir(WORKSPACE, { recursive: true });
try {
  await access(MAIN_TEX);
} catch {
  await writeFile(MAIN_TEX, DEFAULT_DOC, "utf8");
}

const app = express();
app.use(express.json({ limit: "4mb" }));

// ---------------------------------------------------------------------------
// TeX
// ---------------------------------------------------------------------------

function commandExists(cmd: string): boolean {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [cmd], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

interface ProcessResult {
  code: number;
  output: string;
  timedOut: boolean;
}

function runProcess(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      detached: process.platform !== "win32",
      env: {
        ...process.env,
        // Keep TeX from hard-wrapping log lines at 79 characters.
        max_print_line: "1000",
        error_line: "254",
        half_error_line: "238",
      },
    });

    let output = "";
    let timedOut = false;

    const append = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > 200_000) output = output.slice(-200_000);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: -1, output: `${output}\n${err.message}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, output, timedOut });
    });
  });
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    // Negative pid targets the whole process group (latexmk spawns TeX).
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}

function tail(text: string, maxChars = 40_000): string {
  const clean = text.replace(/\r/g, "").trimEnd();
  if (clean.length <= maxChars) return clean;
  return `… (output truncated)\n${clean.slice(-maxChars)}`;
}

function extractErrors(log: string): string[] {
  const lines = log.split("\n");
  const errors: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith("!")) {
      const next = lines[i + 1]?.trim() ?? "";
      const location = next.match(/^l\.\d+/)?.[0];
      errors.push(location ? `${line} (${location})` : line);
    } else if (/^[^:\s]+\.(?:tex|sty|cls|bib|aux):\d+:/.test(line)) {
      errors.push(line);
    } else if (/^I couldn't open |^I found no |^Illegal, another/.test(line)) {
      errors.push(line);
    }
  }

  return [...new Set(errors)].slice(0, 30);
}

function buildCommand(engine: Engine): { cmd: string; args: string[] }[] | null {
  const common = [
    "-interaction=nonstopmode",
    "-file-line-error",
    "-synctex=1",
  ];

  if (HAS_LATEXMK && commandExists(engine)) {
    // This is essentially what Overleaf's CLSI runs under the hood.
    const engineFlag = engine === "pdflatex" ? "-pdf" : `-${engine}`;
    return [
      {
        cmd: "latexmk",
        args: [engineFlag, "-outdir=build", ...common, "main.tex"],
      },
    ];
  }

  // latexmk is the happy path; without it, run the engine twice so
  // references and the table of contents settle. Note that plain web2c
  // engines use `-output-directory`, while latexmk uses `-outdir`.
  if (commandExists(engine)) {
    const args = [...common, "-output-directory=build", "main.tex"];
    return [
      { cmd: engine, args },
      { cmd: engine, args },
    ];
  }

  return null;
}

const buildCounter = { value: 0 };

async function runCompile(source: string, engine: Engine): Promise<CompileResult> {
  const started = Date.now();

  await mkdir(WORKSPACE, { recursive: true });
  await mkdir(BUILD_DIR, { recursive: true });
  await writeFile(MAIN_TEX, source, "utf8");
  // A stale PDF would otherwise make a failed compile look successful.
  await rm(PDF_PATH, { force: true });
  // latexmk can otherwise decide "nothing to do" when its dependency database
  // records a failed run, even though the target PDF is missing — which would
  // hide the actual TeX errors from the next compile.
  await rm(path.join(BUILD_DIR, "main.fdb_latexmk"), { force: true });

  const commands = buildCommand(engine);
  if (!commands) {
    const message =
      "No TeX engine found. Install TeX Live (or TinyTeX), which provides " +
      "pdflatex, xelatex, lualatex and latexmk, then restart the server.";
    return {
      ok: false,
      pdf: false,
      engine,
      buildId: buildCounter.value,
      durationMs: Date.now() - started,
      log: message,
      errors: [message],
    };
  }

  let output = "";
  let exitCode = 0;
  let timedOut = false;

  for (const { cmd, args } of commands) {
    const result = await runProcess(cmd, args, WORKSPACE, COMPILE_TIMEOUT_MS);
    output += `${output ? "\n" : ""}$ ${cmd} ${args.join(" ")}\n${result.output}`;
    exitCode = result.code;
    timedOut = result.timedOut;
    if (timedOut) {
      output += "\n[compile timed out]";
      break;
    }
    if (exitCode !== 0) break;
  }

  const pdf = await exists(PDF_PATH);
  if (pdf) buildCounter.value += 1;

  const ok = pdf && exitCode === 0 && !timedOut;
  const errors = extractErrors(output);
  if (!ok && errors.length === 0) {
    errors.push(
      timedOut
        ? `Compilation timed out after ${COMPILE_TIMEOUT_MS / 1000}s.`
        : `Compilation failed (exit code ${exitCode}); see the log for details.`,
    );
  }

  return {
    ok,
    pdf,
    engine,
    buildId: buildCounter.value,
    durationMs: Date.now() - started,
    log: tail(output),
    errors,
  };
}

// ---------------------------------------------------------------------------
// Compile queue: coalesce bursts of requests and never run TeX in parallel.
// ---------------------------------------------------------------------------

interface PendingJob {
  source: string;
  engine: Engine;
  resolve: (result: CompileResult) => void;
}

let pending: PendingJob | null = null;
let busy = false;

function supersededResult(): CompileResult {
  return {
    ok: false,
    pdf: false,
    superseded: true,
    engine: "pdflatex",
    buildId: buildCounter.value,
    durationMs: 0,
    log: "",
    errors: [],
  };
}

function requestCompile(source: string, engine: Engine): Promise<CompileResult> {
  return new Promise((resolve) => {
    // Only the newest queued source matters; drop the one it replaces.
    pending?.resolve(supersededResult());
    pending = { source, engine, resolve };
    void drainQueue();
  });
}

async function drainQueue(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    while (pending) {
      const job = pending;
      pending = null;
      try {
        job.resolve(await runCompile(job.source, job.engine));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        job.resolve({
          ok: false,
          pdf: false,
          engine: job.engine,
          buildId: buildCounter.value,
          durationMs: 0,
          log: `Internal compile error:\n${message}`,
          errors: [message],
        });
      }
    }
  } finally {
    busy = false;
  }
}

// ---------------------------------------------------------------------------
// HTTP API
// ---------------------------------------------------------------------------

const availableEngines = ENGINES.filter((engine) => commandExists(engine));
const defaultEngine: Engine = availableEngines.includes("pdflatex")
  ? "pdflatex"
  : (availableEngines[0] ?? "pdflatex");

function isEngine(value: unknown): value is Engine {
  return typeof value === "string" && (ENGINES as readonly string[]).includes(value);
}

/** Only allow plain .tex/.bib file names in the project root. */
function editableName(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 120) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(raw)) return null;
  if (!EDITABLE_EXTENSIONS.has(path.extname(raw).toLowerCase())) return null;
  return raw;
}

function fileKind(name: string): "tex" | "bib" {
  return name.toLowerCase().endsWith(".bib") ? "bib" : "tex";
}

app.get("/api/files", async (_req, res) => {
  const entries = await readdir(WORKSPACE, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && editableName(entry.name) === entry.name)
    .map((entry) => ({ name: entry.name, kind: fileKind(entry.name) }))
    .sort((a, b) => {
      if (a.name === "main.tex") return -1;
      if (b.name === "main.tex") return 1;
      return a.name.localeCompare(b.name);
    });
  res.json({ files });
});

app.get("/api/files/:name", async (req, res) => {
  const name = editableName(req.params.name);
  if (!name) {
    res.status(400).type("text/plain").send("Invalid file name.");
    return;
  }
  try {
    res.json({ name, content: await readFile(path.join(WORKSPACE, name), "utf8") });
  } catch {
    res.status(404).type("text/plain").send(`File not found: ${name}`);
  }
});

app.put("/api/files/:name", async (req, res) => {
  const name = editableName(req.params.name);
  if (!name) {
    res.status(400).json({ error: "Invalid file name. Use a plain .tex or .bib name." });
    return;
  }

  const content: unknown = req.body?.content;
  if (typeof content !== "string") {
    res.status(400).json({ error: "Expected a JSON body with a `content` string." });
    return;
  }
  if (content.length > 2_000_000) {
    res.status(413).json({ error: "File is too large (2 MB limit)." });
    return;
  }

  await mkdir(WORKSPACE, { recursive: true });
  const target = path.join(WORKSPACE, name);
  // `?createOnly=1` lets the UI create a file without silently overwriting one
  // that already exists (e.g. created outside the browser).
  if (req.query.createOnly !== undefined && (await exists(target))) {
    res.json({ ok: false, exists: true, name });
    return;
  }

  await writeFile(target, content, "utf8");
  res.json({ ok: true, name });
});

app.get("/api/status", async (_req, res) => {
  const status: StatusResponse = {
    engines: availableEngines,
    defaultEngine,
    hasPdf: await exists(PDF_PATH),
    workspace: WORKSPACE,
  };
  res.json(status);
});

app.get("/api/source", async (_req, res) => {
  try {
    res.json({ source: await readFile(MAIN_TEX, "utf8") });
  } catch {
    res.json({ source: DEFAULT_DOC });
  }
});

app.post("/api/compile", async (req, res) => {
  const source: unknown = req.body?.source;
  if (typeof source !== "string") {
    res.status(400).json({ error: "Expected a JSON body with a `source` string." });
    return;
  }
  if (source.length > 2_000_000) {
    res.status(413).json({ error: "Document is too large (2 MB limit)." });
    return;
  }

  const engine = isEngine(req.body?.engine) ? req.body.engine : defaultEngine;
  res.json(await requestCompile(source, engine));
});

app.get("/api/pdf", async (req, res) => {
  if (!(await exists(PDF_PATH))) {
    res.status(404).type("text/plain").send("No PDF has been built yet.");
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  if (req.query.download !== undefined) {
    res.download(PDF_PATH, "main.pdf");
  } else {
    res.sendFile(PDF_PATH);
  }
});

app.post("/api/clean", async (_req, res) => {
  await rm(BUILD_DIR, { recursive: true, force: true });
  res.json({ ok: true });
});

// In production (`npm run build && npm start`) serve the built frontend too.
const DIST = path.join(ROOT, "dist");
const HAS_DIST = await exists(DIST);
if (HAS_DIST) {
  app.use(express.static(DIST));
  app.use((req, res, next) => {
    if (req.method === "GET" && req.accepts("html")) {
      res.sendFile(path.join(DIST, "index.html"));
    } else {
      next();
    }
  });
}

app.listen(PORT, "127.0.0.1", () => {
  console.log(`Underleaf compile server → http://127.0.0.1:${PORT}`);
  console.log(`  workspace: ${WORKSPACE}`);
  console.log(
    `  engines:   ${availableEngines.length ? availableEngines.join(", ") : "none found"}` +
      `  (latexmk: ${HAS_LATEXMK ? "yes" : "no"})`,
  );
  if (!HAS_DIST) {
    console.log("  UI:        not built — run `npm run dev`, or `npm run build` for this server.");
  }
});
