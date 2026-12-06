// The app's few routes (`/`, `/login`, `/workflows/**`) on the History API: changing the address without a page
// load, and the parameters a path carries. The hooks that follow it are in hooks/useRouter.ts, the in-app link
// in components/Link.tsx.

const CHANGE = "pi2web:navigate";

/** Calls `listener` whenever the address changes (back and forward, or `navigate`); returns the unsubscribe. */
export function subscribeToNavigation(listener: () => void): () => void {
  window.addEventListener("popstate", listener);
  window.addEventListener(CHANGE, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(CHANGE, listener);
  };
}

export const currentPath = () => window.location.pathname;
export const currentSearch = () => window.location.search;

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

export interface AppRouter {
  push(href: string): void;
  replace(href: string, options?: { scroll?: boolean }): void;
  back(): void;
}

export const appRouter: AppRouter = {
  push: (href) => navigate(href),
  replace: (href) => navigate(href, { replace: true }),
  back: () => window.history.back(),
};

/** The parameters of the route under the current path: `slug` for `/workflows/**`. */
export function routeParams(pathname: string): { slug?: string[] } {
  const match = /^\/workflows(?:\/(.*))?$/.exec(pathname.replace(/\/+$/, ""));
  if (!match) return {};
  const rest = match[1];
  return rest ? { slug: rest.split("/").filter(Boolean).map((part) => decodeURIComponent(part)) } : {};
}
