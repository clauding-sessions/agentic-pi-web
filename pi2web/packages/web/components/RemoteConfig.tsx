// Settings › Remote (T12.4): orchestrator mode and its listener, invitations
// (with the verification code to compare before a PC is paired), and the
// paired PCs with their versions, allowed folders and rights. Folders and
// rights are set on the PC itself (PLAN E48); here they are shown, and a PC
// can be revoked. Per PC: its LLM credentials (its own logins or this
// orchestrator's models), what the orchestrator's models cost for it and its
// monthly budget (T12.6, RemoteBudget); pi and the runner, their updates and pi's packages (RemoteMaintenance,
// T12.7); WireGuard has a section of its own (RemoteWireGuard). The view is read again every few seconds while open.
import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/browser/clipboard";
import { errorMessage } from "@/lib/errors";
import { formatRelativeTime } from "@/lib/i18n/format";
import {
  daysLeft,
  installCommand,
  pairCommand,
  liveInvitations,
  parsePort,
  sortedDevices,
  usageSummary,
  verificationGroups,
  type ModelMode,
  type RemoteDevice,
  type RemoteView,
} from "@/lib/settings/remote";
import {
  confirmInvitation,
  createInvitation,
  readRemote,
  rejectInvitation,
  revokeDevice,
  revokeInvitation,
  saveRemoteSettings,
  SCRIPT_URL,
  setDeviceBudget,
  setDeviceModels,
  type CreatedInvitation,
} from "@/lib/api/remote";
import { RemoteBudget } from "./RemoteBudget";
import { RemoteMaintenance } from "./RemoteMaintenance";
import { RemoteWireGuard } from "./RemoteWireGuard";
import { ConfigButton, ConfigSwitch } from "./settings-ui/ConfigControls";

const POLL_MS = 3_000;

interface Draft {
  enabled: boolean;
  host: string;
  port: string;
  pairingPort: string;
}

const draftOf = (view: RemoteView): Draft => ({
  enabled: view.settings.enabled,
  host: view.settings.host,
  port: String(view.settings.port),
  pairingPort: String(view.settings.pairingPort),
});

export function RemoteConfig() {
  const { t, locale } = useI18n();
  const [view, setView] = useState<RemoteView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedInvitation | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    const next = await readRemote(signal);
    setView(next);
    setDraft((current) => current ?? draftOf(next));
    return next;
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      load(controller.signal).catch((cause: unknown) => !controller.signal.aborted && setError(errorMessage(cause)));
    };
    tick();
    const timer = setInterval(tick, POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [load]);

  /** One action at a time; its error is shown, and the view is read again afterwards. */
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      await load().catch(() => undefined);
      setBusy(false);
    }
  };

  const port = draft ? parsePort(draft.port) : null;
  const pairingPort = draft ? parsePort(draft.pairingPort) : null;
  const dirty = draft !== null && view !== null && JSON.stringify(draft) !== JSON.stringify(draftOf(view));
  const save = () =>
    draft && port !== null && pairingPort !== null &&
    void act(async () => {
      const next = await saveRemoteSettings({ enabled: draft.enabled, host: draft.host.trim(), port, pairingPort });
      setDraft(draftOf(next));
    });

  const invite = () => void act(async () => {
    setCopied(false);
    setCreated(await createInvitation());
  });
  const copy = async (text: string) => {
    await copyText(text);
    setCopied(true);
  };
  const live = view ? liveInvitations(view.invitations) : [];
  // The invitation text is shown once, while that invitation is open.
  const createdOpen = created && live.some((invitation) => invitation.id === created.id && invitation.state === "open") ? created : null;
  const command = createdOpen ? pairCommand(createdOpen.invitation) : "";
  const install = createdOpen ? installCommand(createdOpen.invitation) : "";

  return (
    <div className="settings-general remote-config">
      {error && <p role="alert" className="settings-general-error">{error}</p>}

      <section className="settings-general-section">
        <div className="remote-row">
          <h3 className="settings-general-heading">{t("remote.mode")}</h3>
          <ConfigSwitch checked={draft?.enabled ?? false} disabled={!draft || busy} label={t("remote.mode")} onChange={(enabled) => setDraft((d) => (d ? { ...d, enabled } : d))} />
        </div>
        <div className="sandbox-row remote-listener">
          <input className="sandbox-path" list="remote-addresses" value={draft?.host ?? ""} aria-label={t("remote.address")} placeholder={t("remote.address")} onChange={(e) => setDraft((d) => (d ? { ...d, host: e.target.value } : d))} />
          <datalist id="remote-addresses">{view?.addresses.map((address) => <option key={address} value={address} />)}</datalist>
          <input inputMode="numeric" value={draft?.port ?? ""} aria-label={t("remote.port")} title={t("remote.port")} aria-invalid={draft !== null && port === null} onChange={(e) => setDraft((d) => (d ? { ...d, port: e.target.value } : d))} />
          <input inputMode="numeric" value={draft?.pairingPort ?? ""} aria-label={t("remote.pairingPort")} title={t("remote.pairingPort")} aria-invalid={draft !== null && pairingPort === null} onChange={(e) => setDraft((d) => (d ? { ...d, pairingPort: e.target.value } : d))} />
          <ConfigButton size="small" variant="primary" disabled={!dirty || busy || port === null || pairingPort === null} onClick={save}>{t("remote.save")}</ConfigButton>
        </div>
        {view?.problem && <p role="alert" className="settings-general-error">{view.problem}</p>}
        {view?.listening && <p className="settings-general-description">{t("remote.listening", { address: `${view.listening.host}:${view.listening.port}` })}</p>}
      </section>

      {view?.listening && (
        <section className="settings-general-section">
          <h3 className="settings-general-heading">{t("remote.invitations")}</h3>
          {live.map((invitation) =>
            invitation.state === "claimed" && invitation.pending ? (
              <div key={invitation.id} className="remote-card is-pending" role="group" aria-label={invitation.pending.name}>
                <div className="remote-card-title">{t("remote.pairingRequest", { name: invitation.pending.name, address: invitation.pending.address })}</div>
                <div className="remote-code" aria-label={t("remote.verificationCode")}>{verificationGroups(invitation.pending.verification)}</div>
                <div className="permissions-actions">
                  <ConfigButton size="small" variant="danger" disabled={busy} onClick={() => void act(() => rejectInvitation(invitation.id))}>{t("remote.reject")}</ConfigButton>
                  <ConfigButton size="small" variant="primary" disabled={busy} onClick={() => void act(() => confirmInvitation(invitation.id))}>{t("remote.confirm")}</ConfigButton>
                </div>
              </div>
            ) : (
              <div key={invitation.id} className="remote-row">
                <span className="remote-muted">{t("remote.invitationOpen", { time: formatRelativeTime(invitation.expiresAt, locale) })}</span>
                <ConfigButton size="small" variant="ghost" disabled={busy} onClick={() => void act(() => revokeInvitation(invitation.id))}>{t("remote.revoke")}</ConfigButton>
              </div>
            ),
          )}
          {createdOpen && (
            <div className="remote-card">
              <code className="remote-command">{command}</code>
              <div className="permissions-actions">
                <ConfigButton size="small" onClick={() => void copy(command).catch((cause: unknown) => setError(errorMessage(cause)))}>{copied ? t("remote.copied") : t("remote.copy")}</ConfigButton>
              </div>
              <span className="remote-muted">{t("remote.newPc")}</span>
              <code className="remote-command">{install}</code>
              <div className="permissions-actions">
                <a className="config-button config-button-secondary config-button-small" href={SCRIPT_URL("install-runner.sh")} download="install-runner.sh">install-runner.sh</a>
                <ConfigButton size="small" onClick={() => void copyText(install).catch((cause: unknown) => setError(errorMessage(cause)))}>{t("remote.copy")}</ConfigButton>
              </div>
            </div>
          )}
          <div className="permissions-actions">
            <ConfigButton size="small" disabled={busy} onClick={invite}>{t("remote.invite")}</ConfigButton>
          </div>
        </section>
      )}

      {view && view.devices.length > 0 && (
        <section className="settings-general-section">
          <h3 className="settings-general-heading">{t("remote.devices")}</h3>
          {sortedDevices(view.devices).map((device) => (
            <DeviceCard
              key={device.id}
              device={device}
              tunnel={view.wireguard.enabled ? (view.wireguard.peers.find((peer) => peer.deviceId === device.id)?.address ?? null) : null}
              busy={busy}
              offer={view.maintenance}
              reload={load}
              onModels={(mode) => void act(() => setDeviceModels(device.id, mode))}
              onBudget={(budget) => void act(() => setDeviceBudget(device.id, budget))}
              onRevoke={() => window.confirm(t("remote.revokeConfirm", { name: device.name })) && void act(() => revokeDevice(device.id))}
            />
          ))}
        </section>
      )}

      {view && (view.listening || view.wireguard.enabled) && (
        <RemoteWireGuard view={view.wireguard} devices={view.devices} busy={busy} act={act} copy={copyText} />
      )}
    </div>
  );
}

function DeviceCard({
  device,
  tunnel,
  busy,
  offer,
  reload,
  onModels,
  onBudget,
  onRevoke,
}: {
  device: RemoteDevice;
  tunnel: string | null;
  busy: boolean;
  offer: RemoteView["maintenance"];
  reload: () => Promise<unknown>;
  onModels: (mode: ModelMode) => void;
  onBudget: (budget: number | null) => void;
  onRevoke: () => void;
}) {
  const { t, locale } = useI18n();
  const revoked = device.state === "revoked";
  const runner = device.runner;
  const days = daysLeft(device.certificateExpires);
  const state = revoked ? t("remote.revoked") : device.online ? t("remote.online") : t("remote.offline");
  const yesNo = (on: boolean) => (on ? t("remote.on") : t("remote.off"));
  const cost = usageSummary(device.usage.month, (count) => t("remote.requests", { count }));
  return (
    <div className={`remote-card${revoked ? " is-revoked" : ""}`} role="group" aria-label={device.name}>
      <div className="remote-card-title">
        <span className={`remote-dot${device.online ? " is-online" : ""}`} aria-hidden="true" />
        <span>{device.name}</span>
        <span className="remote-muted">{state}</span>
        {!revoked && <ConfigButton size="small" variant="ghost" disabled={busy} onClick={onRevoke}>{t("remote.revoke")}</ConfigButton>}
      </div>
      {!revoked && (
        <dl className="remote-facts">
          {runner && (
            <>
              <RemoteMaintenance deviceId={device.id} runner={runner} offer={offer} online={device.online} reload={reload} />
              <dt>{t("remote.folders")}</dt>
              <dd>{runner.folders.length ? runner.folders.map((folder) => <code key={folder}>{folder}</code>) : "—"}</dd>
              {runner.rights && (
                <>
                  <dt>{t("remote.rights")}</dt>
                  <dd>{`${t("sandbox.title")} ${yesNo(runner.rights.sandbox)} · ${t("remote.approvals")} ${yesNo(runner.rights.approvals)} · ${t("remote.maintenance")} ${yesNo(runner.rights.maintenance)}`}</dd>
                </>
              )}
              <dt>{t("remote.sessions")}</dt>
              <dd>{runner.sessions}</dd>
            </>
          )}
          <dt>{t("remote.models")}</dt>
          <dd>
            <select className="remote-select" aria-label={t("remote.models")} value={device.models} disabled={busy} onChange={(e) => onModels(e.target.value as ModelMode)}>
              <option value="own">{t("remote.modelsOwn")}</option>
              <option value="orchestrator">{t("remote.modelsOrchestrator")}</option>
            </select>
          </dd>
          {cost && (
            <>
              <dt>{t("remote.cost")}</dt>
              <dd>{cost}</dd>
            </>
          )}
          {(device.models === "orchestrator" || device.budget !== null) && <RemoteBudget device={device} busy={busy} onBudget={onBudget} />}
          {tunnel && (
            <>
              <dt>{t("remote.tunnel")}</dt>
              <dd><code>{tunnel}</code></dd>
            </>
          )}
          {!device.online && device.lastSeenAt && (
            <>
              <dt>{t("remote.lastSeen")}</dt>
              <dd>{formatRelativeTime(device.lastSeenAt, locale)}</dd>
            </>
          )}
          {days !== null && (
            <>
              <dt>{t("remote.certificate")}</dt>
              <dd>{t("remote.certificateDays", { count: days })}</dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}
