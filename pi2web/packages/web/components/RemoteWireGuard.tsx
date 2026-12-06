// Settings › Remote › WireGuard (T12.6): the tunnel for PCs outside the LAN.
// The orchestrator's key is made here on first use; its file is a download
// for `wg-quick up`, and again, with every PC in it, for `wg syncconf` while
// the tunnel runs (T12.8/7). A PC's public key (made on the PC) becomes a peer; its
// setup command carries public values only.
import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { parsePort, wireGuardSetupCommand, type RemoteDevice, type WireGuardView } from "@/lib/settings/remote";
import { WIREGUARD_CONFIG_URL, addWireGuardPeer, removeWireGuardPeer, saveWireGuard, wireGuardSetupLine } from "@/lib/api/remote";
import { ConfigButton, ConfigSwitch } from "./settings-ui/ConfigControls";

interface Draft {
  enabled: boolean;
  network: string;
  listenPort: string;
  endpoint: string;
}

const draftOf = (view: WireGuardView): Draft => ({ enabled: view.enabled, network: view.network, listenPort: String(view.listenPort), endpoint: view.endpoint });

export function RemoteWireGuard({
  view,
  devices,
  busy,
  act,
  copy,
}: {
  view: WireGuardView;
  devices: readonly RemoteDevice[];
  busy: boolean;
  act: (action: () => Promise<unknown>) => Promise<void>;
  copy: (text: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<Draft>(() => draftOf(view));
  const [name, setName] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [setup, setSetup] = useState<{ peerId: string; command: string } | null>(null);
  const saved = JSON.stringify(draftOf(view));
  // Saved elsewhere (another tab): the form follows.
  useEffect(() => setDraft(JSON.parse(saved) as Draft), [saved]);

  const listenPort = parsePort(draft.listenPort);
  const dirty = JSON.stringify(draft) !== saved;
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const save = () => listenPort && void act(() => saveWireGuard({ enabled: draft.enabled, network: draft.network.trim(), listenPort, endpoint: draft.endpoint.trim() }));
  const add = () =>
    void act(async () => {
      const added = await addWireGuardPeer(name.trim(), publicKey.trim());
      setName("");
      setPublicKey("");
      setSetup({ peerId: added.peer.id, command: wireGuardSetupCommand(added.line) });
    });
  const copySetup = (peerId: string) =>
    void act(async () => {
      const command = setup?.peerId === peerId ? setup.command : wireGuardSetupCommand((await wireGuardSetupLine(peerId)).line);
      setSetup({ peerId, command });
      await copy(command);
    });
  const startCommand = "sudo wg-quick up ./p2w0.conf";
  const applyCommand = "sudo bash -c 'wg syncconf p2w0 <(wg-quick strip ./p2w0.conf)'";

  return (
    <section className="settings-general-section">
      <div className="remote-row">
        <h3 className="settings-general-heading">{t("remote.wireguard")}</h3>
        <ConfigSwitch checked={draft.enabled} disabled={busy} label={t("remote.wireguard")} onChange={(enabled) => set({ enabled })} />
      </div>
      <div className="sandbox-row remote-wireguard">
        <input className="sandbox-path" value={draft.endpoint} aria-label={t("remote.wgEndpoint")} placeholder={t("remote.wgEndpoint")} onChange={(e) => set({ endpoint: e.target.value })} />
        <input value={draft.network} aria-label={t("remote.wgNetwork")} title={t("remote.wgNetwork")} onChange={(e) => set({ network: e.target.value })} />
        <input inputMode="numeric" value={draft.listenPort} aria-label={t("remote.wgListenPort")} title={t("remote.wgListenPort")} aria-invalid={!listenPort} onChange={(e) => set({ listenPort: e.target.value })} />
        <ConfigButton size="small" variant="primary" disabled={!dirty || busy || !listenPort} onClick={save}>{t("remote.save")}</ConfigButton>
      </div>

      {view.enabled && view.address && (
        <>
          {view.listening && <p className="settings-general-description">{t("remote.wgListening", { address: view.address })}</p>}
          {/* The file names every PC: after one is added or removed, the running tunnel takes it in again. */}
          <div className="remote-card">
            <span>{t(view.listening ? "remote.wgApply" : "remote.wgStart")}</span>
            <code className="remote-command">{view.listening ? applyCommand : startCommand}</code>
            <div className="permissions-actions">
              <a className="config-button config-button-secondary config-button-small" href={WIREGUARD_CONFIG_URL} download="p2w0.conf">{t("remote.wgDownload")}</a>
            </div>
          </div>
          {view.publicKey && (
            <dl className="remote-facts">
              <dt>{t("remote.wgPublicKey")}</dt>
              <dd><code>{view.publicKey}</code></dd>
            </dl>
          )}

          {view.peers.map((peer) => {
            const device = devices.find((d) => d.id === peer.deviceId);
            return (
              <div key={peer.id} className="remote-card" role="group" aria-label={peer.name}>
                <div className="remote-card-title">
                  <span>{peer.name}</span>
                  <span className="remote-muted">{device && device.name !== peer.name ? `${peer.address} · ${device.name}` : peer.address}</span>
                  <ConfigButton size="small" variant="ghost" disabled={busy} onClick={() => window.confirm(t("remote.wgRemoveConfirm", { name: peer.name })) && void act(() => removeWireGuardPeer(peer.id))}>{t("remote.wgRemove")}</ConfigButton>
                </div>
                {setup?.peerId === peer.id ? <code className="remote-command">{setup.command}</code> : null}
                <div className="permissions-actions">
                  <ConfigButton size="small" disabled={busy} onClick={() => copySetup(peer.id)}>{t("remote.wgCopySetup")}</ConfigButton>
                </div>
              </div>
            );
          })}

          <div className="sandbox-row remote-peer-add">
            <input value={name} aria-label={t("remote.wgPeerName")} placeholder={t("remote.wgPeerName")} onChange={(e) => setName(e.target.value)} />
            <input className="sandbox-path" value={publicKey} aria-label={t("remote.wgPeerKey")} placeholder={t("remote.wgPeerKey")} onChange={(e) => setPublicKey(e.target.value)} />
            <ConfigButton size="small" disabled={busy || !name.trim() || !publicKey.trim()} onClick={add}>{t("remote.wgAdd")}</ConfigButton>
          </div>
        </>
      )}
    </section>
  );
}
