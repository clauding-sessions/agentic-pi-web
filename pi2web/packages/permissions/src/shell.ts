// A shell command's simple commands, read two ways for the permission rules
// (rules.ts). An ask or deny rule should catch a command however it is
// written, so `looseSegments` splits generously: quotes are dropped, so a
// command quoted for `sh -c` or `eval` is seen as words too. An allow rule
// should let through only what it names, so `strictSegments` tokenizes like a
// shell and gives up (undefined) on anything it cannot see through: command
// or process substitution, a redirection into a file, a leading variable
// assignment. Neither is a sandbox: a command can still hide behind a
// variable or a script it writes first (that is the sandbox's job, T8.1).

const LOOSE_BREAKS = /\$\(|<\(|>\(|[;&|\n(){}`]/;
const QUOTES = /["'\\]/g;

/** Every simple command's words, quotes ignored. */
export function looseSegments(command: string): string[][] {
  return command
    .replace(/\\\r?\n/g, " ")
    .split(LOOSE_BREAKS)
    .map((part) => part.replace(QUOTES, "").split(/\s+/).filter(Boolean))
    .filter((words) => words.length > 0);
}

const OPERATORS = new Set([";", "&", "|", "\n"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** Redirections that write nowhere: the null device, or into another descriptor (`2>&1`). */
const HARMLESS_TARGET = /^(\/dev\/null|&\d+|&-)$/;

/**
 * Every simple command's words as the shell would pass them, or undefined
 * when a part of the command is only known when it runs.
 */
export function strictSegments(command: string): string[][] | undefined {
  const segments: string[][] = [];
  let words: string[] = [];
  let word: string | undefined;
  let redirect = false;
  const endWord = (): boolean => {
    if (word === undefined) return true;
    if (redirect) {
      redirect = false;
      if (!HARMLESS_TARGET.test(word)) return false;
    } else words.push(word);
    word = undefined;
    return true;
  };
  const endSegment = () => {
    if (words.length > 0) segments.push(words);
    words = [];
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i] ?? "";
    const next = command[i + 1] ?? "";
    if (c === "`" || (c === "$" && next === "(") || ((c === "<" || c === ">") && next === "(")) return undefined;
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return undefined;
      word = (word ?? "") + command.slice(i + 1, end);
      i = end;
    } else if (c === '"') {
      let text = "";
      for (i++; i < command.length && command[i] !== '"'; i++) {
        const q = command[i] ?? "";
        if (q === "`" || (q === "$" && command[i + 1] === "(")) return undefined;
        if (q === "\\" && i + 1 < command.length) text += command[++i];
        else text += q;
      }
      if (i >= command.length) return undefined;
      word = (word ?? "") + text;
    } else if (c === "\\") {
      if (next === "\n") i++;
      else if (i + 1 < command.length) word = (word ?? "") + command[++i];
    } else if (/\s/.test(c) && c !== "\n") {
      if (!endWord()) return undefined;
    } else if (OPERATORS.has(c)) {
      if (!endWord() || redirect) return undefined;
      endSegment();
    } else if (c === ">" || c === "<") {
      // `2>` and `&>` name the descriptor in the word before: it is not a word of the command.
      if (word !== undefined && /^\d+$|^&$/.test(word)) word = undefined;
      if (!endWord() || redirect) return undefined;
      if (c === "<") {
        // A here-document's lines are not seen; input from a file writes nothing, and its name is no word of the command.
        if (next === "<") return undefined;
        const rest = command.slice(i + 1).match(/^\s*[^\s;&|]+/);
        i += rest ? rest[0].length : 0;
        continue;
      }
      if (next === ">") i++;
      if (command[i + 1] === "&") {
        word = "&";
        i++;
      }
      redirect = true;
    } else {
      word = (word ?? "") + c;
    }
  }
  if (!endWord() || redirect) return undefined;
  endSegment();
  if (segments.some((segment) => ASSIGNMENT.test(segment[0] ?? ""))) return undefined;
  return segments;
}

/** A word of a command pattern: `*` stands for any characters, `?` for one. */
export function wordMatcher(pattern: string): RegExp {
  const body = [...pattern].map((c) => (c === "*" ? "[\\s\\S]*" : c === "?" ? "[\\s\\S]" : c.replace(/[.+^${}()|[\]\\]/g, "\\$&"))).join("");
  return new RegExp(`^${body}$`);
}

const baseName = (word: string): string => word.slice(word.lastIndexOf("/") + 1);
const wordMatches = (matcher: RegExp, word: string): boolean => matcher.test(word) || (word.includes("/") && matcher.test(baseName(word)));

/** Loose: the pattern's words appear in this order among the segment's (others may sit between). */
export function looseMatch(pattern: readonly RegExp[], segment: readonly string[]): boolean {
  let at = 0;
  for (const word of segment) {
    const matcher = pattern[at];
    if (matcher && wordMatches(matcher, word)) at++;
  }
  return at === pattern.length && pattern.length > 0;
}

/** Strict: the segment starts with the pattern's words; more words may follow. */
export function strictMatch(pattern: readonly RegExp[], segment: readonly string[]): boolean {
  return pattern.length > 0 && pattern.length <= segment.length && pattern.every((matcher, i) => matcher.test(segment[i] ?? ""));
}
