import { useEffect, useState } from "react";
import { readPiVersion } from "@/lib/api/status";

/** The system pi's version, once the server has answered. */
export function usePiVersion(): string | undefined {
  const [version, setVersion] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void readPiVersion().then((value) => {
      if (live) setVersion(value);
    });
    return () => {
      live = false;
    };
  }, []);
  return version;
}
