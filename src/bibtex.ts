import { StreamLanguage, type StreamParser } from "@codemirror/language";

interface BibState {
  /** The next bare word is the entry key (right after `@article{`). */
  expectKey: boolean;
}

/**
 * A small BibTeX tokenizer. `@codemirror/legacy-modes` doesn't ship one, and
 * the format is simple enough that a hand-written stream parser covers it.
 */
const bibtexParser: StreamParser<BibState> = {
  startState: () => ({ expectKey: false }),
  copyState: (state) => ({ ...state }),

  token(stream, state) {
    if (stream.eatSpace()) return null;

    if (stream.eat("%")) {
      stream.skipToEnd();
      return "comment";
    }

    if (stream.eat("@")) {
      stream.match(/^[A-Za-z]+/);
      state.expectKey = true;
      return "keyword";
    }

    if (stream.eat("{")) return "bracket";
    if (stream.eat("}")) {
      state.expectKey = false;
      return "bracket";
    }
    if (stream.eat("(")) return "bracket";
    if (stream.eat(")")) {
      state.expectKey = false;
      return "bracket";
    }
    if (stream.eat("=") || stream.eat("#")) return "operator";
    if (stream.eat(",")) {
      state.expectKey = false;
      return "operator";
    }

    if (stream.eat('"')) {
      while (!stream.eol()) {
        const ch = stream.next();
        if (ch === "\\") stream.next();
        else if (ch === '"') break;
      }
      return "string";
    }

    if (stream.match(/^\d+(?:\.\d+)?/)) return "number";

    if (stream.match(/^[A-Za-z_][\w.:/-]*/)) {
      if (state.expectKey) {
        state.expectKey = false;
        return "labelName";
      }
      // A bare word directly followed by `=` is a field name.
      if (/^\s*=/.test(stream.string.slice(stream.pos))) return "propertyName";
      return "variableName";
    }

    stream.next();
    return null;
  },
};

export const bibtexLanguage = StreamLanguage.define(bibtexParser);
