import { useEffect, useState } from "react";
import { startOfLocalDay } from "@/lib/session-tree/build";

/**
 * The start of the viewer's local day (lib/session-tree/build.ts
 * startOfLocalDay()), moved on just after local midnight, and again when the
 * page is shown: a sleeping laptop's timer may fire late or not at all.
 */
export function useLocalDayStart(): number {
  const [day, setDay] = useState(() => startOfLocalDay(Date.now()));
  useEffect(() => {
    let timer: number | undefined;
    const update = () => {
      const now = Date.now();
      const start = startOfLocalDay(now);
      setDay(start);
      const tomorrow = new Date(start);
      tomorrow.setDate(tomorrow.getDate() + 1);
      window.clearTimeout(timer);
      timer = window.setTimeout(update, tomorrow.getTime() - now + 1000);
    };
    update();
    const onVisible = () => { if (document.visibilityState === "visible") update(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return day;
}
