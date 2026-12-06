// A skill's instructions in Settings › Skills: its SKILL.md under the
// frontmatter, and the documents in its folder its links open, one above the
// other with Back; a link's heading is brought into view once it shows.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SkillInfo as Skill } from "@/lib/api-types";
import { readSkillContent } from "@/lib/api/skills";
import { errorMessage } from "@/lib/errors";
import { resolveSkillLink, skillInstructionsBody } from "@/lib/settings/skills";

export function useSkillDocument(cwd: string, skill: Pick<Skill, "filePath" | "name">) {
  const [instructions, setInstructions] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Documents opened from the instructions' links; the last one shows.
  const rootDocument = skill.filePath.split(/[\\/]/).at(-1) ?? skill.filePath;
  const [documents, setDocuments] = useState<string[]>([]);
  const documentPath = documents.at(-1) ?? rootDocument;
  const containerRef = useRef<HTMLDivElement>(null);
  // The heading to bring into view once its document shows; "" is the top.
  const pendingAnchor = useRef<string | null>(null);
  const [anchorRequest, setAnchorRequest] = useState(0);

  const openLink = useCallback((href: string) => {
    const link = resolveSkillLink(href, documentPath);
    pendingAnchor.current = link.anchor;
    if (link.document === documentPath) setAnchorRequest((request) => request + 1);
    else setDocuments((open) => [...open, link.document]);
  }, [documentPath]);

  const goBack = useCallback(() => {
    pendingAnchor.current = "";
    setDocuments((open) => open.slice(0, -1));
  }, []);

  useLayoutEffect(() => {
    const anchor = pendingAnchor.current;
    const root = containerRef.current;
    if (anchor === null || (instructions === null && !error) || !root) return;
    pendingAnchor.current = null;
    const heading = anchor ? root.querySelector(`[data-heading-anchor="${CSS.escape(anchor)}"]`) : null;
    (heading ?? root).scrollIntoView({ block: "start" });
  }, [instructions, error, anchorRequest]);

  useEffect(() => {
    const controller = new AbortController();
    setInstructions(null);
    setError(null);
    const isRoot = documentPath === rootDocument;
    void readSkillContent(cwd, skill.filePath, isRoot ? undefined : documentPath, controller.signal)
      .then((content) => setInstructions(skillInstructionsBody(content, isRoot ? skill.name : undefined)))
      .catch((cause) => {
        if (!controller.signal.aborted) setError(errorMessage(cause));
      });
    return () => controller.abort();
  }, [cwd, skill.filePath, skill.name, documentPath, rootDocument]);

  return {
    instructions,
    error,
    /** Whether a linked document is open over the skill's own. */
    nested: documents.length > 0,
    documentPath,
    containerRef,
    openLink,
    goBack,
  };
}
