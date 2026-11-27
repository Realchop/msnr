export type Engine = "pdflatex" | "xelatex" | "lualatex";

export const ENGINES: readonly Engine[] = ["pdflatex", "xelatex", "lualatex"];

export interface CompileResult {
  /** True when the compile finished with exit code 0. */
  ok: boolean;
  /** True when a (possibly partial) PDF was produced by this run. */
  pdf: boolean;
  /** Set when a newer compile request replaced this one in the queue. */
  superseded?: boolean;
  engine: Engine;
  buildId: number;
  durationMs: number;
  log: string;
  errors: string[];
}

export interface StatusResponse {
  engines: Engine[];
  defaultEngine: Engine;
  hasPdf: boolean;
  workspace: string;
}

export interface ProjectFile {
  name: string;
  kind: "tex" | "bib";
}

export interface FileListResponse {
  files: ProjectFile[];
}

export interface FileResponse {
  name: string;
  content: string;
}
