// Size and time limits of the protocol. Both ends enforce the frame limits
// before they parse; a peer that breaks one is closed, not resynced.

const KiB = 1024;
const MiB = 1024 * KiB;

export const LIMITS = {
  /** Frames before `welcome`: hellos, welcome, refuse. */
  handshakeFrameBytes: 16 * KiB,
  controlFrameBytes: 1 * MiB,
  /**
   * One pi RPC record with its envelope. A prompt carries at most 10 images
   * of 10 MB (PLAN §8 E6, body limit 32 MiB). The runner does not forward a
   * longer record from pi; it sends `dropped` in its place, as the local
   * client drops a line over its limit.
   */
  sessionFrameBytes: 64 * MiB,
  /** Raw bytes in one transfer chunk; its frame holds them as base64. */
  transferChunkBytes: 1 * MiB,
  transferFrameBytes: 2 * MiB,
  /** Short texts: refusals, errors, bye. */
  messageChars: 500,
  idChars: 128,
  pathChars: 4096,
  folders: 100,
  sessions: 1000,
  toolNames: 100,
  /** Raw bytes of one read chunk on the control channel (1.2): base64 of it fits a control frame. */
  readChunkBytes: 512 * KiB,
  /** Entries of a folder listing or a Git status (1.2). */
  listEntries: 5000,
  /** Sessions in the PC's list (1.2). */
  sessionList: 500,
  /** One model call (1.3): its request carries the whole transcript, as a session frame may. */
  modelFrameBytes: 64 * MiB,
  /** Messages in one model request's transcript. */
  transcriptMessages: 100_000,
  /** Models and providers the orchestrator offers a PC (1.3). */
  offeredModels: 1000,
  offeredProviders: 100,
  /** Model calls of one device at a time. */
  modelCalls: 8,
  /** A package source in `maintenance.pi` (1.4). */
  packageSourceChars: 1000,
  /** What a maintenance command or script printed, its tail (1.4). */
  maintenanceOutputChars: 64 * KiB,
  /** An update script with the runner archive inside (1.4). */
  scriptBytes: 32 * MiB,
  /** Bytes a sender keeps for replay after a reconnect (per stream, in memory). */
  replayBytes: 64 * MiB,
} as const;

export const TIMING = {
  /** Until the peer's hello (or the welcome) must have arrived. */
  handshakeTimeoutMs: 10_000,
  /** Either side pings when it has sent nothing for this long. */
  pingIntervalMs: 15_000,
  /** Nothing received for this long: the connection is closed. */
  peerTimeoutMs: 45_000,
  /** A receiver acknowledges after this many frames or this delay, whichever comes first. */
  ackEveryFrames: 64,
  ackDelayMs: 500,
} as const;
