// The file tree, file viewer, folder picker and Git of a remote PC (T12.4),
// answered by the PC's runner. A path in the remote namespace
// (`/@remote/<device>/…`) names the device and the path there; everything the
// runner sends back is renamed into that namespace. What changes files there
// (new folders, moves, deletes, uploads, worktrees) is remote-files.ts; live
// refresh is not offered for a remote folder.
import { DOCX_PREVIEW_MAX_BYTES, IMAGE_PREVIEW_MAX_BYTES, getFileExt, getImageMime, languageOf, mediaMime } from "@pi2web/files";
import type { Method, MethodParams, MethodResult } from "@pi2web/remote-protocol";
import { ServiceError } from "@pi2web/server";
import { isRemotePath, parseRemotePath, remotePath, remoteProjectRoot } from "@pi2web/shared/remote-ids";
import type { RemoteConnections } from "./connections.ts";
import { askDevice, type RemoteTarget } from "./device-ask.ts";

/** A download from a remote PC is put together here before it goes out. */
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;

export interface RemoteWorkspaceDeps {
  connections: RemoteConnections;
  /** The paired, not revoked device's name. */
  deviceName(deviceId: string): string | undefined;
}

export class RemoteWorkspace {
  readonly #deps: RemoteWorkspaceDeps;

  constructor(deps: RemoteWorkspaceDeps) {
    this.#deps = deps;
  }

  /** The device and the path there, for a remote path; undefined for a local one (the local route answers). */
  target(path: string): RemoteTarget | undefined {
    if (!isRemotePath(path)) return undefined;
    const parsed = parseRemotePath(path);
    if (!parsed) throw new ServiceError("invalid", "Invalid remote path.");
    const name = this.#deps.deviceName(parsed.deviceId);
    if (!name) throw new ServiceError("not_found", "This remote PC is not paired.");
    return { ...parsed, name };
  }

  async list(device: RemoteTarget, hidden: boolean) {
    const listed = await this.#ask(device, "files.list", { path: device.path, hidden });
    return { entries: listed.entries, path: this.#named(device, device.path) };
  }

  async meta(device: RemoteTarget) {
    const end = await this.#ask(device, "files.bytes", { path: device.path, offset: Number.MAX_SAFE_INTEGER });
    return { size: end.size, mtime: end.mtime, language: languageOf(device.path), mime: mediaMime(device.path) ?? "text/plain", previewKind: this.hasPreview(device) ? "docx" : null };
  }

  /** A document the viewer shows as a page (the DOCX preview); a remote PDF is shown as text or downloaded. */
  hasPreview(device: RemoteTarget): boolean {
    return getFileExt(device.path) === "docx";
  }

  /** An image, audio or video file: shown from its bytes, not read as text. */
  isMedia(device: RemoteTarget): boolean {
    return mediaMime(device.path) !== null;
  }

  async text(device: RemoteTarget, offset: number) {
    const chunk = await this.#ask(device, "files.text", { path: device.path, offset });
    return { content: chunk.content, nextOffset: chunk.nextOffset, truncated: chunk.truncated, binary: chunk.binary, language: languageOf(device.path), size: chunk.size, mtime: chunk.mtime };
  }

  /** The whole file, put together from its chunks: an image to show or a document to preview (small), or a download. */
  async bytes(device: RemoteTarget, purpose: "show" | "preview" | "download"): Promise<{ body: Buffer; name: string; mime: string | null }> {
    const limit = purpose === "preview" ? DOCX_PREVIEW_MAX_BYTES : purpose === "show" && getImageMime(device.path) ? IMAGE_PREVIEW_MAX_BYTES : MAX_DOWNLOAD_BYTES;
    const tooLarge = () => new ServiceError("too_large", `The file on ${device.name} is too large to show here.`);
    const chunks: Buffer[] = [];
    let offset = 0;
    for (;;) {
      const chunk = await this.#ask(device, "files.bytes", { path: device.path, offset });
      if (chunk.size > limit) throw tooLarge();
      const bytes = Buffer.from(chunk.data, "base64");
      chunks.push(bytes);
      offset += bytes.length;
      if (offset > limit) throw tooLarge();
      if (chunk.eof || bytes.length === 0) break;
    }
    return { body: Buffer.concat(chunks), name: device.path.split("/").pop() || "download", mime: mediaMime(device.path) };
  }

  async gitStatus(device: RemoteTarget) {
    const status = await this.#ask(device, "git.status", { cwd: device.path });
    const named = (path: string) => this.#named(device, path);
    return { ...status, repositoryRoot: status.repositoryRoot ? named(status.repositoryRoot) : null, files: status.files.map((f) => ({ ...f, filePath: named(f.filePath) })) };
  }

  gitDiff(device: RemoteTarget, path: string) {
    const file = parseRemotePath(path);
    if (!file || file.deviceId !== device.deviceId) throw new ServiceError("invalid", "Invalid remote path.");
    return this.#ask(device, "git.diff", { cwd: device.path, path: file.path });
  }

  /** The runner checks the folder for real when the session starts; here it must look like one of its allowed folders. */
  validateFolder(device: RemoteTarget) {
    if (!this.#folders(device).some((folder) => inside(device.path, folder))) {
      throw new ServiceError("invalid", "The folder is not one of the allowed folders of the remote PC.");
    }
    const named = this.#named(device, device.path);
    const root = remoteProjectRoot(named);
    return { success: true, cwd: named, projectRoot: root, projectKey: root };
  }

  /** The folder picker: the PC's own top lists its allowed folders, nothing above them. */
  async browse(device: RemoteTarget) {
    const folders = this.#folders(device);
    const top = this.#named(device, "/");
    if (device.path === "/") return { path: top, parentPath: null, directories: folders.map((f) => ({ name: f, path: this.#named(device, f) })) };
    const listed = await this.#ask(device, "files.list", { path: device.path, hidden: false });
    const parent = device.path.slice(0, device.path.lastIndexOf("/")) || "/";
    return {
      path: this.#named(device, device.path),
      parentPath: folders.some((f) => inside(parent, f)) ? this.#named(device, parent) : top,
      directories: listed.entries.filter((e) => e.isDir).map((e) => ({ name: e.name, path: this.#named(device, `${device.path}/${e.name}`) })),
    };
  }

  #folders(device: RemoteTarget): string[] {
    return this.#deps.connections.control(device.deviceId).status?.folders ?? [];
  }

  #named(device: RemoteTarget, path: string): string {
    return remotePath(device.deviceId, path);
  }

  #ask<M extends Method>(device: RemoteTarget, method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
    return askDevice(this.#deps.connections, device, method, params);
  }

}

const inside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);
