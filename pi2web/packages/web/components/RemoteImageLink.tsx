// An image on another server, which the page does not load (CSP img-src,
// S4): a link that opens it in a new tab. Markdown images and a message's
// image blocks with a URL show it alike.
import type { RemoteImage } from "@/lib/markdown/links";

/** Named by its text or host; inside a link (a badge) only the name, since links do not nest. */
export function RemoteImageLink({ image, label, insideLink = false }: { image: RemoteImage; label?: string | undefined; insideLink?: boolean }) {
  const content = (
    <>
      <svg className="remote-image-link-icon" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" />
        <circle cx="5.5" cy="6.5" r="1.25" fill="currentColor" />
        <path d="M2 12l4-4 3 3 2-2 3 3" fill="none" stroke="currentColor" />
      </svg>
      {label ?? image.host}
    </>
  );
  if (insideLink) return <span className="remote-image-link">{content}</span>;
  return (
    <a className="remote-image-link" href={image.href} title={image.href} target="_blank" rel="noopener noreferrer">
      {content}
    </a>
  );
}
