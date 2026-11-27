import {
  snippet,
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { StreamLanguage } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import type { EditorView } from "@codemirror/view";

/** Commands offered by the autocomplete popup (without the leading slash). */
const COMMANDS = [
  "documentclass",
  "usepackage",
  "begin",
  "end",
  "title",
  "author",
  "date",
  "maketitle",
  "tableofcontents",
  "section",
  "subsection",
  "subsubsection",
  "paragraph",
  "label",
  "ref",
  "eqref",
  "cite",
  "citep",
  "citet",
  "parencite",
  "textcite",
  "autocite",
  "nocite",
  "bibliography",
  "bibliographystyle",
  "addbibresource",
  "printbibliography",
  "caption",
  "includegraphics",
  "item",
  "footnote",
  "emph",
  "textbf",
  "textit",
  "underline",
  "texttt",
  "textsc",
  "url",
  "href",
  "frac",
  "dfrac",
  "sqrt",
  "left",
  "right",
  "sum",
  "prod",
  "int",
  "infty",
  "partial",
  "nabla",
  "alpha",
  "beta",
  "gamma",
  "delta",
  "epsilon",
  "theta",
  "lambda",
  "mu",
  "pi",
  "sigma",
  "phi",
  "omega",
  "cdot",
  "times",
  "leq",
  "geq",
  "neq",
  "approx",
  "rightarrow",
  "Rightarrow",
  "mathbb",
  "mathcal",
  "mathrm",
  "operatorname",
  "centering",
  "newline",
  "clearpage",
  "hspace",
  "vspace",
];

const commandOptions: Completion[] = COMMANDS.map((name) => ({
  label: `\\${name}`,
  type: "keyword",
  detail: "command",
}));

const commandSnippets: Completion[] = [
  snippetCompletion("\\section{${}}", { label: "\\section", detail: "section", type: "keyword" }),
  snippetCompletion("\\subsection{${}}", { label: "\\subsection", detail: "section", type: "keyword" }),
  snippetCompletion("\\frac{${}}{${}}", { label: "\\frac", detail: "fraction", type: "keyword" }),
  snippetCompletion("\\sqrt{${}}", { label: "\\sqrt", detail: "root", type: "keyword" }),
  snippetCompletion("\\textbf{${}}", { label: "\\textbf", detail: "bold", type: "keyword" }),
  snippetCompletion("\\textit{${}}", { label: "\\textit", detail: "italic", type: "keyword" }),
  snippetCompletion("\\emph{${}}", { label: "\\emph", detail: "emphasis", type: "keyword" }),
  snippetCompletion("\\href{${url}}{${text}}", { label: "\\href", detail: "link", type: "keyword" }),
  snippetCompletion("\\includegraphics[width=${0.8\\linewidth}]{${file}}", {
    label: "\\includegraphics",
    detail: "figure",
    type: "keyword",
  }),
  snippetCompletion("\\begin{figure}[htbp]\n\t\\centering\n\t\\includegraphics[width=0.8\\linewidth]{${file}}\n\t\\caption{${}}\n\t\\label{fig:${}}\n\\end{figure}", {
    label: "figure",
    detail: "environment",
    type: "keyword",
  }),
];

const ENVIRONMENTS = [
  "document",
  "abstract",
  "itemize",
  "enumerate",
  "description",
  "figure",
  "table",
  "tabular",
  "center",
  "quote",
  "verbatim",
  "equation",
  "equation*",
  "align",
  "align*",
  "gather",
  "gather*",
  "cases",
  "matrix",
  "pmatrix",
  "bmatrix",
  "vmatrix",
  "theorem",
  "proof",
  "minipage",
];

/** Snippets that complete a `\begin{...}` whose opening brace is already typed. */
const environmentSnippets: Completion[] = ENVIRONMENTS.map((env) => {
  const template = `${env}}\n\t\${}\n\\end{${env}}`;
  const applySnippet = snippet(template);
  return {
    label: env,
    detail: "environment",
    type: "keyword",
    apply: (view: EditorView, completion: Completion, from: number, to: number) => {
      // closeBrackets already inserted the matching `}` after the cursor.
      // Include it in the replacement so we don't produce `...\end{env}}`.
      const end = view.state.sliceDoc(to, to + 1) === "}" ? to + 1 : to;
      applySnippet(view, completion, from, end);
    },
  };
});

let citationKeys: string[] = [];

/** Called by the UI whenever .bib files change, so `\cite{` can autocomplete. */
export function setCitationKeys(keys: string[]): void {
  citationKeys = [...new Set(keys)].sort((a, b) => a.localeCompare(b));
}

function latexCompletion(context: CompletionContext): CompletionResult | null {
  // Inside `\cite{...}` — offer keys from the project's .bib files.
  const citation = context.matchBefore(
    /(?:\\[A-Za-z]*cite[A-Za-z]*\*?)(?:\[[^\]\n]*\])*\{[^}\n]*$/,
  );
  if (citation && citationKeys.length) {
    const brace = citation.text.lastIndexOf("{");
    return {
      from: citation.from + brace + 1,
      options: citationKeys.map((key) => ({
        label: key,
        type: "variable",
        detail: "bib entry",
      })),
      validFor: /^[^}\n]*$/,
    };
  }

  // Inside `\begin{` — offer environment names and a matching `\end`.
  const begin = context.matchBefore(/\\begin\{[A-Za-z*]*$/);
  if (begin) {
    return {
      from: begin.from + begin.text.indexOf("{") + 1,
      options: environmentSnippets,
      validFor: /^[A-Za-z*]*$/,
    };
  }

  // After a backslash — offer commands.
  const command = context.matchBefore(/\\[A-Za-z]*$/);
  if (!command || command.from === command.to) return null;

  return {
    from: command.from,
    options: [...commandSnippets, ...commandOptions],
    validFor: /^\\[A-Za-z]*$/,
  };
}

// `stex` gives us LaTeX tokenization/highlighting; languageData wires up
// completion so it works with the autocompletion that `basicSetup` installs.
export const latexLanguage = StreamLanguage.define({
  ...stex,
  languageData: { autocomplete: latexCompletion },
});
