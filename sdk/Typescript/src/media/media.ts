import { Zenith } from "../core/Zenith.js";
import { connectMediaTransport, type MediaE2EE, type MediaKind, type MediaQuality, type MediaTransport } from "./transport.js";

export type MediaRoomOptions = {
  roomId: string;
  e2eeMode?: "strict_sframe" | "off";
  username?: string;
  onLocalStream?: (stream: MediaStream) => void;
  onRemoteStream?: (participantId: string, stream: MediaStream, username?: string) => void;
  onPeerLeft?: (participantId: string) => void;
  onSignalData?: (data: any) => void;
  /** STUN and TURN servers. By default, the ones the server gives (its `media` setting), or a public STUN server. */
  iceServers?: RTCIceServer[];
  /** The customer whose room it is, in a server with customers. By default, `Zenith.tenantId`. */
  tenantId?: string;
  /**
   * Encrypts the call end to end, in a room with a media server: whoever has another key, that server included,
   * receives noise. The key is not sent anywhere. A room that cannot do it is not entered.
   */
  e2ee?: MediaE2EE;
  /**
   * The room, with a media server, is being recorded, or no longer is. When it already was, it is told before `join()`
   * ends, so the app can ask before `publishLocalStream()`.
   */
  onRecording?: (active: boolean) => void;
};

/** A recording of the room. `file` is the name of its file, which exists some time after the recording ends. */
export interface MediaRoomRecording {
  recordingId: string;
  status: "starting" | "recording" | "saving" | "ready" | "failed";
  file: string;
  startedAt: string;
}

/** The server closed the room for us, and coming back by itself would be wrong: session, other tab, taken out, closed. */
const FINAL = new Set([4001, 4002, 4003, 4006]);
/** The server also ends the socket when it takes somebody out of the media server: its reason arrives by then. */
const LOST_MS = 2000;

/** What a member sends, in the room of a media server. */
interface Remote {
  identity: string;
  stream: MediaStream;
}

/** The room's error, with its code. */
const refusalOf = (data: { error?: string; code?: number }): Error => {
  const e: Error & { code?: number } = new Error(data.error ?? "The room refused.");
  e.code = data.code;
  return e;
};

/** The member of a name in the media server. */
const memberOf = (identity: string) => identity.slice(0, identity.lastIndexOf("#"));

/** Used when neither the app nor the server names one. */
const DEFAULT_ICE: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];

interface Peer {
  pc: RTCPeerConnection;
  /** An offer of ours is being made. */
  offering: boolean;
  /** The last offer of theirs lost against ours: its candidates mean nothing. */
  ignoring: boolean;
  /** Candidates that arrived before the description they belong to. */
  early: RTCIceCandidateInit[];
  /** The next look at whether everything we send was agreed, and how many offers it has made. */
  check?: ReturnType<typeof setTimeout>;
  repairs: number;
  /** The number of our last offer, and of theirs that we are answering: an answer names its offer. */
  offer?: number;
  answering?: number;
}

/** How long after a round the connection is looked at: by then the browser has asked for another, if it was going to. */
const SETTLE_MS = 1000;
const MAX_REPAIRS = 3;

/**
 * One connection to each member of the room. Both sides may start, or change what they send, at the same moment:
 * when two offers cross, the side with the smaller id gives way ("perfect negotiation").
 *
 * When the server has a media server (`transport: "sfu"` in `joined`), there is one connection, to it, through the
 * transport registered for it (transport.ts). The calls and the callbacks are the same.
 */
export class ZenithMediaRoom {
  private roomId: string;
  private e2eeMode: string;
  private localStream: MediaStream | null = null;
  private peers: Map<string, Peer> = new Map();
  /** Everybody else in the room, connected to us or not yet. */
  private members: Set<string> = new Set();
  private selfId = "";
  private iceServers: RTCIceServer[] = DEFAULT_ICE;
  /** Signals are handled one at a time, in the order they arrive. */
  private handling: Promise<void> = Promise.resolve();
  /** Offers made so far, to anybody. It starts anywhere, so that a page opened again does not repeat the numbers. */
  private offers = Math.floor(Math.random() * 2 ** 40);
  private peerUsernames: Map<string, string> = new Map();
  private ws: WebSocket | null = null;
  private callbacks: Partial<MediaRoomOptions>;
  private isLeaving = false;
  private reconnectAttempts = 0;
  private reconnectTimeout: number | null = null;
  /** Whether we have been inside: only then does a cut bring us back by itself. */
  private wasIn = false;
  private sfu: MediaTransport | null = null;
  private stopListening: (() => void) | null = null;
  /** The number of our entry: what an earlier connection to the media server says no longer counts. */
  private entry = 0;
  private remotes: Map<string, Remote> = new Map();
  /** Whose end the media server told before the room did: the app is told once. */
  private told: Set<string> = new Set();
  private qualities: Map<string, MediaQuality> = new Map();
  /** What we asked as moderators, waiting for its answer. */
  private asked: Map<number, { resolve: (answer: any) => void; reject: (e: Error) => void }> = new Map();
  private asks = 0;
  private recording = false;

  constructor(options: MediaRoomOptions) {
    this.roomId = options.roomId;
    this.e2eeMode = options.e2eeMode || "off";
    this.callbacks = options;
    if (options.iceServers) this.iceServers = options.iceServers;
  }

  /** Enters the room. It fails with the server's reason when the room does not take us. */
  public async join() {
    this.isLeaving = false;
    const config = Zenith.getConfig();
    // Each part is encoded: a room id with "/", "?" or "#" must not reach another path or add parameters.
    let wsUrl = config.serverURL.replace(/^http/, "ws") + "/media/" + encodeURIComponent(this.roomId) +
      "?appId=" + encodeURIComponent(config.appId);
    // The session goes only in the first message ("join"), never in the URL: URLs end up in proxy and server logs.
    
    return new Promise<void>((resolve, reject) => {
      const ws = this.ws = new WebSocket(wsUrl);
      let refusal: Error | undefined;
      ws.onopen = async () => {
        // A cookie session's token lasts minutes: a new one, if it is about to end.
        const sessionToken = await Zenith.ensureSession().catch(() => Zenith.sessionToken);
        if (this.ws !== ws || this.isLeaving) return;
        const tenantId = this.callbacks.tenantId ?? Zenith.tenantId;
        ws.send(JSON.stringify({
          type: "join",
          appId: config.appId,
          sessionToken,
          e2eeMode: this.e2eeMode,
          ...(this.callbacks.e2ee ? { e2ee: true } : {}),
          username: this.callbacks.username,
          ...(tenantId ? { tenantId } : {}),
        }));
      };
      ws.onerror = () => reject(new Error("The room could not be reached."));
      ws.onmessage = (evt) => {
        const data = JSON.parse(evt.data);
        if (data.type === "error" && !refusal) {
          refusal = refusalOf(data);
        }
        this.handling = this.handling.then(async () => {
          await this.handleSignalingMessage(data);
          if (data.type !== "joined" || this.ws !== ws || this.isLeaving) return;
          this.wasIn = true;
          this.reconnectAttempts = 0;
          this.callbacks.onSignalData?.({ type: "reconnect_success" });
          resolve();
        }).catch((e) => {
          if (data.type !== "joined") {
            // One line, whatever the server's words bring.
            const why = String((e as Error)?.message ?? e).replace(/\n|\r/g, "");
            return console.error(`[ZenithMediaRoom] A signal could not be handled: ${why}`);
          }
          // Inside the room but not in the media server: nobody would hear us, so we are not in.
          reject(e);
          ws.close();
        });
      };
      ws.onclose = (evt) => {
        reject(refusal ?? new Error("The room closed the connection."));
        if (this.ws !== ws) return;
        for (const { reject: no } of this.asked.values()) no(new Error("The connection to the room was lost."));
        this.asked.clear();
        if (this.isLeaving || !this.wasIn) return this.disconnect();
        if (!FINAL.has(evt?.code)) return this.scheduleReconnect();
        this.disconnect();
        this.callbacks.onSignalData?.({ type: "closed", code: evt.code, reason: evt.reason });
      };
    });
  }

  private scheduleReconnect() {
    if (this.isLeaving) return;
    
    // Exponential backoff: 1s, 2s, 4s, 8s, max 30s
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), 30000);
    this.reconnectAttempts++;
    
    if (this.callbacks.onSignalData) {
      this.callbacks.onSignalData({ type: "reconnecting", attempts: this.reconnectAttempts });
    }
    
    console.warn(`[ZenithMediaRoom] WebSocket disconnected. Reconnecting in ${delay}ms (Attempt ${this.reconnectAttempts})`);
    
    if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
    this.reconnectTimeout = window.setTimeout(async () => {
      try {
        await this.join();
        // `joined` connects to everybody again, with the local stream if there is one.
      } catch (err) {
        // Will retry on the next ws.onclose triggered by join() failure
      }
    }, delay);
  }

  private async handleSignalingMessage(data: any) {
    if (this.callbacks.onSignalData) {
      this.callbacks.onSignalData(data);
    }
    if (this.isLeaving) return;
    const asked = this.asked.get(data.id);
    if (asked && (data.type === "done" || data.type === "error")) {
      this.asked.delete(data.id);
      if (data.type === "done") return asked.resolve(data);
      return asked.reject(refusalOf(data));
    }
    if (data.type === "permissions") return await this.sfu?.allow(data.publish);

    let senderId = "";
    if (data.type === "standard_signal" || data.type === "e2ee_signal") {
      senderId = data.senderId;
      data = data.payload;
    }

    const { type, participantId, sdp, candidate, username } = data;
    if (type === "joined") return this.entered(data);

    // For peer_joined, participantId is in the payload. For others, the sender is senderId.
    const peerId = participantId || senderId;
    if (!peerId) return;
    if (username) this.peerUsernames.set(peerId, username);

    if (this.sfu) {
      if (type === "peer_joined") this.members.add(peerId);
      // The media server may have told us first.
      else if (type === "peer_left" && this.members.delete(peerId)) this.forget(peerId);
      this.adjust();
      return;
    }
    if (type === "peer_joined") {
      // Somebody new, or the same person on a new connection: what we had with them is gone.
      this.removePeer(peerId);
      this.members.add(peerId);
      this.connect(peerId, true);
    } else if (type === "offer" || type === "answer") {
      await this.described(peerId, sdp, data.offer);
    } else if (type === "candidate") {
      await this.candidate(peerId, candidate);
    } else if (type === "peer_left") {
      this.members.delete(peerId);
      this.removePeer(peerId);
    }
  }

  /** We are in, for the first time or again: the members already inside offer to us. */
  private async entered(data: any) {
    this.selfId = data.participantId ?? "";
    if (!this.callbacks.iceServers && Array.isArray(data.iceServers) && data.iceServers.length) {
      this.iceServers = data.iceServers;
    }
    this.disconnect();
    // Never in clear for somebody who asked for encryption, or in a room that has it.
    if (this.callbacks.e2ee && data.transport !== "sfu") {
      throw new Error("End-to-end encryption needs a room with a media server, and this one has none.");
    }
    if (data.sfu?.e2ee && !this.callbacks.e2ee) {
      throw new Error("This room needs end-to-end encryption: give the key in e2ee.");
    }
    for (const p of data.participants ?? []) {
      this.members.add(p.participantId);
      if (p.username) this.peerUsernames.set(p.participantId, p.username);
      if (this.localStream && data.transport !== "sfu") this.connect(p.participantId, false);
    }
    // The server looks at our session again and again: it needs the token that replaces the one we entered with.
    this.stopListening = Zenith.onSessionChange(() => {
      if (Zenith.sessionToken) this.signal({ type: "session", sessionToken: Zenith.sessionToken });
    });
    if (data.transport === "sfu") await this.enterMediaServer(data.sfu);
  }

  /** Ends what connects us to the others; the local stream stays. */
  private disconnect() {
    this.entry++;
    for (const id of [...this.peers.keys()]) this.removePeer(id);
    if (this.sfu) for (const id of this.members) this.forget(id);
    this.remotes.clear();
    this.told.clear();
    this.members = new Set();
    this.stopListening?.();
    this.stopListening = null;
    this.sfu?.close().catch(() => {});
    this.sfu = null;
  }

  private async enterMediaServer(
    { provider, url, token, publish }: { provider: string; url: string; token: string; publish: MediaKind[] },
  ) {
    const entry = this.entry;
    const ws = this.ws;
    const current = () => this.entry === entry;
    const sfu = await connectMediaTransport(provider, {
      url,
      token,
      publish,
      iceServers: this.callbacks.iceServers,
      e2ee: this.callbacks.e2ee,
      onTrack: (identity, track) => {
        if (!current()) return;
        const id = memberOf(identity);
        this.told.delete(id);
        let remote = this.remotes.get(id);
        if (remote?.identity !== identity) {
          remote = { identity, stream: new MediaStream() };
          this.remotes.set(id, remote);
        }
        remote.stream.addTrack(track);
        this.callbacks.onRemoteStream?.(id, remote.stream, this.peerUsernames.get(id));
        this.adjust();
      },
      onTrackEnded: (identity, track) => {
        const remote = this.remotes.get(memberOf(identity));
        if (current() && remote?.identity === identity) remote.stream.removeTrack(track);
      },
      onGone: (identity) => {
        const id = memberOf(identity);
        // The same person may already be back, with another name.
        if (current() && this.remotes.get(id)?.identity === identity) {
          this.forget(id);
          this.told.add(id);
        }
      },
      onUndecipherable: (identity) => {
        if (current()) {
          this.callbacks.onSignalData?.({ type: "e2ee_error", ...(identity ? { participantId: memberOf(identity) } : {}) });
        }
      },
      onRecording: (active) => {
        if (!current() || active === this.recording) return;
        this.recording = active;
        this.callbacks.onRecording?.(active);
      },
      onClosed: () => {
        if (current()) setTimeout(() => current() && ws?.close(), LOST_MS);
      },
    });
    // We left, or were cut, while it connected.
    if (!current() || this.isLeaving || ws?.readyState !== 1) return await sfu.close();
    if (this.callbacks.e2ee && !sfu.encrypted) {
      await sfu.close();
      throw new Error(`The transport "${provider}" does not encrypt end to end.`);
    }
    this.sfu = sfu;
    this.adjust();
    if (this.localStream) await sfu.send(this.localStream.getTracks());
  }

  /** Somebody left. */
  private forget(id: string) {
    this.remotes.delete(id);
    if (!this.told.delete(id)) this.callbacks.onPeerLeft?.(id);
  }

  /** The more people, the smaller each video: what one connection can take does not grow with the room. */
  private adjust() {
    const n = this.members.size;
    const usual: MediaQuality = n <= 4 ? "high" : n <= 9 ? "medium" : "low";
    for (const [id, { identity }] of this.remotes) {
      this.sfu?.quality(identity, this.qualities.get(id) ?? usual);
    }
  }

  /**
   * How good a member's video has to be, in a room with a media server: `high` for who is on the big screen, `off` for
   * who is not on screen. By default it goes down as the room grows. In a room without one it does nothing.
   */
  public setRemoteQuality(participantId: string, quality: MediaQuality) {
    this.qualities.set(participantId, quality);
    this.adjust();
  }

  /** What only who moderates may ask, and only in a room with a media server. */
  private ask(message: Record<string, unknown>): Promise<any> {
    if (!this.sfu || this.ws?.readyState !== 1) {
      return Promise.reject(new Error("This needs to be inside a room with a media server."));
    }
    const id = ++this.asks;
    return new Promise((resolve, reject) => {
      this.asked.set(id, { resolve, reject });
      this.signal({ ...message, id });
    });
  }

  /** Takes somebody out, and keeps them out for `forSeconds` (10 minutes by default). For who moderates. */
  public removeParticipant(participantId: string, forSeconds?: number): Promise<void> {
    return this.ask({ type: "remove", target: participantId, forSeconds });
  }

  /** Stops what somebody sends (their microphone by default), or lets them send again. For who moderates. */
  public muteParticipant(
    participantId: string,
    { kinds, muted = true }: { kinds?: MediaKind[]; muted?: boolean } = {},
  ): Promise<void> {
    return this.ask({ type: "mute", target: participantId, kinds, muted });
  }

  /** Ends the room for everybody. For who moderates. */
  public closeRoom(): Promise<void> {
    return this.ask({ type: "close" });
  }

  /** Whether the room is being recorded, as the media server says. */
  public get isRecording(): boolean {
    return this.recording;
  }

  /**
   * Records the room, or answers with the recording it already has. Everybody inside is told. The file will be of who
   * starts it: `GET /zen/files/<file>/url` gives its address when it is ready. For who moderates, in a server with
   * `sfu.recording`.
   */
  public async startRecording(): Promise<MediaRoomRecording> {
    return (await this.ask({ type: "record", on: true })).recording;
  }

  /** Stops recording; null when nobody was. For who moderates. */
  public async stopRecording(): Promise<MediaRoomRecording | null> {
    return (await this.ask({ type: "record", on: false })).recording;
  }

  private signal(message: Record<string, unknown>) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(message));
  }

  private async described(peerId: string, description: RTCSessionDescriptionInit, offer?: number) {
    let peer = this.peers.get(peerId);
    if (description.type === "answer") {
      // An answer to an offer that no longer stands, perhaps of a connection we have since replaced.
      if (peer?.pc.signalingState !== "have-local-offer") return;
      if (offer !== undefined && offer !== peer.offer) return;
      peer.ignoring = false;
    } else {
      const crossed = !!peer && (peer.offering || peer.pc.signalingState !== "stable");
      const givesWay = this.selfId < peerId;
      if (peer) peer.ignoring = crossed && !givesWay;
      if (peer?.ignoring) return;
      if (crossed && !peer!.pc.remoteDescription) {
        // Nothing agreed yet: we take their offer on a clean connection. Chrome can undo ours, but may then refuse to
        // offer again ("codec collision"), and what we send would never reach them.
        this.discard(peerId);
        peer = undefined;
      }
    }
    peer ??= this.connect(peerId, false);
    if (description.type === "offer") peer.answering = offer;
    try {
      await peer.pc.setRemoteDescription(description);
    } catch (e) {
      if (description.type !== "offer" || peer.pc.signalingState === "closed") throw e;
      // They started over (an SDK before 0.7.0 does, each time it publishes): so do we.
      this.removePeer(peerId);
      peer = this.connect(peerId, false);
      peer.answering = offer;
      await peer.pc.setRemoteDescription(description);
    }
    const early = peer.early.splice(0);
    if (description.type === "offer") {
      await this.describe(peerId, peer);
    }
    for (const c of early) await this.addCandidate(peer, c);
    this.settle(peerId, peer);
  }

  /**
   * When offers cross, a browser may not say that a track added meanwhile still has to be agreed, and the other side
   * would never get it. So we look: a track of ours without its place in the connection is offered again.
   */
  private settle(peerId: string, peer: Peer) {
    clearTimeout(peer.check);
    peer.check = setTimeout(() => {
      const { pc } = peer;
      if (this.peers.get(peerId) !== peer || peer.offering || pc.signalingState !== "stable") return;
      const pending = pc.getTransceivers().some((t) =>
        t.sender.track && t.direction.startsWith("send") && !t.currentDirection?.startsWith("send")
      );
      if (!pending || peer.repairs >= MAX_REPAIRS) return;
      peer.repairs++;
      this.describe(peerId, peer).then(
        () => this.settle(peerId, peer),
        (e) => console.warn("[ZenithMediaRoom] The offer could not be made.", e),
      );
    }, SETTLE_MS);
  }

  /**
   * Sends our side of the connection. The browser decides whether that is an offer or an answer, by what has arrived
   * when it gets to it: the message says what came out, not what was meant.
   */
  private async describe(peerId: string, peer: Peer) {
    await peer.pc.setLocalDescription();
    const sdp = peer.pc.localDescription;
    if (!sdp) return;
    if (sdp.type === "offer") peer.offer = ++this.offers;
    const offer = sdp.type === "offer" ? peer.offer : peer.answering;
    this.signal({ type: sdp.type, target: peerId, sdp, offer, username: this.callbacks.username });
  }

  private async candidate(peerId: string, candidate: RTCIceCandidateInit) {
    const peer = this.peers.get(peerId);
    if (!peer || !candidate) return;
    if (peer.pc.remoteDescription) await this.addCandidate(peer, candidate);
    else peer.early.push(candidate);
  }

  private async addCandidate(peer: Peer, candidate: RTCIceCandidateInit) {
    try {
      await peer.pc.addIceCandidate(candidate);
    } catch (e) {
      // Of an offer we ignored, or of a connection already replaced: one candidate less, not a broken call.
      if (!peer.ignoring) console.warn("[ZenithMediaRoom] A network candidate was not usable.", e);
    }
  }

  /** The connection to a member; `offer`, to start it even with nothing to send yet. */
  private connect(peerId: string, offer: boolean): Peer {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const peer: Peer = { pc, offering: false, ignoring: false, early: [], repairs: 0 };
    this.peers.set(peerId, peer);

    pc.onicecandidate = (evt) => {
      if (evt.candidate) this.signal({ type: "candidate", target: peerId, candidate: evt.candidate });
    };
    pc.ontrack = (evt) => {
      if (this.callbacks.onRemoteStream) {
        this.callbacks.onRemoteStream(peerId, evt.streams[0], this.peerUsernames.get(peerId));
      }
    };
    // Fires when what we send changes, and after restartIce().
    pc.onnegotiationneeded = async () => {
      try {
        peer.offering = true;
        await this.describe(peerId, peer);
      } catch (e) {
        if (pc.signalingState !== "closed") {
          console.error("[ZenithMediaRoom] The offer could not be made.", e);
        }
      } finally {
        peer.offering = false;
      }
    };
    // The network changed (another Wi-Fi, a phone leaving home): look for a new path.
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === "failed") pc.restartIce();
    };

    if (this.localStream) this.sendTracks(peerId, peer);
    else if (offer) {
      // Nothing to send yet, but ready to receive: the other side's camera needs no new round.
      pc.addTransceiver("audio", { direction: "recvonly" });
      pc.addTransceiver("video", { direction: "recvonly" });
    }
    return peer;
  }

  /** Sends the tracks of the local stream, replacing those of an earlier one. */
  private sendTracks(peerId: string, peer: Peer) {
    const stream = this.localStream!;
    const wanted = stream.getTracks();
    const senders = peer.pc.getSenders();
    for (const sender of senders) {
      if (sender.track && !wanted.includes(sender.track)) peer.pc.removeTrack(sender);
    }
    for (const track of wanted) {
      if (!senders.some((x) => x.track === track)) peer.pc.addTrack(track, stream);
    }
    peer.repairs = 0;
    this.settle(peerId, peer);
  }

  public async publishLocalStream(video: boolean, audio: boolean, acquireNew = true) {
    const before = this.localStream;
    if (acquireNew) {
      try {
        this.localStream = await navigator.mediaDevices.getUserMedia({ video, audio });
      } catch (err: any) {
        if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
          if (video) {
            console.warn('[ZenithMediaRoom] Requested video device not found, falling back to audio only.');
            try {
              this.localStream = await navigator.mediaDevices.getUserMedia({ video: false, audio });
            } catch (audioErr: any) {
              throw new Error('Dispositivo de audio/video no encontrado en esta computadora.');
            }
          } else {
            throw new Error('Dispositivo de audio no encontrado en esta computadora.');
          }
        } else {
          throw err;
        }
      }
    }

    if (this.localStream && this.callbacks.onLocalStream) {
      this.callbacks.onLocalStream(this.localStream);
    }
    
    if (before && before !== this.localStream) before.getTracks().forEach((track) => track.stop());

    // To everybody inside: each connection negotiates by itself what changed.
    if (!this.localStream) return;
    if (this.sfu) return await this.sfu.send(this.localStream.getTracks());
    for (const id of this.members) {
      const peer = this.peers.get(id);
      if (peer) this.sendTracks(id, peer);
      else this.connect(id, false);
    }
  }

  public leave() {
    this.isLeaving = true;
    if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
    this.localStream?.getTracks().forEach(track => track.stop());
    this.peers.forEach(({ pc, check }) => {
      clearTimeout(check);
      pc.close();
    });
    this.peers.clear();
    this.members.clear();
    this.disconnect();
    this.peerUsernames.clear();
    this.ws?.close();
  }

  private removePeer(participantId: string) {
    if (this.discard(participantId)) this.callbacks.onPeerLeft?.(participantId);
  }

  /** Closes the connection to a member, if there is one. */
  private discard(participantId: string): boolean {
    const peer = this.peers.get(participantId);
    if (!peer) return false;
    clearTimeout(peer.check);
    peer.pc.close();
    return this.peers.delete(participantId);
  }
}
