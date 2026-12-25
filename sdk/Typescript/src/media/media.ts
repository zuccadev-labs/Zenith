import { Zenith } from "../core/Zenith.js";
import { ZenithObject } from "../objects/ZenithObject.js";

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
};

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

  constructor(options: MediaRoomOptions) {
    this.roomId = options.roomId;
    this.e2eeMode = options.e2eeMode || "off";
    this.callbacks = options;
    if (options.iceServers) this.iceServers = options.iceServers;
  }

  public async join() {
    const config = Zenith.getConfig();
    // Each part is encoded: a room id with "/", "?" or "#" must not reach another path or add parameters.
    let wsUrl = config.serverURL.replace(/^http/, "ws") + "/media/" + encodeURIComponent(this.roomId) +
      "?appId=" + encodeURIComponent(config.appId);
    // The session goes only in the first message ("join"), never in the URL: URLs end up in proxy and server logs.
    
    return new Promise<void>((resolve, reject) => {
      this.ws = new WebSocket(wsUrl);
      this.ws.onopen = () => {
        // Enviar handshake inicial
        this.ws?.send(JSON.stringify({
          type: "join",
          appId: config.appId,
          sessionToken: Zenith.sessionToken,
          e2eeMode: this.e2eeMode,
          username: this.callbacks.username,
        }));
        
        // Reset reconnect attempts on success
        this.reconnectAttempts = 0;
        if (this.callbacks.onSignalData) {
          this.callbacks.onSignalData({ type: "reconnect_success" });
        }
        resolve();
      };

      this.ws.onerror = (e) => reject(e);
      this.ws.onmessage = (evt) => {
        this.handling = this.handling.then(() => this.handleSignalingMessage(evt)).catch((e) =>
          console.error("[ZenithMediaRoom] A signal could not be handled.", e)
        );
      };
      
      this.ws.onclose = () => {
        if (!this.isLeaving) {
          this.scheduleReconnect();
        }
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

  private async handleSignalingMessage(evt: MessageEvent) {
    let data = JSON.parse(evt.data);
    if (this.callbacks.onSignalData) {
      this.callbacks.onSignalData(data);
    }
    if (this.isLeaving) return;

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
  private entered(data: any) {
    this.selfId = data.participantId ?? "";
    if (!this.callbacks.iceServers && Array.isArray(data.iceServers) && data.iceServers.length) {
      this.iceServers = data.iceServers;
    }
    for (const id of [...this.peers.keys()]) this.removePeer(id);
    this.members = new Set();
    for (const p of data.participants ?? []) {
      this.members.add(p.participantId);
      if (p.username) this.peerUsernames.set(p.participantId, p.username);
      if (this.localStream) this.connect(p.participantId, false);
    }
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
