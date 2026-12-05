"use client";

// The folder picker's way to a paired remote PC (T12.4): one button per
// connected PC, which opens its allowed folders (`/@remote/<device>`), and
// one back to this computer while a remote folder is shown. Nothing shows
// while orchestrator mode has no connected PC.
import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { fetchRemote } from "@/lib/remote-client";
import { isRemotePath, remotePath } from "@pi2web/shared/remote-ids";

export function RemotePlaces({ currentPath, onNavigate }: { currentPath: string; onNavigate: (path?: string) => void }) {
  const { t } = useI18n();
  const [devices, setDevices] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    fetchRemote(controller.signal)
      .then((view) => setDevices(view.devices.filter((d) => d.state === "active" && d.online).map(({ id, name }) => ({ id, name }))))
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  if (devices.length === 0) return null;
  const remote = isRemotePath(currentPath);
  return (
    <div className="directory-picker-places" role="group" aria-label={t("remote.devices")}>
      {remote && (
        <button type="button" className="directory-picker-place" onClick={() => onNavigate()}>
          {t("directoryPicker.thisComputer")}
        </button>
      )}
      {devices.map((device) => {
        const top = remotePath(device.id, "/");
        const here = currentPath === top || currentPath.startsWith(`${top}/`);
        return (
          <button key={device.id} type="button" className={`directory-picker-place${here ? " is-current" : ""}`} aria-current={here || undefined} onClick={() => onNavigate(top)}>
            {device.name}
          </button>
        );
      })}
    </div>
  );
}
