// Settings › Remote, one PC's pi and runner (T12.7): their versions against
// what this orchestrator offers, the updates, and pi's packages. With remote
// maintenance on at the PC, the orchestrator runs them there; otherwise the
// scripts are downloaded and run on the PC by hand.
import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { errorMessage } from "@/lib/errors";
import { maintenanceState, type RemoteRunner, type RemoteView } from "@/lib/settings/remote";
import { SCRIPT_URL, runPiCommand, updateDevice, type MaintenanceOutput, type PiCommand } from "@/lib/api/remote";
import { ConfigButton } from "./settings-ui/ConfigControls";

function Download({ name }: { name: "update-runner.sh" | "update-pi.sh" }) {
  return (
    <a className="config-button config-button-secondary config-button-small" href={SCRIPT_URL(name)} download={name}>
      {name}
    </a>
  );
}

export function RemoteMaintenance({ deviceId, runner, offer, online, reload }: { deviceId: string; runner: RemoteRunner; offer: RemoteView["maintenance"]; online: boolean; reload: () => Promise<unknown> }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [output, setOutput] = useState<MaintenanceOutput | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState("");
  const state = maintenanceState(runner, offer);
  const ready = online && state.remote && !busy;

  const run = async (work: () => Promise<MaintenanceOutput>) => {
    setBusy(true);
    setError(null);
    setOutput(null);
    try {
      setOutput(await work());
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      await reload().catch(() => undefined);
      setBusy(false);
    }
  };
  const pi = (command: PiCommand) => void run(() => runPiCommand(deviceId, command, command === "list" || (command === "update" && !source.trim()) ? undefined : source.trim()));

  return (
    <>
      <dt>pi2web-runner</dt>
      <dd>
        <span>{state.runnerBehind ? `${runner.software} → ${offer.runner}` : runner.software}</span>
        <span className="remote-muted">{runner.platform}</span>
        {state.runnerBehind && (state.runnerSelf ? <ConfigButton size="small" disabled={!ready} onClick={() => void run(() => updateDevice(deviceId, "runner"))}>{t("remote.update")}</ConfigButton> : <Download name="update-runner.sh" />)}
        {runner.install?.failedUpdate && <span role="alert" className="settings-general-error">{t("remote.updateFailed", { version: runner.install.failedUpdate })}</span>}
      </dd>
      <dt>pi</dt>
      <dd>
        <span>{state.piBehind ? `${runner.pi ?? "—"} → ${offer.pi}` : (runner.pi ?? "—")}</span>
        {state.piBehind && (state.remote ? <ConfigButton size="small" disabled={!ready} onClick={() => void run(() => updateDevice(deviceId, "pi"))}>{t("remote.update")}</ConfigButton> : <Download name="update-pi.sh" />)}
      </dd>
      <dt>{t("remote.packages")}</dt>
      <dd className="remote-packages">
        <input className="sandbox-path" value={source} disabled={!online} aria-label={t("remote.packageSource")} placeholder={t("remote.packageSource")} onChange={(e) => setSource(e.target.value)} />
        <ConfigButton size="small" disabled={!online || busy} onClick={() => pi("list")}>{t("remote.pkgList")}</ConfigButton>
        <ConfigButton size="small" disabled={!ready || !source.trim()} onClick={() => pi("install")}>{t("remote.pkgInstall")}</ConfigButton>
        <ConfigButton size="small" disabled={!ready} onClick={() => pi("update")}>{t("remote.pkgUpdate")}</ConfigButton>
        <ConfigButton size="small" variant="danger" disabled={!ready || !source.trim()} onClick={() => pi("remove")}>{t("remote.pkgRemove")}</ConfigButton>
        {!state.remote && <span className="remote-muted">{t("remote.maintenanceOff")} <code>pi2web-runner maintenance on</code></span>}
        {busy && <span className="remote-muted">{t("remote.working")}</span>}
        {error && <span role="alert" className="settings-general-error">{error}</span>}
        {output && (
          <pre className="remote-output" aria-label={t("remote.output")}>
            {output.restart ? `${output.output}\n${t("remote.restarting", { version: output.version ?? "" })}` : output.output || `exit ${output.exitCode}`}
          </pre>
        )}
      </dd>
    </>
  );
}
