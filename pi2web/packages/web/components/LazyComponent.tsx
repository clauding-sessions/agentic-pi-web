// A component loaded in its own chunk on first render, rendering nothing until
// it arrives: what Pi Web used next/dynamic with `ssr: false` for.
import { Suspense, lazy, type ComponentType, type ReactNode } from "react";

export function lazyComponent<P extends object>(load: () => Promise<ComponentType<P>>, fallback: ReactNode = null): ComponentType<P> {
  const Lazy = lazy(async () => ({ default: await load() }));
  function LazyComponent(props: P) {
    return (
      <Suspense fallback={fallback}>
        <Lazy {...props} />
      </Suspense>
    );
  }
  return LazyComponent;
}
