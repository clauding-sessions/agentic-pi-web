// A Markdown file rendered: its frontmatter as a card, diagrams and code blocks, links to other files that open in
// the app and images read through the file API, both resolved from the file's folder.

import { type MouseEvent, useMemo, useRef } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { getFileDirectory } from "@/lib/file-paths";
import { type FileLinkTarget, resolveLocalFileHref, resolveLocalFileLink, shouldOpenLocalFileInApp } from "@/lib/file-links";
import { parseFrontmatter } from "@/lib/frontmatter";
import { isExternalMarkdownHref, jumpToMarkdownFragment, markdownAppUrlTransform, markdownUrlTransform } from "@/lib/markdown/links";
import { markdownPreviewRehypePlugins } from "@/lib/markdown/rehype";
import { markdownPreviewRemarkPlugins } from "@/lib/markdown/remark";
import { normalizeDisplayMath } from "@/lib/markdown/display-math";
import { isPlantUmlLang } from "@/lib/plantuml";
import { fileUrl } from "@/lib/api/files";
import { CodeBlock } from "@/components/CodeBlock";
import { MermaidBlock } from "@/components/MermaidBlock";
import { PlantUmlBlock } from "@/components/PlantUmlBlock";
import { FrontmatterCard } from "@/components/FrontmatterCard";

export function MarkdownPreview({
  filePath,
  cwd,
  sourceSessionId,
  content,
  onOpenFile,
}: {
  filePath: string;
  cwd: string | undefined;
  sourceSessionId: string | null | undefined;
  content: string;
  onOpenFile: ((filePath: string, target?: FileLinkTarget) => void) | undefined;
}) {
  const onOpenFileRef = useRef(onOpenFile);
  onOpenFileRef.current = onOpenFile;
  const markdownPreview = useMemo(() => normalizeDisplayMath(content), [content]);
  const frontmatter = useMemo(() => parseFrontmatter(content), [content]);

  // One renderer set per file: a new object each render would remount every
  // block of the preview (a rendered diagram back to its source) whenever
  // the shell re-renders, since onOpenFile is a new function each time.
  const hasOpenFile = !!onOpenFile;
  const markdownComponents = useMemo<Components>(() => {
    const markdownDirectory = getFileDirectory(filePath);
    return {
      code({ className, children, ...props }) {
        const lang = className?.replace("language-", "").toLowerCase() ?? "";
        const raw = String(children);
        const isBlock = className?.includes("language-") || raw.includes("\n");
        if (isBlock) {
          if (lang === "mermaid") {
            return <MermaidBlock code={raw.replace(/\n$/, "")} defaultPreview />;
          }
          if (isPlantUmlLang(lang)) {
            return <PlantUmlBlock code={raw.replace(/\n$/, "")} lang={lang} />;
          }
          return <CodeBlock code={raw.replace(/\n$/, "")} lang={lang} />;
        }
        return (
          <code className={className} {...props}>
            {children}
          </code>
        );
      },
      pre({ children }) {
        // Render the code block directly — CodeBlock provides its own wrapping.
        // For non-mermaid blocks, pass through to default pre rendering.
        return <>{children}</>;
      },
      a({ href, children, ...props }) {
        delete props.node;
        const linkedFile = hasOpenFile
          ? resolveLocalFileLink(href, markdownDirectory, cwd ?? markdownDirectory)
          : null;
        if (!linkedFile || !hasOpenFile) {
          // Like chat links: a web or app link must not replace Pi Web.
          return isExternalMarkdownHref(href)
            ? <a href={href} {...props} target="_blank" rel="noopener noreferrer">{children}</a>
            : <a href={href} {...props} onClick={jumpToMarkdownFragment}>{children}</a>;
        }

        const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
          if (!shouldOpenLocalFileInApp(event)) return;
          event.preventDefault();
          onOpenFileRef.current?.(linkedFile.path, linkedFile.target);
        };

        return <a href={href} {...props} onClick={handleClick}>{children}</a>;
      },
      img({ src, alt, ...props }) {
        delete props.node;
        const imagePath = typeof src === "string"
          ? resolveLocalFileHref(src, markdownDirectory, cwd ?? markdownDirectory)
          : null;
        const imageSrc = imagePath
          ? fileUrl(imagePath, "read", sourceSessionId)
          : src;
        // Dynamic local paths are served directly by the file API.
        // eslint-disable-next-line @next/next/no-img-element
        return <img src={imageSrc} alt={alt ?? ""} loading="lazy" {...props} />;
      },
    };
  }, [cwd, filePath, hasOpenFile, sourceSessionId]);

  return (
    <div
      className="markdown-body markdown-file-preview"
      style={{ padding: "24px 32px" }}
    >
      {frontmatter?.data && <FrontmatterCard data={frontmatter.data} />}
      <ReactMarkdown
        remarkPlugins={markdownPreviewRemarkPlugins}
        rehypePlugins={markdownPreviewRehypePlugins}
        urlTransform={onOpenFile ? markdownUrlTransform : markdownAppUrlTransform}
        components={markdownComponents}
      >
        {markdownPreview}
      </ReactMarkdown>
    </div>
  );
}
