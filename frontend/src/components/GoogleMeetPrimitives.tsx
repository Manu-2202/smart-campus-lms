import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft, Camera, CameraOff, Copy, Hand, Info, Maximize2, MessageSquare,
  Mic, MicOff, Minimize2, MonitorUp, PhoneOff, Users, Video, X,
} from "lucide-react";

/** Live clock formatted like Google Meet's bottom-left bar (e.g. 3:24 PM). */
export function useMeetClock() {
  const [label, setLabel] = useState(() =>
    new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  );
  useEffect(() => {
    const t = setInterval(() => {
      setLabel(new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
    }, 15_000);
    return () => clearInterval(t);
  }, []);
  return label;
}

/** Formats elapsed or remaining call seconds cleanly as mm:ss or hh:mm:ss. */
export function fmtMeetClockSec(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
}

/** Two-column Google Meet green room ("Ready to join?") with live camera/mic preview. */
export function MeetLobby({
  badge,
  title,
  stream,
  micOn,
  camOn,
  onToggleMic,
  onToggleCam,
  onRetryMedia,
  mediaError,
  primaryLabel,
  busy,
  onJoin,
  onBack,
  onCopyLink,
  metaRows,
  notice,
  userLabel,
}: {
  badge: string;
  title: string;
  stream: MediaStream | null;
  micOn: boolean;
  camOn: boolean;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onRetryMedia?: () => void;
  mediaError?: string;
  primaryLabel: string;
  busy?: boolean;
  onJoin: () => void;
  onBack: () => void;
  onCopyLink?: () => void;
  metaRows: { label: string; value: string }[];
  notice?: React.ReactNode;
  userLabel?: string;
}) {
  const previewRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    if (stream && el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (stream) el.play().catch(() => {});
  }, [stream, camOn]);

  const hasVideo = !!stream?.getVideoTracks().some(t => t.readyState === "live") && camOn;
  const initials = (userLabel || "ME").slice(0, 2).toUpperCase();

  return (
    <div className="min-h-[100dvh] bg-[#202124] text-[#e8eaed] flex flex-col">
      <header className="flex items-center justify-between px-4 sm:px-8 py-4">
        <div className="flex items-center gap-2.5">
          <div className="grid h-9 w-9 place-items-center rounded-xl bg-[#8ab4f8]/15 text-[#8ab4f8]">
            <Video size={18} />
          </div>
          <div className="leading-tight">
            <div className="text-sm font-medium text-white">Smart Campus Meet</div>
            <div className="text-[11px] text-[#9aa0a6]">{badge}</div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {userLabel && (
            <span className="hidden sm:inline-flex items-center gap-2 rounded-full bg-[#3c4043]/60 px-3 py-1 text-xs text-[#e8eaed]">
              <span className="grid h-5 w-5 place-items-center rounded-full bg-[#8ab4f8] text-[10px] font-bold text-[#202124]">
                {initials}
              </span>
              {userLabel}
            </span>
          )}
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3.5 py-1.5 text-xs font-medium text-[#e8eaed] hover:bg-white/10 transition"
          >
            <ArrowLeft size={14} /> Back
          </button>
        </div>
      </header>

      <main className="flex-1 grid place-items-center px-4 pb-8 sm:px-8">
        <div className="grid w-full max-w-5xl items-center gap-6 lg:grid-cols-12 lg:gap-10">
          {/* Left: Google Meet Live Camera Preview Card */}
          <div className="lg:col-span-7">
            <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-[#3c4043] shadow-2xl ring-1 ring-white/10">
              <video
                ref={previewRef}
                autoPlay
                muted
                playsInline
                className={`h-full w-full -scale-x-100 object-cover ${hasVideo ? "block" : "hidden"}`}
              />
              {!hasVideo && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#2c2d30] p-4 text-center">
                  <div className="grid h-20 w-20 place-items-center rounded-full bg-[#8ab4f8]/20 text-2xl font-semibold text-[#8ab4f8] ring-2 ring-[#8ab4f8]/30">
                    {initials}
                  </div>
                  <div className="text-sm text-[#e8eaed]">
                    {stream ? "Camera is turned off" : "Camera preview unavailable"}
                  </div>
                  {!stream && onRetryMedia && (
                    <button
                      type="button"
                      onClick={onRetryMedia}
                      className="rounded-full bg-[#8ab4f8]/20 px-4 py-1.5 text-xs font-medium text-[#8ab4f8] hover:bg-[#8ab4f8]/30 transition"
                    >
                      Enable camera &amp; mic
                    </button>
                  )}
                </div>
              )}

              {/* Google Meet circular Mic & Cam preview controls */}
              <div className="absolute inset-x-0 bottom-4 flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={onToggleMic}
                  aria-label={micOn ? "Turn off microphone" : "Turn on microphone"}
                  title={micOn ? "Turn off microphone" : "Turn on microphone"}
                  className={`grid h-12 w-12 place-items-center rounded-full transition shadow-lg ${
                    micOn
                      ? "border border-white/40 bg-[#202124]/60 text-white backdrop-blur-md hover:bg-[#3c4043]"
                      : "bg-[#ea4335] text-white hover:bg-[#d93025]"
                  }`}
                >
                  {micOn ? <Mic size={20} /> : <MicOff size={20} />}
                </button>
                <button
                  type="button"
                  onClick={onToggleCam}
                  aria-label={camOn ? "Turn off camera" : "Turn on camera"}
                  title={camOn ? "Turn off camera" : "Turn on camera"}
                  className={`grid h-12 w-12 place-items-center rounded-full transition shadow-lg ${
                    camOn
                      ? "border border-white/40 bg-[#202124]/60 text-white backdrop-blur-md hover:bg-[#3c4043]"
                      : "bg-[#ea4335] text-white hover:bg-[#d93025]"
                  }`}
                >
                  {camOn ? <Camera size={20} /> : <CameraOff size={20} />}
                </button>
              </div>
            </div>
          </div>

          {/* Right: Google Meet "Ready to join?" panel */}
          <div className="lg:col-span-5 flex flex-col items-center text-center lg:items-start lg:text-left space-y-5">
            <div className="space-y-1.5 w-full">
              <div className="text-xs font-medium uppercase tracking-wider text-[#8ab4f8]">Ready to join?</div>
              <h1 className="text-2xl sm:text-3xl font-normal tracking-tight text-white break-words">{title}</h1>
            </div>

            <div className="w-full rounded-2xl bg-[#292a2d] border border-white/10 p-4 text-left space-y-2 text-xs">
              {metaRows.map(r => (
                <div key={r.label} className="flex items-start justify-between gap-3">
                  <span className="text-[#9aa0a6] shrink-0">{r.label}</span>
                  <span className="font-medium text-[#e8eaed] text-right break-all">{r.value}</span>
                </div>
              ))}
            </div>

            {notice && <div className="w-full text-left">{notice}</div>}
            {mediaError && (
              <div className="w-full rounded-xl border border-red-500/40 bg-red-500/15 px-3.5 py-2.5 text-xs text-red-200 text-left">
                {mediaError}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-center lg:justify-start gap-3 w-full pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={onJoin}
                className="inline-flex items-center justify-center gap-2 rounded-full bg-[#8ab4f8] px-7 py-3 text-sm font-medium text-[#202124] shadow-lg transition hover:bg-[#aecbfa] disabled:opacity-60"
              >
                {busy ? "Joining…" : primaryLabel}
              </button>
              {onCopyLink && (
                <button
                  type="button"
                  onClick={onCopyLink}
                  className="inline-flex items-center gap-2 rounded-full border border-white/20 px-5 py-3 text-sm font-medium text-[#8ab4f8] transition hover:bg-white/5"
                >
                  <Copy size={15} /> Copy link
                </button>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

/** Shared Google Meet mobile top header bar (desktop relies on bottom bar just like Google Meet). */
export function MeetMobileHeader({
  title,
  subtitle,
  isLive = true,
  recording,
  timerLabel,
  peopleCount,
  fullscreen,
  onToggleFullscreen,
  onOpenPeople,
  onCopyLink,
  extraBadge,
}: {
  title: string;
  subtitle?: string;
  isLive?: boolean;
  recording?: boolean;
  timerLabel?: string;
  peopleCount?: number;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onOpenPeople?: () => void;
  onCopyLink?: () => void;
  extraBadge?: React.ReactNode;
}) {
  return (
    <header className="shrink-0 flex md:hidden items-center justify-between gap-2 border-b border-white/5 bg-[#202124] px-3 py-2.5">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium text-white">{title}</span>
          {isLive && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> LIVE
            </span>
          )}
          {recording && (
            <span className="inline-flex items-center gap-1 rounded-full bg-red-600/25 px-1.5 py-0.5 text-[10px] font-semibold text-red-300">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" /> REC
            </span>
          )}
          {extraBadge}
        </div>
        {(subtitle || timerLabel) && (
          <div className="truncate text-[11px] text-[#9aa0a6]">
            {[subtitle, timerLabel].filter(Boolean).join(" · ")}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {onCopyLink && (
          <button
            type="button"
            onClick={onCopyLink}
            className="grid h-8 w-8 place-items-center rounded-full bg-[#3c4043]/80 text-[#e8eaed]"
            title="Copy meeting link"
          >
            <Copy size={14} />
          </button>
        )}
        {onToggleFullscreen && (
          <button
            type="button"
            onClick={onToggleFullscreen}
            className="grid h-8 w-8 place-items-center rounded-full bg-[#3c4043]/80 text-[#e8eaed]"
            title="Fullscreen"
          >
            {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        )}
        {onOpenPeople && (
          <button
            type="button"
            onClick={onOpenPeople}
            className="inline-flex h-8 items-center gap-1 rounded-full bg-[#3c4043]/80 px-2.5 text-xs text-[#e8eaed]"
            title="Participants"
          >
            <Users size={13} />
            {typeof peopleCount === "number" && <span className="tabular-nums">{peopleCount}</span>}
          </button>
        )}
      </div>
    </header>
  );
}

/** Authentic Google Meet bottom bar: Left Clock/Info · Center Circular Dock · Right Drawer Toggles. */
export function MeetBottomBar({
  title,
  timerLabel,
  recording,
  extraLeft,
  micOn,
  camOn,
  handRaised,
  sharing,
  canShare = true,
  onToggleMic,
  onToggleCam,
  onToggleHand,
  onToggleShare,
  onHangup,
  hangupLabel = "Leave",
  hangupTitle = "Leave call",
  hangupDisabled,
  peopleCount,
  unreadChat = 0,
  activePanel,
  onTogglePanel,
  extraRightButtons,
  fullscreen,
  onToggleFullscreen,
}: {
  title: string;
  timerLabel?: string;
  recording?: boolean;
  extraLeft?: React.ReactNode;
  micOn: boolean;
  camOn: boolean;
  handRaised?: boolean;
  sharing?: boolean;
  canShare?: boolean;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onToggleHand?: () => void;
  onToggleShare?: () => void;
  onHangup: () => void;
  hangupLabel?: string;
  hangupTitle?: string;
  hangupDisabled?: boolean;
  peopleCount: number;
  unreadChat?: number;
  activePanel: "" | "chat" | "participants" | "details" | "eval";
  onTogglePanel: (tab: "chat" | "participants" | "details" | "eval") => void;
  extraRightButtons?: React.ReactNode;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
}) {
  const clock = useMeetClock();

  return (
    <footer className="shrink-0 bg-[#202124] px-3 py-2.5 sm:px-5 sm:py-3 border-t border-white/5">
      <div className="mx-auto flex items-center justify-between gap-2">
        {/* Left: Google Meet Clock | Title & Status (Desktop) */}
        <div className="hidden md:flex items-center gap-2.5 min-w-0 flex-1">
          <span className="text-sm font-medium text-[#e8eaed] tabular-nums shrink-0">{clock}</span>
          <span className="text-white/25">|</span>
          <span className="truncate text-sm font-medium text-[#e8eaed] max-w-[200px]">{title}</span>
          {timerLabel && (
            <span className="rounded-md bg-[#3c4043] px-2 py-0.5 font-mono text-[11px] font-medium text-[#e8eaed] shrink-0">
              {timerLabel}
            </span>
          )}
          {recording && (
            <span className="inline-flex items-center gap-1 rounded-full bg-red-600/25 px-2 py-0.5 text-[10px] font-semibold text-red-300 ring-1 ring-red-500/40 shrink-0">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />
              REC
            </span>
          )}
          {extraLeft}
        </div>

        {/* Center: Google Meet Tactile Control Pill Cluster */}
        <div className="flex flex-1 md:flex-initial items-center justify-center gap-2 sm:gap-2.5">
          <button
            type="button"
            onClick={onToggleMic}
            title={micOn ? "Mute microphone" : "Turn on microphone"}
            className={`grid h-11 w-11 sm:h-12 sm:w-12 place-items-center transition ${
              micOn
                ? "rounded-full bg-[#3c4043] text-white hover:bg-[#4c5156]"
                : "rounded-2xl bg-[#ea4335] text-white hover:bg-[#d93025]"
            }`}
          >
            {micOn ? <Mic size={19} /> : <MicOff size={19} />}
          </button>

          <button
            type="button"
            onClick={onToggleCam}
            title={camOn ? "Turn off camera" : "Turn on camera"}
            className={`grid h-11 w-11 sm:h-12 sm:w-12 place-items-center transition ${
              camOn
                ? "rounded-full bg-[#3c4043] text-white hover:bg-[#4c5156]"
                : "rounded-2xl bg-[#ea4335] text-white hover:bg-[#d93025]"
            }`}
          >
            {camOn ? <Camera size={19} /> : <CameraOff size={19} />}
          </button>

          {onToggleHand && (
            <button
              type="button"
              onClick={onToggleHand}
              title={handRaised ? "Lower hand" : "Raise hand"}
              className={`grid h-11 w-11 sm:h-12 sm:w-12 place-items-center transition ${
                handRaised
                  ? "rounded-2xl bg-[#8ab4f8] text-[#202124]"
                  : "rounded-full bg-[#3c4043] text-white hover:bg-[#4c5156]"
              }`}
            >
              <Hand size={19} />
            </button>
          )}

          {canShare && onToggleShare && (
            <button
              type="button"
              onClick={onToggleShare}
              title={sharing ? "Stop presenting" : "Present now"}
              className={`grid h-11 w-11 sm:h-12 sm:w-12 place-items-center transition ${
                sharing
                  ? "rounded-2xl bg-[#8ab4f8] text-[#202124]"
                  : "rounded-full bg-[#3c4043] text-white hover:bg-[#4c5156]"
              }`}
            >
              <MonitorUp size={19} />
            </button>
          )}

          {/* Mobile compact chat trigger inline inside pill dock */}
          <button
            type="button"
            onClick={() => onTogglePanel("chat")}
            title="In-call messages"
            className={`relative grid md:hidden h-11 w-11 place-items-center rounded-full transition ${
              activePanel === "chat" ? "bg-[#8ab4f8] text-[#202124]" : "bg-[#3c4043] text-white hover:bg-[#4c5156]"
            }`}
          >
            <MessageSquare size={18} />
            {unreadChat > 0 && (
              <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-[#8ab4f8] px-1 text-[10px] font-bold text-[#202124]">
                {unreadChat}
              </span>
            )}
          </button>

          {extraRightButtons}

          <button
            type="button"
            disabled={hangupDisabled}
            onClick={onHangup}
            title={hangupTitle}
            className="inline-flex h-11 sm:h-12 items-center gap-1.5 rounded-full bg-[#ea4335] px-4 sm:px-6 text-xs sm:text-sm font-medium text-white shadow-lg transition hover:bg-[#d93025] disabled:opacity-60"
          >
            <PhoneOff size={18} />
            <span className="hidden sm:inline">{hangupLabel}</span>
          </button>
        </div>

        {/* Right: Google Meet Info / People / Chat / Fullscreen (Desktop) */}
        <div className="hidden md:flex items-center justify-end gap-1.5 flex-1">
          {onToggleFullscreen && (
            <button
              type="button"
              onClick={onToggleFullscreen}
              title="Toggle fullscreen"
              className="grid h-10 w-10 place-items-center rounded-full text-[#e8eaed] hover:bg-white/10 transition"
            >
              {fullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
          )}
          <button
            type="button"
            onClick={() => onTogglePanel("details")}
            title="Meeting details"
            className={`grid h-10 w-10 place-items-center rounded-full transition ${
              activePanel === "details" ? "bg-[#8ab4f8]/20 text-[#8ab4f8]" : "text-[#e8eaed] hover:bg-white/10"
            }`}
          >
            <Info size={18} />
          </button>
          <button
            type="button"
            onClick={() => onTogglePanel("participants")}
            title="Show everyone"
            className={`relative grid h-10 w-10 place-items-center rounded-full transition ${
              activePanel === "participants" ? "bg-[#8ab4f8]/20 text-[#8ab4f8]" : "text-[#e8eaed] hover:bg-white/10"
            }`}
          >
            <Users size={18} />
            <span className="absolute right-0.5 top-0.5 rounded-full bg-[#3c4043] px-1 text-[10px] font-semibold text-white">
              {peopleCount}
            </span>
          </button>
          <button
            type="button"
            onClick={() => onTogglePanel("chat")}
            title="Chat with everyone"
            className={`relative grid h-10 w-10 place-items-center rounded-full transition ${
              activePanel === "chat" ? "bg-[#8ab4f8]/20 text-[#8ab4f8]" : "text-[#e8eaed] hover:bg-white/10"
            }`}
          >
            <MessageSquare size={18} />
            {unreadChat > 0 && (
              <span className="absolute right-1 top-1 h-2.5 w-2.5 rounded-full bg-[#8ab4f8] ring-2 ring-[#202124]" />
            )}
          </button>
        </div>
      </div>
    </footer>
  );
}

/** Authentic Google Meet floating rounded right-hand side card drawer. */
export function MeetSideDrawer({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <aside className="fixed inset-0 z-50 flex flex-col bg-[#292a2d] text-[#e8eaed] md:static md:z-auto md:my-3 md:mr-3 md:w-[340px] md:shrink-0 md:rounded-2xl md:border md:border-white/10 md:shadow-2xl overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3.5 border-b border-white/10">
        <h2 className="text-base font-normal text-white">{title}</h2>
        <button
          type="button"
          onClick={onClose}
          className="grid h-8 w-8 place-items-center rounded-full text-[#9aa0a6] hover:bg-white/10 hover:text-white transition"
          aria-label="Close side panel"
        >
          <X size={18} />
        </button>
      </div>
      {children}
    </aside>
  );
}
