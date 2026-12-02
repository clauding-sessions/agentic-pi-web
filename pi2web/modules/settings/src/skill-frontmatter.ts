// A skill's `disable-model-invocation` frontmatter key, read and switched
// (Pi Web's lib/skill-frontmatter.ts). The switch is a line edit inside the
// frontmatter block, so every other field keeps its formatting. The block is
// found as pi finds it: `---` on the first line, closed by the first line
// starting with `---`; its YAML is read with js-yaml (no custom types).
import { COLLECTION_STYLE_BLOCK, EVENT_MAPPING, EVENT_SCALAR, load, parseEvents } from "js-yaml";

const KEY = "disable-model-invocation";
const KEY_LINE = `(?:${KEY}|"${KEY}"|'${KEY}')[ \\t]*:`;
const NEWLINE = "\\r\\n|\\n|\\r";

interface FrontmatterBlock {
  openingEnd: number;
  closingStart: number;
  newline: string;
}

const unsupported = () => new Error(`Cannot edit ${KEY}: unsupported frontmatter formatting`);

function rootIndent(head: string): string {
  const root = parseEvents(head, {})[1];
  if (!root || (root.type === EVENT_SCALAR && root.valueStart === root.valueEnd)) return "";
  if (root.type !== EVENT_MAPPING || root.style !== COLLECTION_STYLE_BLOCK) throw unsupported();
  const lineStart = Math.max(head.lastIndexOf("\n", root.start - 1), head.lastIndexOf("\r", root.start - 1)) + 1;
  return head.slice(lineStart, root.start);
}

function findBlock(content: string): FrontmatterBlock | undefined {
  const opening = new RegExp(`^\\uFEFF?---[ \\t]*(${NEWLINE})`).exec(content);
  if (!opening?.[1]) return undefined;
  const rest = content.slice(opening[0].length);
  const closing = new RegExp(`(^|${NEWLINE})---`).exec(rest);
  if (!closing) return undefined;
  return { openingEnd: opening[0].length, closingStart: opening[0].length + closing.index + (closing[1] ?? "").length, newline: opening[1] };
}

/** The frontmatter as an object; `{}` without one or when it is not a mapping. */
export function readFrontmatter(content: string): Record<string, unknown> {
  const block = findBlock(content);
  if (!block) return {};
  try {
    const value = load(content.slice(block.openingEnd, block.closingStart));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function isModelInvocationDisabled(content: string): boolean {
  return readFrontmatter(content)[KEY] === true;
}

/**
 * Sets or removes the key. Its presence decides, not its value: an explicit
 * `false` is edited in place; adding a second key would make the YAML
 * invalid and pi would drop the skill.
 */
export function setDisableModelInvocation(content: string, disable: boolean): string {
  const hasKey = Object.hasOwn(readFrontmatter(content), KEY);
  if (!disable && !hasKey) return content;
  const block = findBlock(content);
  if (disable) {
    if (hasKey) {
      if (!block) throw unsupported();
      const head = content.slice(block.openingEnd, block.closingStart);
      const keyLine = new RegExp(`(^|${NEWLINE})(${rootIndent(head)}${KEY_LINE})[^\\r\\n]*`);
      if (!keyLine.test(head)) throw unsupported();
      return content.slice(0, block.openingEnd) + head.replace(keyLine, "$1$2 true") + content.slice(block.closingStart);
    }
    if (!block) {
      const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "";
      if (content.startsWith("---", bom.length)) throw unsupported();
      return `${bom}---\n${KEY}: true\n---\n${content.slice(bom.length)}`;
    }
    return content.slice(0, block.openingEnd) + `${rootIndent(content.slice(block.openingEnd, block.closingStart))}${KEY}: true${block.newline}` + content.slice(block.openingEnd);
  }
  if (!block) throw unsupported();
  const head = content.slice(block.openingEnd, block.closingStart);
  // Keep the newline before the key line, drop its own.
  const keyLine = new RegExp(`(^|${NEWLINE})${rootIndent(head)}${KEY_LINE}[^\\r\\n]*(?:${NEWLINE}|$)`);
  if (!keyLine.test(head)) throw unsupported();
  return content.slice(0, block.openingEnd) + head.replace(keyLine, "$1") + content.slice(block.closingStart);
}
