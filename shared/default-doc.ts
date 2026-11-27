export const DEFAULT_DOC = String.raw`\documentclass[11pt]{article}
\usepackage[margin=1in]{geometry}
\usepackage{amsmath,amssymb}

\title{Underleaf}
\author{You}
\date{\today}

\begin{document}
\maketitle

\begin{abstract}
A tiny local Overleaf: CodeMirror on the left, a real \LaTeX{} compile on
the right. Press \verb|Ctrl/Cmd + Enter| to compile, or enable \textbf{Auto}
in the header to refresh the PDF after a short pause.
\end{abstract}

\section{Getting started}
Type on the left. Press \verb|Ctrl/Cmd + Enter| (or the Recompile button)
to compile with \verb|latexmk|. Enable \textbf{Auto} in the header to compile
about 2.5 seconds after you stop typing. The log button in the header shows the
compiler output.

\section{A little math}
Inline math works: $e^{i\pi} + 1 = 0$. Display math too:
\begin{equation}
  \int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}.
\end{equation}

\section{Things to try}
\begin{itemize}
  \item Break something on purpose, e.g. \verb|\thiscommanddoesnotexist|,
        and inspect the error in the log.
  \item Switch the engine to XeLaTeX or LuaLaTeX in the header.
  \item Add a bibliography: click \texttt{+ .bib}, then use
        \verb|\bibliographystyle{plain}| and
        \verb|\bibliography{references}| in this file before
        \verb|\end{document}|, and cite with \verb|\cite{example2024}|.
  \item Drag the divider between the editor and the preview.
\end{itemize}

\end{document}
`;
