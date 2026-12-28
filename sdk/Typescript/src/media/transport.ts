/** What a member may send: `audio`, the microphone; `video`, the camera. */
export type MediaKind = "audio" | "video";
/** How good a member's video has to be. `off` receives none. */
export type MediaQuality = "low" | "medium" | "high" | "off";

/**
 * End-to-end encryption, in a room with a media server. The key is yours: agree it between the people of the call
 * without your server in between, if it must not be able to read them. It never leaves this device.
 */
export interface MediaE2EE {
  /** The same for everybody in the room: a long random string, or 16 random bytes or more. */
  key: string | ArrayBuffer;
  /**
   * Makes the worker that encrypts, one for each connection:
   * `() => new Worker(new URL("livekit-client/e2ee-worker", import.meta.url), { type: "module" })`.
   */
  worker: () => Worker;
}

/** What a transport is asked to connect to, and whom it tells what happens. */
export interface MediaTransportRequest {
  url: string;
  token: string;
  /** What the server lets us send for now. */
  publish: MediaKind[];
  /** The app's own ICE servers, if it gave any. */
  iceServers?: RTCIceServer[];
  /** Encrypt all we send and take nothing in clear; whoever does it answers with `encrypted: true`. */
  e2ee?: MediaE2EE;
  /** `identity` is the member's name in the media server: another one each time they connect. */
  onTrack(identity: string, track: MediaStreamTrack): void;
  onTrackEnded(identity: string, track: MediaStreamTrack): void;
  onGone(identity: string): void;
  /** What arrives cannot be decrypted: another key. Without `identity`, the encryption itself failed. */
  onUndecipherable(identity?: string): void;
  /** Whether the room is being recorded: told once connected, before we send anything, and on each change. */
  onRecording(active: boolean): void;
  /** The connection was lost for good, or the media server ended it. */
  onClosed(): void;
}

/** A connection to a media server. */
export interface MediaTransport {
  /** What `e2ee` asked is in force. Without it, a room with a key is not entered. */
  encrypted?: boolean;
  /** The tracks to send, all of them: those sent before and not here stop being sent. */
  send(tracks: MediaStreamTrack[]): Promise<void>;
  /** What the server lets us send from now on. */
  allow(publish: MediaKind[]): Promise<void>;
  quality(identity: string, quality: MediaQuality): void;
  close(): Promise<void>;
}

export type MediaTransportFactory = (request: MediaTransportRequest) => Promise<MediaTransport>;

const factories = new Map<string, MediaTransportFactory>();

/** Teaches `ZenithMediaRoom` to use a media server: `name` is the one the server's provider has. */
export function registerMediaTransport(name: string, connect: MediaTransportFactory): void {
  factories.set(name, connect);
}

export function connectMediaTransport(name: string, request: MediaTransportRequest): Promise<MediaTransport> {
  const connect = factories.get(name);
  if (typeof connect !== "function") {
    throw new Error(
      name === "livekit"
        ? 'This room uses LiveKit: install "livekit-client" and import "@zuccadev-labs/zenith-client/livekit" once in your app.'
        : `This room uses the media server "${name}": register it with registerMediaTransport().`,
    );
  }
  return connect(request);
}
