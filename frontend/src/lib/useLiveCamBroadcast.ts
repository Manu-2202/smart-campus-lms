import { useEffect } from "react";
import { io } from "socket.io-client";

interface Options {
  enabled: boolean;
  kind: "exam" | "interview";
  sessionId?: string;
  streamRef: React.MutableRefObject<MediaStream | null>;
}

/**
 * Broadcasts the candidate's live webcam video track (no audio, no recording)
 * via WebRTC peer connections to authorized staff viewing the Live Cams tab.
 */
export function useLiveCamBroadcast({ enabled, kind, sessionId, streamRef }: Options) {
  useEffect(() => {
    if (!enabled || !sessionId) return;
    let alive = true;
    const socket = io({ withCredentials: true });
    const pcs = new Map<string, RTCPeerConnection>();

    const register = () => {
      if (!alive || !streamRef.current) return;
      socket.emit("cam:register", { kind, sessionId });
    };

    socket.on("connect", register);

    // Retry briefly in case MediaStream was attached right after mount
    const regRetry = setInterval(() => {
      if (socket.connected && streamRef.current) register();
    }, 5000);

    socket.on("cam:request", async ({ watcherSocketId }: { watcherSocketId: string }) => {
      const stream = streamRef.current;
      const vt = stream?.getVideoTracks()?.[0];
      if (!alive || !watcherSocketId || !stream || !vt) return;

      try {
        pcs.get(watcherSocketId)?.close();
        const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
        pcs.set(watcherSocketId, pc);
        pc.addTrack(vt, stream);

        pc.onicecandidate = ev => {
          if (ev.candidate) {
            socket.emit("cam:ice", { to: watcherSocketId, candidate: ev.candidate });
          }
        };
        pc.onconnectionstatechange = () => {
          if (["failed", "closed"].includes(pc.connectionState)) {
            pc.close();
            pcs.delete(watcherSocketId);
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socket.emit("cam:offer", { to: watcherSocketId, sdp: offer, sessionId });
      } catch { /* ignore transient peer error */ }
    });

    socket.on("cam:answer", async ({ from, sdp }: { from: string; sdp: any }) => {
      const pc = pcs.get(from);
      if (!pc || !sdp) return;
      try {
        if (pc.signalingState !== "stable") {
          await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        }
      } catch { /* ignore */ }
    });

    socket.on("cam:ice", async ({ from, candidate }: { from: string; candidate: any }) => {
      const pc = pcs.get(from);
      if (!pc || !candidate) return;
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch { /* ignore */ }
    });

    return () => {
      alive = false;
      clearInterval(regRetry);
      try { socket.emit("cam:unregister"); } catch { /* ignore */ }
      for (const pc of pcs.values()) {
        try { pc.close(); } catch { /* ignore */ }
      }
      pcs.clear();
      socket.disconnect();
    };
  }, [enabled, kind, sessionId, streamRef]);
}
