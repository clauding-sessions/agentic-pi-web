"use client";

// The app's few routes (`/`, `/login`, `/workflows/**`) on the History API.
// It offers the parts of next/navigation and next/link that Pi Web used, so the
// components kept their calls: `useRouter`, `useSearchParams`, `useParams`, `Link`.
import {
  forwardRef,
  useMemo,
  useSyncExternalStore,
  type AnchorHTMLAttributes,
  type MouseEvent,
} from "react";

const CHANGE = "pi2web:navigate";

function subscribe(listener: () => void): () => void {
  window.addEventListener("popstate", listener);
  window.addEventListener(CHANGE, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(CHANGE, listener);
  };
}

const currentPath = () => window.location.pathname;
const currentSearch = () => window.location.search;

/** Changes the address without a page load and tells every subscriber. */
export function navigate(href: string, options: { replace?: boolean } = {}): void {
  const url = new URL(href, window.location.href);
  if (url.origin !== window.location.origin) {
    window.location.assign(url.href);
    return;
  }
  if (options.replace) window.history.replaceState(window.history.state, "", url.href);
  else window.history.pushState(null, "", url.href);
  // A new page starts at the top, as with Next's push; replace keeps the scroll
  // position (Pi Web always passed `{ scroll: false }` to replace).
  if (!options.replace) window.scrollTo(0, 0);
  window.dispatchEvent(new Event(CHANGE));
}

export function usePathname(): string {
  return useSyncExternalStore(subscribe, currentPath, () => "/");
}

export function useSearchParams(): URLSearchParams {
  const search = useSyncExternalStore(subscribe, currentSearch, () => "");
  return useMemo(() => new URLSearchParams(search), [search]);
}

export interface AppRouter {
  push(href: string): void;
  replace(href: string, options?: { scroll?: boolean }): void;
  back(): void;
}

const router: AppRouter = {
  push: (href) => navigate(href),
  replace: (href) => navigate(href, { replace: true }),
  back: () => window.history.back(),
};

export function useRouter(): AppRouter {
  return router;
}

/** The parameters of the route under the current path: `slug` for `/workflows/**`. */
export function routeParams(pathname: string): { slug?: string[] } {
  const match = /^\/workflows(?:\/(.*))?$/.exec(pathname.replace(/\/+$/, ""));
  if (!match) return {};
  const rest = match[1];
  return rest ? { slug: rest.split("/").filter(Boolean).map((part) => decodeURIComponent(part)) } : {};
}

export function useParams<T extends Record<string, unknown> = { slug?: string[] }>(): T {
  const pathname = usePathname();
  return useMemo(() => routeParams(pathname) as T, [pathname]);
}

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { href: string };

function isPlainClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** An anchor that navigates inside the app on a plain click and stays a real link otherwise. */
export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link({ href, onClick, target, ...rest }, ref) {
  return (
    <a
      {...rest}
      ref={ref}
      href={href}
      target={target}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || !isPlainClick(event) || (target && target !== "_self")) return;
        event.preventDefault();
        navigate(href);
      }}
    />
  );
});
