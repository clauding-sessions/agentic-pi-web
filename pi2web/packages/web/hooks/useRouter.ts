// The router's hooks, as next/navigation offered them, so the components kept their calls: the current path,
// its search parameters and route parameters, re-rendering when the address changes (lib/navigation/router.ts).

import { useMemo, useSyncExternalStore } from "react";
import { appRouter, currentPath, currentSearch, routeParams, subscribeToNavigation, type AppRouter } from "@/lib/navigation/router";

export function usePathname(): string {
  return useSyncExternalStore(subscribeToNavigation, currentPath, () => "/");
}

export function useSearchParams(): URLSearchParams {
  const search = useSyncExternalStore(subscribeToNavigation, currentSearch, () => "");
  return useMemo(() => new URLSearchParams(search), [search]);
}

export function useRouter(): AppRouter {
  return appRouter;
}

export function useParams<T extends Record<string, unknown> = { slug?: string[] }>(): T {
  const pathname = usePathname();
  return useMemo(() => routeParams(pathname) as T, [pathname]);
}
