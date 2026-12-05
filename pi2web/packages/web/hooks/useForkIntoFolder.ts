// The missing-folder banner's Fork: a folder picker, and the session copied into the folder picked.
import { useCallback, useState } from "react";

export function useForkIntoFolder(forkIntoCwd: (cwd: string) => Promise<string | null>) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const show = useCallback(() => {
    setError(null);
    setOpen(true);
  }, []);

  const pick = useCallback(async (cwd: string) => {
    setError(null);
    setBusy(true);
    const refusal = await forkIntoCwd(cwd);
    setBusy(false);
    if (refusal) setError(refusal);
    else setOpen(false);
  }, [forkIntoCwd]);

  const cancel = useCallback(() => {
    setOpen(false);
    setError(null);
  }, []);

  return { open, busy, error, show, pick, cancel };
}
