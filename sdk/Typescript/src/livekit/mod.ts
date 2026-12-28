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

/** How long the encryption worker has to answer: the browser may still be downloading it. */
const WORKER_MS = 15_000;

export async function connectLiveKit(ask: MediaTransportRequest): Promise<MediaTransport> {
  const { ExternalE2EEKeyProvider, isE2EESupported, Room, RoomEvent, Track, VideoQuality } = await import(
    "livekit-client"
  );
  const { e2ee } = ask;
  if (e2ee && !(typeof e2ee.key === "string" ? e2ee.key : e2ee.key?.byteLength)) {
    throw new Error("e2ee.key: the key of the call, a string or an ArrayBuffer.");
  }
  if (e2ee && !isE2EESupported()) throw new Error("This browser cannot encrypt the call end to end.");
  // The cryptography is LiveKit's own (AES-GCM for each frame, in the worker).
  const keyProvider = new ExternalE2EEKeyProvider();
  const worker = e2ee?.worker();
  const room = new Room({ dynacast: true, ...(worker ? { encryption: { keyProvider, worker } } : {}) });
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
    .on(RoomEvent.TrackSubscribed, (track, p, who) => {
      // LiveKit plays in clear what the media server says is in clear, and that server is who we do not trust.
      if (e2ee && !p.isEncrypted) p.setSubscribed(false);
      else ask.onTrack(who.identity, track.mediaStreamTrack);
    })
    .on(RoomEvent.ParticipantEncryptionStatusChanged, (_encrypted, who) => {
      if (!e2ee || !who || who === room.localParticipant) return;
      for (const p of room.remoteParticipants.get(who.identity)?.trackPublications.values() ?? []) {
        if (!p.isEncrypted) p.setSubscribed(false);
      }
    })
    .on(RoomEvent.EncryptionError, (_e, who) => {
      if (e2ee) ask.onUndecipherable(who?.identity);
    })
    .on(RoomEvent.TrackUnsubscribed, (track, _p, who) => ask.onTrackEnded(who.identity, track.mediaStreamTrack))
    .on(RoomEvent.ParticipantDisconnected, (who) => ask.onGone(who.identity))
    .on(RoomEvent.ParticipantPermissionsChanged, (_before, who) => {
      if (who === room.localParticipant) void sync();
    })
    .on(RoomEvent.RecordingStatusChanged, (active) => ask.onRecording(active))
    .on(RoomEvent.Disconnected, () => {
      if (!closing) ask.onClosed();
    });
  const close = async () => {
    closing = true;
    await room.disconnect(false);
    worker?.terminate();
  };
  if (e2ee) {
    try {
      await keyProvider.setKey(e2ee.key);
      // Until the worker says so, nothing guarantees that it is there.
      const working = new Promise<void>((ok, no) => {
        room.once(RoomEvent.ParticipantEncryptionStatusChanged, () => ok());
        room.once(RoomEvent.EncryptionError, no);
        setTimeout(() => no(new Error("its worker did not start")), WORKER_MS);
      });
      await Promise.all([working, room.setE2EEEnabled(true)]);
    } catch (e) {
      await close();
      throw new Error(`The end-to-end encryption could not start: ${(e as Error)?.message ?? e}`);
    }
  }
  try {
    await room.connect(ask.url, ask.token, ask.iceServers ? { rtcConfig: { iceServers: ask.iceServers } } : {});
  } catch (e) {
    await close();
    throw new Error(`The media server could not be reached: ${(e as Error)?.message ?? e}`);
  }

  ask.onRecording(room.isRecording);

  return {
    encrypted: !!e2ee,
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
