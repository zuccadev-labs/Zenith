/**
 * LiveKit for `ZenithMediaRoom`: import this entry once, with `livekit-client` installed, and rooms of a server with a
 * media server work with the same calls. The library is only loaded when such a room is joined.
 *
 *   import "@zuccadev-labs/zenith-client/livekit";
 */
import {
  type MediaKind,
  type MediaTransport,
  type MediaTransportRequest,
  registerMediaTransport,
} from "../media/transport.js";

export async function connectLiveKit(ask: MediaTransportRequest): Promise<MediaTransport> {
  const { Room, RoomEvent, Track, VideoQuality } = await import("livekit-client");
  const room = new Room({ dynacast: true });
  let allowed = ask.publish;
  let wanted: MediaStreamTrack[] = [];
  let closing = false;
  /** Changes are made one at a time, in order. */
  let working: Promise<void> = Promise.resolve();

  /** Whether LiveKit already knows that we may: its word and Zenith's arrive by different ways. */
  const may = (kind: string) => {
    const p = room.localParticipant.permissions;
    if (!allowed.includes(kind as MediaKind) || !p?.canPublish) return false;
    const source = Track.sourceToProto(kind === "audio" ? Track.Source.Microphone : Track.Source.Camera);
    return !p.canPublishSources.length || p.canPublishSources.includes(source);
  };
  const sync = () =>
    working = working.then(async () => {
      if (closing) return;
      const me = room.localParticipant;
      const sent = [...me.trackPublications.values()].flatMap((p) => p.track ? [p.track.mediaStreamTrack] : []);
      const next = wanted.filter((t) => t.readyState === "live" && may(t.kind));
      // The tracks are the app's: they are not stopped here.
      for (const t of sent) if (!next.includes(t)) await me.unpublishTrack(t, false);
      for (const t of next) {
        if (sent.includes(t)) continue;
        await me.publishTrack(t, {
          source: t.kind === "audio" ? Track.Source.Microphone : Track.Source.Camera,
        });
      }
    }).catch((e) => console.warn("[ZenithMediaRoom] A track could not be sent.", e));

  room
    .on(RoomEvent.TrackSubscribed, (track, _p, who) => ask.onTrack(who.identity, track.mediaStreamTrack))
    .on(RoomEvent.TrackUnsubscribed, (track, _p, who) => ask.onTrackEnded(who.identity, track.mediaStreamTrack))
    .on(RoomEvent.ParticipantDisconnected, (who) => ask.onGone(who.identity))
    .on(RoomEvent.ParticipantPermissionsChanged, (_before, who) => {
      if (who === room.localParticipant) void sync();
    })
    .on(RoomEvent.Disconnected, () => {
      if (!closing) ask.onClosed();
    });
  const close = async () => {
    closing = true;
    await room.disconnect(false);
  };
  try {
    await room.connect(ask.url, ask.token, ask.iceServers ? { rtcConfig: { iceServers: ask.iceServers } } : {});
  } catch (e) {
    await close();
    throw new Error(`The media server could not be reached: ${(e as Error)?.message ?? e}`);
  }

  return {
    send: (tracks) => {
      wanted = tracks;
      return sync();
    },
    allow: (publish) => {
      allowed = publish;
      return sync();
    },
    quality(identity, quality) {
      for (const p of room.remoteParticipants.get(identity)?.videoTrackPublications.values() ?? []) {
        p.setEnabled(quality !== "off");
        if (quality !== "off") {
          p.setVideoQuality({ low: VideoQuality.LOW, medium: VideoQuality.MEDIUM, high: VideoQuality.HIGH }[quality]);
        }
      }
    },
    close,
  };
}

registerMediaTransport("livekit", connectLiveKit);
