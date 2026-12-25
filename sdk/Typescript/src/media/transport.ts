/** What a member may send: `audio`, the microphone; `video`, the camera. */
export type MediaKind = "audio" | "video";
/** How good a member's video has to be. `off` receives none. */
export type MediaQuality = "low" | "medium" | "high" | "off";

/** What a transport is asked to connect to, and whom it tells what happens. */
export interface MediaTransportRequest {
  url: string;
  token: string;
  /** What the server lets us send for now. */
  publish: MediaKind[];
  /** The app's own ICE servers, if it gave any. */
  iceServers?: RTCIceServer[];
  /** `identity` is the member's name in the media server: another one each time they connect. */
  onTrack(identity: string, track: MediaStreamTrack): void;
  onTrackEnded(identity: string, track: MediaStreamTrack): void;
  onGone(identity: string): void;
  /** The connection was lost for good, or the media server ended it. */
  onClosed(): void;
}

/** A connection to a media server. */
export interface MediaTransport {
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
