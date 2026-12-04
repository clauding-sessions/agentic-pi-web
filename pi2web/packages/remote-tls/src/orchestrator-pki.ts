// The orchestrator's keys (threat model §5.2), in `<state>/remote/`:
// - the device CA: signs device certificates only (30 days each);
// - the listener key with a self-signed server certificate: runners pin the
//   key, so the certificate's own validity does not matter to them;
// - during a change of the listener key, the next key beside the current one.
// Keys are Ed25519 in `0600` files; nothing here leaves the orchestrator
// except certificates and the listener's pins.
import { X509Certificate, createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { join } from "node:path";
import { CLOCK_SKEW_MS, certificateFingerprint, createCertificate, generateKeyPair, keyPin, type KeyPair } from "./certificates.ts";
import { ensurePrivateDir, readPrivateFile, removePrivateFile, writePrivateFile } from "./private-files.ts";

export const DEVICE_CERTIFICATE_DAYS = 30;
const LONG_LIVED_YEARS = 20;
const DAY_MS = 24 * 60 * 60_000;
export const CA_NAME = "Pi2Web device CA";
const LISTENER_NAME = "Pi2Web remote listener";

interface Credential {
  keys: KeyPair;
  certificate: string;
}

export interface TlsCredentials {
  key: string;
  cert: string;
  /** The device CA: the only issuer a client certificate may come from. */
  ca: string;
}

function longLived(now: Date): { notBefore: Date; notAfter: Date } {
  const notAfter = new Date(now);
  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + LONG_LIVED_YEARS);
  return { notBefore: new Date(now.getTime() - CLOCK_SKEW_MS), notAfter };
}

export class OrchestratorPki {
  readonly dir: string;
  private readonly now: () => Date;
  private ca!: Credential;
  private listener!: Credential;
  private nextListener: Credential | undefined;

  constructor(dir: string, options: { now?: () => Date } = {}) {
    this.dir = dir;
    this.now = options.now ?? (() => new Date());
    ensurePrivateDir(dir);
    this.load();
  }

  private file(name: string): string {
    return join(this.dir, name);
  }

  private read(base: string): Credential | undefined {
    const key = readPrivateFile(this.file(`${base}.key`));
    const certificate = readPrivateFile(this.file(`${base}.crt`));
    if (key === undefined || certificate === undefined) return undefined;
    const privateKey = createPrivateKey(key);
    return { keys: { privateKey, publicKey: createPublicKey(privateKey) }, certificate };
  }

  private write(base: string, credential: Credential): void {
    // The certificate first: a key without its certificate is created anew, a certificate without its key would be orphaned.
    writePrivateFile(this.file(`${base}.crt`), credential.certificate);
    writePrivateFile(this.file(`${base}.key`), credential.keys.privateKey.export({ type: "pkcs8", format: "pem" }) as string);
  }

  private createListener(): Credential {
    const keys = generateKeyPair();
    const certificate = createCertificate({ kind: "server", subject: LISTENER_NAME, ...keys, ...longLived(this.now()) });
    return { keys, certificate };
  }

  private load(): void {
    let ca = this.read("ca");
    if (!ca) {
      const keys = generateKeyPair();
      ca = { keys, certificate: createCertificate({ kind: "ca", subject: CA_NAME, ...keys, ...longLived(this.now()) }) };
      this.write("ca", ca);
    }
    this.ca = ca;
    let listener = this.read("listener");
    if (!listener) {
      listener = this.createListener();
      this.write("listener", listener);
    }
    this.listener = listener;
    this.nextListener = this.read("listener-next");
  }

  get listenerPublicKey(): KeyObject {
    return this.listener.keys.publicKey;
  }

  get caCertificate(): string {
    return this.ca.certificate;
  }

  /** The pins runners should accept: the current key, and the next one while it changes. */
  listenerPins(): string[] {
    const pins = [keyPin(this.listener.keys.publicKey)];
    if (this.nextListener) pins.push(keyPin(this.nextListener.keys.publicKey));
    return pins;
  }

  tlsCredentials(): TlsCredentials {
    return {
      key: this.listener.keys.privateKey.export({ type: "pkcs8", format: "pem" }) as string,
      cert: this.listener.certificate,
      ca: this.ca.certificate,
    };
  }

  /** A device certificate for `deviceId` and its key, valid from a few minutes back for 30 days. */
  issueDeviceCertificate(deviceId: string, publicKey: KeyObject): { certificate: string; fingerprint: string; notAfter: string } {
    const now = this.now();
    const certificate = createCertificate({
      kind: "device",
      subject: deviceId,
      publicKey,
      issuer: { name: CA_NAME, ...this.ca.keys },
      notBefore: new Date(now.getTime() - CLOCK_SKEW_MS),
      notAfter: new Date(now.getTime() + DEVICE_CERTIFICATE_DAYS * DAY_MS),
    });
    const x509 = new X509Certificate(certificate);
    return { certificate, fingerprint: certificateFingerprint(x509), notAfter: new Date(x509.validTo).toISOString() };
  }

  /** Step 1 of a listener key change: a next key, announced to every runner as a second pin. */
  beginListenerRotation(): string[] {
    if (!this.nextListener) {
      this.nextListener = this.createListener();
      this.write("listener-next", this.nextListener);
    }
    return this.listenerPins();
  }

  /** Step 2: the next key becomes the listener's key; runners that did not get its pin must pair again. */
  completeListenerRotation(): string[] {
    if (!this.nextListener) return this.listenerPins();
    this.write("listener", this.nextListener);
    removePrivateFile(this.file("listener-next.key"));
    removePrivateFile(this.file("listener-next.crt"));
    this.listener = this.nextListener;
    this.nextListener = undefined;
    return this.listenerPins();
  }
}
