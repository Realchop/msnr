# Underleaf

A tiny local [Overleaf](https://www.overleaf.com): a CodeMirror editor on the left,
a real LaTeX compile on the right, and a live PDF preview that refreshes when you
stop typing.

```
┌─────────────────────────────────────────────────────────────┐
│ Underleaf   Engine: pdfLaTeX   Recompile  PDF  Log  Clean   │
├──────────────────────────────┬──────────────────────────────┤
│ main.tex                     │ main.pdf                     │
│                              │                              │
│  \documentclass{article}     │   ┌────────────────────┐     │
│  \begin{document}            │   │                    │     │
│  Hello, \LaTeX!              │   │   Hello, LaTeX!    │     │
│  \end{document}              │   │                    │     │
│                              │   └────────────────────┘     │
└──────────────────────────────┴──────────────────────────────┘
```

## What it uses

- **Editor:** CodeMirror 6 with LaTeX syntax highlighting, autocomplete for
  commands/environments, and snippet placeholders.
- **Frontend:** Vite + TypeScript, no framework.
- **Server:** a small Express + TypeScript process that writes project files into
  `workspace/` (`main.tex`, extra `.tex`/`.bib` files) and runs `latexmk` (or the
  selected engine directly).
- **TeX backend:** a local TeX Live installation driven by `latexmk` — the same
  combination Overleaf's open-source
  [CLSI](https://github.com/overleaf/clsi) service uses. Overleaf runs CLSI in
  Docker with its own queue/API; for a single local user there is no reason to
  reproduce that layer, so Underleaf calls `latexmk` directly. If `latexmk` is
  unavailable it falls back to invoking the engine twice.

## Requirements

- Node.js 20.19+ (Vite 8)
- A TeX distribution with `latexmk`, e.g.:
  - **Arch:** `sudo pacman -S texlive-latexrecommended texlive-latexextra latexmk`
  - **Debian/Ubuntu:** `sudo apt install texlive-latex-recommended texlive-latex-extra latexmk`
  - **macOS:** [MacTeX](https://tug.org/mactex/)
  - **TinyTeX:** `tlmgr install latexmk` plus whatever packages your document needs

Check that it works:

```bash
latexmk -v
pdflatex --version
```

## Run it

```bash
npm install
npm run dev
```

Open **http://localhost:5173**. The Vite dev server proxies `/api` to the compile
server on port `3001`.

For a production-ish run:

```bash
npm run build
npm start
```

Open **http://127.0.0.1:3001** (the server serves the built `dist/` too).

## Features

- **Live compile** — **Auto** is off by default, so you compile on demand with
  **Recompile** or <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd>. Turn **Auto**
  on in the header to compile ~2.5 s after you stop typing; the setting is
  remembered. The queue coalesces bursts, and only the newest source is compiled.
- **Partial PDFs** — like Overleaf, if LaTeX emits errors but still produces a PDF,
  you'll see the PDF *and* the error state.
- **Compiler log** — auto-opens on failure, with errors highlighted. Toggle it
  any time from the header.
- **Engines** — pdfLaTeX, XeLaTeX, or LuaLaTeX via the header dropdown
  (persisted in `localStorage`).
- **Autocomplete** — type `\` for commands, `\begin{` for environment
  snippets with a matching `\end{...}`, or `\cite{` for keys from the project's
  `.bib` files. <kbd>Tab</kbd> inserts indentation inside the editor, and
  moves through snippet placeholders while a snippet is active.
- **Bibliography support** — create and edit `.bib` files from the tab bar;
  BibTeX runs automatically through `latexmk` when you use
  `\bibliography{...}`. Citation keys autocomplete in `\cite{...}`.
- **Multiple files** — tabs for `main.tex` and any extra `.tex`/`.bib` files you
  create (extra `.tex` files can be pulled in with `\input`/`\include`).
- **Optional Vim mode** — toggle **Vim** in the header for Vim keybindings
  (with a mode/status bar). Off by default; the setting is remembered.
- **Draggable split** — drag the divider, double-click it to reset, size is
  persisted.
- **Persistence** — every open file is auto-saved to the workspace and restored
  on reload; the PDF is rebuilt from the files on disk.

### Shortcuts

| Shortcut | Action |
| --- | --- |
| <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd> | Compile now |
| <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>S</kbd> | Compile/save now |
| <kbd>Tab</kbd> | Insert a tab / indent selection (next snippet placeholder when one is active) |
| <kbd>Shift</kbd> + <kbd>Tab</kbd> | Outdent the line/selection |
| <kbd>Ctrl</kbd> + <kbd>Space</kbd> | Trigger autocomplete |

## Configuration

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3001` | Compile server port |
| `UNDERLEAF_API` | `http://127.0.0.1:3001` | Dev proxy target for `/api` |
| `UNDERLEAF_WORKSPACE` | `./workspace` | Where `main.tex` and `build/` live |
| `UNDERLEAF_TIMEOUT_MS` | `60000` | Per-engine-run timeout |

The server binds to `127.0.0.1` only, so it isn't exposed to your network. The
compiler process gets a fresh process group so a timeout can kill `latexmk` and
the TeX process it spawned.

## Project layout

```
underleaf/
├── index.html              # app shell
├── src/
│   ├── main.ts             # editor setup, file tabs, compile loop, UI wiring
│   ├── latex.ts            # stex language + command/citation completion
│   ├── bibtex.ts           # small BibTeX syntax-highlighting stream parser
│   └── style.css
├── server/
│   └── index.ts            # Express API + TeX invocation + compile queue
├── shared/
│   ├── types.ts            # request/response types shared by both sides
│   └── default-doc.ts      # starter document
├── workspace/              # generated: .tex/.bib project files + build/ (gitignored)
└── dist/                   # generated by `npm run build` (gitignored)
```

### API

- `GET /api/status` — available engines, default engine, whether a PDF exists
- `GET /api/files` — list editable project files (`.tex`, `.bib`)
- `GET /api/files/:name` — read a project file
- `PUT /api/files/:name` — save a project file (`{ content }`)
- `GET /api/source` — saved `main.tex` (legacy convenience endpoint)
- `POST /api/compile` — `{ source, engine }` → `{ ok, pdf, buildId, durationMs, log, errors }`
- `GET /api/pdf` — current PDF (`?download=1` for an attachment)
- `POST /api/clean` — delete the build directory

## Limitations

- **Flat project files.** Editable files live in the workspace root; there's no
  UI for subdirectories, renaming, or deleting files yet. Binary assets (images,
  `.cls`, `.sty`, etc.) can be dropped into `workspace/` manually, and extra
  `.tex`/`.bib` files in the root are picked up when you reload the page.
- **Built-in PDF viewer.** It reloads the iframe after each compile; there's no
  SyncTeX click-to-jump or scroll-position preservation.
- **No collaboration, auth, or sandboxing.** It's meant to run on your machine.
- Compilation runs offline in the normal TeX way; `-shell-escape` is not enabled.

## Troubleshooting

- **"Server offline"** — make sure `npm run dev` is running (or `npm start` after
  `npm run build`).
- **"No TeX engine found"** — install TeX Live/TinyTeX as described above, then
  restart the server.
- **A package is missing** — install it with your TeX distribution, e.g.
  `tlmgr install booktabs` or `sudo apt install texlive-latex-extra`.
- **Compile hangs** — the server kills a run after 60 s; check the log panel.
- **Stuck build state** — press **Clean** to remove `workspace/build/`.
