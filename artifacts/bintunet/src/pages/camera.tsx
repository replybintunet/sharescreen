import { useState, useEffect, useRef, useCallback } from "react";
import { Mic, MicOff, Video, VideoOff, WifiOff, Wifi } from "lucide-react";

interface ChatMessage {
  id: string;
  authorName: string;
  authorPhoto: string;
  text: string;
  publishedAt: string;
  isMember: boolean;
  isModerator: boolean;
  isOwner: boolean;
}

type StreamStatus = "idle" | "connecting" | "streaming" | "stopping" | "error";
type Phase = "lobby" | "studio";

function ErrorScreen({ message }: { message: string }) {
  return (
    <div style={{ minHeight: "100dvh", background: "#060610", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "system-ui, -apple-system, sans-serif" }}>
      <div style={{ textAlign: "center", color: "rgba(255,255,255,0.45)", padding: 32 }}>
        <div style={{ width: 64, height: 64, borderRadius: 18, background: "rgba(255,80,80,0.1)", border: "1px solid rgba(255,80,80,0.2)", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 16px" }}>
          <WifiOff size={28} color="rgba(255,80,80,0.6)" />
        </div>
        <p style={{ fontSize: 16, fontWeight: 700, color: "rgba(255,255,255,0.7)", marginBottom: 6 }}>Unable to join</p>
        <p style={{ fontSize: 13, color: "rgba(255,255,255,0.35)", maxWidth: 280 }}>{message}</p>
      </div>
    </div>
  );
}

function Avatar({ name }: { name: string }) {
  const initials = name.trim().split(" ").map(w => w[0]).join("").slice(0, 2).toUpperCase() || "?";
  const hue = (name.charCodeAt(0) || 0) * 37 % 360;
  return (
    <div style={{
      width: 32, height: 32, borderRadius: "50%", flexShrink: 0,
      background: `hsl(${hue},60%,40%)`,
      display: "flex", alignItems: "center", justifyContent: "center",
      fontSize: 11, fontWeight: 800, color: "#fff",
    }}>
      {initials}
    </div>
  );
}

function ChatRow({ msg }: { msg: ChatMessage }) {
  const badgeColor = msg.isOwner ? "#f59e0b" : msg.isModerator ? "#6366f1" : msg.isMember ? "#10b981" : null;
  return (
    <div style={{ display: "flex", gap: 9, padding: "8px 14px", alignItems: "flex-start" }}>
      {msg.authorPhoto ? (
        <img src={msg.authorPhoto} alt="" style={{ width: 28, height: 28, borderRadius: "50%", flexShrink: 0, marginTop: 1, border: badgeColor ? `2px solid ${badgeColor}` : "1px solid rgba(255,255,255,0.1)" }}
          onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }} />
      ) : (
        <Avatar name={msg.authorName} />
      )}
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 5, marginBottom: 2, flexWrap: "wrap" }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: badgeColor ?? "#a5b4fc", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{msg.authorName}</span>
          {badgeColor && <span style={{ fontSize: 9, background: badgeColor, color: "#fff", padding: "1px 5px", borderRadius: 4, fontWeight: 800, letterSpacing: "0.04em" }}>{msg.isOwner ? "HOST" : msg.isModerator ? "MOD" : "MBR"}</span>}
        </div>
        <p style={{ fontSize: 13, color: "rgba(255,255,255,0.82)", lineHeight: 1.5, wordBreak: "break-word", margin: 0 }}>{msg.text}</p>
      </div>
    </div>
  );
}

export default function CameraPage() {
  const token = window.location.pathname.split("/camera/")[1]?.split("/")[0] ?? "";

  const [phase, setPhase] = useState<Phase>("lobby");
  const [guestName, setGuestName] = useState("");
  const [streamStatus, setStreamStatus] = useState<StreamStatus>("idle");
  const [authDone, setAuthDone] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [micEnabled, setMicEnabled] = useState(true);
  const [videoEnabled, setVideoEnabled] = useState(true);
  const [statusMessage, setStatusMessage] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasChat, setHasChat] = useState(false);
  const [chatOpen, setChatOpen] = useState(true);

  const videoRef = useRef<HTMLVideoElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const seenIds = useRef<Set<string>>(new Set());
  const pollRef = useRef<NodeJS.Timeout | null>(null);
  const isStreamingRef = useRef(false);

  const isStreaming = streamStatus === "streaming";
  const isConnecting = streamStatus === "connecting";

  // ── WebSocket ──────────────────────────────────────────────────────────────
  const connectWs = useCallback(() => {
    if (!token) return;
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws-cam`);
    wsRef.current = ws;

    ws.onopen = () => {
      setWsConnected(true);
      ws.send(JSON.stringify({ type: "cam_auth", token }));
    };

    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data as string);
        if (msg.type === "cam_auth_ok") setAuthDone(true);
        if (msg.type === "cam_auth_fail") setAuthError(msg.message || "Invalid or expired camera link.");
        if (msg.type === "cam_error") { setStreamStatus("error"); setStatusMessage(`Error: ${msg.message}`); }
        if (msg.type === "cam_stopped") { setStreamStatus("idle"); isStreamingRef.current = false; setStatusMessage("Stream stopped."); }
      } catch {}
    };

    ws.onclose = () => {
      setWsConnected(false);
      if (isStreamingRef.current) { setStreamStatus("idle"); isStreamingRef.current = false; }
    };
    ws.onerror = () => {};
  }, [token]);

  // ── Camera permission ──────────────────────────────────────────────────────
  const startCamera = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: true,
      });
      mediaStreamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      setCameraReady(true);
    } catch (e: any) {
      setStatusMessage(`Camera denied: ${e.message}. Check browser permissions.`);
    }
  }, []);

  // ── Join room (lobby → studio) ─────────────────────────────────────────────
  const joinRoom = useCallback(async () => {
    await startCamera();
    setPhase("studio");
  }, [startCamera]);

  // ── Start streaming ────────────────────────────────────────────────────────
  const startStreaming = useCallback(async () => {
    const ws = wsRef.current;
    const stream = mediaStreamRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) { connectWs(); return; }
    if (!stream) return;

    setStreamStatus("connecting");

    const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp8,opus")
      ? "video/webm;codecs=vp8,opus"
      : MediaRecorder.isTypeSupported("video/webm;codecs=vp9,opus")
        ? "video/webm;codecs=vp9,opus"
        : "video/webm";

    try {
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 1_500_000, audioBitsPerSecond: 96_000 });
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0 && ws.readyState === WebSocket.OPEN) ws.send(e.data);
      };
      recorder.onstart = () => {
        ws.send(JSON.stringify({ type: "cam_start" }));
        setStreamStatus("streaming");
        isStreamingRef.current = true;
        setStatusMessage("");
      };
      recorder.onerror = (e: any) => {
        setStreamStatus("error");
        setStatusMessage(`Recorder error: ${e.error?.message || "Unknown"}`);
      };
      recorder.onstop = () => {
        if (isStreamingRef.current) { isStreamingRef.current = false; setStreamStatus("idle"); }
      };
      recorder.start(500);
    } catch (e: any) {
      setStreamStatus("error");
      setStatusMessage(`Failed: ${e.message}`);
    }
  }, [connectWs]);

  // ── Stop streaming ─────────────────────────────────────────────────────────
  const stopStreaming = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    const ws = wsRef.current;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "cam_stop" }));
    mediaRecorderRef.current = null;
    isStreamingRef.current = false;
    setStreamStatus("idle");
  }, []);

  // ── Toggles ────────────────────────────────────────────────────────────────
  const toggleMic = useCallback(() => {
    const stream = mediaStreamRef.current;
    if (!stream) return;
    const next = !micEnabled;
    stream.getAudioTracks().forEach((t) => { t.enabled = next; });
    setMicEnabled(next);
  }, [micEnabled]);

  const toggleVideo = useCallback(() => {
    const stream = mediaStreamRef.current;
    if (!stream) return;
    const next = !videoEnabled;
    stream.getVideoTracks().forEach((t) => { t.enabled = next; });
    setVideoEnabled(next);
  }, [videoEnabled]);

  // ── Init ───────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!token) { setAuthError("Invalid camera link."); return; }
    connectWs();
    return () => {
      stopStreaming();
      wsRef.current?.close();
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  // ── Chat polling ───────────────────────────────────────────────────────────
  const fetchChat = useCallback(async () => {
    try {
      const res = await fetch(`/api/camera/${token}/chat`);
      if (!res.ok) return;
      const data = await res.json();
      setHasChat(data.hasChat);
      if (data.messages?.length) {
        const newMsgs = (data.messages as ChatMessage[]).filter((m) => !seenIds.current.has(m.id));
        if (newMsgs.length) {
          newMsgs.forEach((m) => seenIds.current.add(m.id));
          setMessages((prev) => [...prev, ...newMsgs].slice(-200));
        }
      }
    } catch {}
  }, [token]);

  useEffect(() => {
    if (!authDone) return;
    fetchChat();
    pollRef.current = setInterval(fetchChat, 5000);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [authDone, fetchChat]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  if (authError) return <ErrorScreen message={authError} />;

  // ── LOBBY PHASE ──────────────────────────────────────────────────────────
  if (phase === "lobby") {
    return (
      <div style={{
        minHeight: "100dvh",
        background: "radial-gradient(ellipse at 30% 20%, rgba(99,102,241,0.18) 0%, transparent 55%), radial-gradient(ellipse at 70% 80%, rgba(139,92,246,0.12) 0%, transparent 50%), #060610",
        display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
        fontFamily: "system-ui, -apple-system, sans-serif", padding: 24,
      }}>
        {/* Logo */}
        <div style={{ marginBottom: 32, textAlign: "center" }}>
          <div style={{
            width: 64, height: 64, borderRadius: 20, margin: "0 auto 14px",
            background: "linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%)",
            display: "flex", alignItems: "center", justifyContent: "center",
            boxShadow: "0 8px 32px rgba(99,102,241,0.45)",
          }}>
            <Video size={30} color="#fff" />
          </div>
          <h1 style={{ fontSize: 22, fontWeight: 800, color: "#fff", margin: "0 0 4px", letterSpacing: "-0.3px" }}>BintuNet Live Studio</h1>
          <p style={{ fontSize: 14, color: "rgba(255,255,255,0.45)", margin: 0 }}>Guest camera room</p>
        </div>

        {/* Card */}
        <div style={{
          width: "100%", maxWidth: 400, borderRadius: 20,
          background: "rgba(255,255,255,0.04)",
          border: "1px solid rgba(255,255,255,0.09)",
          backdropFilter: "blur(24px)",
          boxShadow: "0 24px 80px rgba(0,0,0,0.5)",
          padding: 28,
        }}>
          <h2 style={{ fontSize: 16, fontWeight: 700, color: "#fff", margin: "0 0 6px" }}>Ready to go live?</h2>
          <p style={{ fontSize: 13, color: "rgba(255,255,255,0.45)", margin: "0 0 22px", lineHeight: 1.5 }}>
            Your camera and mic will stream directly to the broadcast. The host controls where it goes.
          </p>

          {/* Name input */}
          <label style={{ fontSize: 12, fontWeight: 600, color: "rgba(255,255,255,0.5)", letterSpacing: "0.04em", display: "block", marginBottom: 6 }}>
            YOUR NAME (optional)
          </label>
          <input
            type="text"
            value={guestName}
            onChange={(e) => setGuestName(e.target.value)}
            placeholder="e.g. Jane Smith"
            maxLength={48}
            style={{
              width: "100%", boxSizing: "border-box",
              padding: "11px 14px", borderRadius: 12, fontSize: 14,
              background: "rgba(255,255,255,0.06)",
              border: "1px solid rgba(255,255,255,0.12)",
              color: "#fff", outline: "none", marginBottom: 18,
              fontFamily: "inherit",
            }}
          />

          {/* Status / connection */}
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 22 }}>
            <div style={{
              display: "flex", alignItems: "center", gap: 5, padding: "5px 10px", borderRadius: 999,
              background: wsConnected ? "rgba(16,185,129,0.12)" : "rgba(255,255,255,0.05)",
              border: `1px solid ${wsConnected ? "rgba(16,185,129,0.25)" : "rgba(255,255,255,0.1)"}`,
            }}>
              {wsConnected
                ? <Wifi size={11} color="#10b981" />
                : <WifiOff size={11} color="rgba(255,255,255,0.3)" />}
              <span style={{ fontSize: 11, fontWeight: 700, color: wsConnected ? "#6ee7b7" : "rgba(255,255,255,0.35)" }}>
                {wsConnected ? (authDone ? "Room ready" : "Authenticating…") : "Connecting…"}
              </span>
            </div>
          </div>

          {/* Join button */}
          <button
            onClick={joinRoom}
            disabled={!wsConnected || !authDone}
            style={{
              width: "100%", padding: "13px 0", borderRadius: 14, fontSize: 15, fontWeight: 800,
              cursor: wsConnected && authDone ? "pointer" : "not-allowed",
              background: wsConnected && authDone
                ? "linear-gradient(135deg, #6366f1, #8b5cf6)"
                : "rgba(255,255,255,0.06)",
              border: "none", color: wsConnected && authDone ? "#fff" : "rgba(255,255,255,0.25)",
              boxShadow: wsConnected && authDone ? "0 6px 24px rgba(99,102,241,0.45)" : "none",
              transition: "all 0.2s ease", letterSpacing: "0.01em",
            }}
          >
            {wsConnected && authDone ? "Enable Camera & Join" : "Connecting to room…"}
          </button>

          <p style={{ fontSize: 11, color: "rgba(255,255,255,0.28)", textAlign: "center", marginTop: 14, lineHeight: 1.5 }}>
            Your browser will ask for camera and microphone permission
          </p>
        </div>
      </div>
    );
  }

  // ── STUDIO PHASE ──────────────────────────────────────────────────────────
  const canStream = cameraReady && wsConnected && authDone && !isConnecting;

  return (
    <div style={{
      minHeight: "100dvh",
      background: "#060610",
      display: "flex", flexDirection: "column",
      fontFamily: "system-ui, -apple-system, sans-serif",
      color: "#fff",
    }}>
      {/* ── Top bar ── */}
      <header style={{
        padding: "10px 16px",
        display: "flex", alignItems: "center", justifyContent: "space-between",
        borderBottom: "1px solid rgba(255,255,255,0.07)",
        background: "rgba(6,6,16,0.9)",
        backdropFilter: "blur(16px)",
        position: "sticky", top: 0, zIndex: 30,
        gap: 12,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{
            width: 30, height: 30, borderRadius: 9,
            background: "linear-gradient(135deg, #6366f1, #8b5cf6)",
            display: "flex", alignItems: "center", justifyContent: "center",
          }}>
            <Video size={15} color="#fff" />
          </div>
          <div>
            <div style={{ fontSize: 13, fontWeight: 800, lineHeight: 1 }}>BintuNet Studio</div>
            {guestName && <div style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", marginTop: 2 }}>{guestName}</div>}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {/* Connection pill */}
          <div style={{
            display: "flex", alignItems: "center", gap: 4, padding: "4px 9px", borderRadius: 999,
            background: wsConnected ? "rgba(16,185,129,0.12)" : "rgba(255,80,80,0.12)",
            border: `1px solid ${wsConnected ? "rgba(16,185,129,0.25)" : "rgba(255,80,80,0.25)"}`,
          }}>
            {wsConnected
              ? <Wifi size={10} color="#10b981" />
              : <WifiOff size={10} color="#f87171" />}
            <span style={{ fontSize: 10, fontWeight: 700, color: wsConnected ? "#6ee7b7" : "#f87171" }}>
              {wsConnected ? "Live" : "Offline"}
            </span>
          </div>
          {/* LIVE badge */}
          {isStreaming && (
            <div style={{
              display: "flex", alignItems: "center", gap: 4, padding: "4px 9px",
              borderRadius: 999, background: "rgba(229,62,62,0.18)",
              border: "1px solid rgba(229,62,62,0.4)",
            }}>
              <div style={{ width: 6, height: 6, borderRadius: "50%", background: "#e53e3e", animation: "pulse 1s infinite" }} />
              <span style={{ fontSize: 10, fontWeight: 800, color: "#fc8181", letterSpacing: "0.05em" }}>ON AIR</span>
            </div>
          )}
          {/* Chat toggle (mobile) */}
          {hasChat && (
            <button
              onClick={() => setChatOpen((v) => !v)}
              style={{
                width: 32, height: 32, borderRadius: 9,
                background: chatOpen ? "rgba(99,102,241,0.2)" : "rgba(255,255,255,0.06)",
                border: `1px solid ${chatOpen ? "rgba(99,102,241,0.35)" : "rgba(255,255,255,0.1)"}`,
                color: chatOpen ? "#a5b4fc" : "rgba(255,255,255,0.4)",
                cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center",
              }}
              title="Toggle chat"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
            </button>
          )}
        </div>
      </header>

      {/* ── Main content ── */}
      <div style={{
        flex: 1, display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}>
        {/* Split: camera + chat */}
        <div style={{
          flex: 1, display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}>
          {/* Camera panel */}
          <div style={{
            position: "relative",
            width: "100%",
            maxWidth: 520,
            margin: "0 auto",
            aspectRatio: "9/16",
            maxHeight: hasChat && chatOpen ? "45dvh" : "70dvh",
            background: "#111", overflow: "hidden",
            borderRadius: "0 0 16px 16px",
            flexShrink: 0,
          }}>
            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              style={{
                width: "100%", height: "100%", objectFit: "cover",
                display: cameraReady ? "block" : "none",
                transform: "scaleX(-1)",
              }}
            />

            {/* Camera not ready */}
            {!cameraReady && (
              <div style={{
                position: "absolute", inset: 0,
                background: "linear-gradient(135deg, #0f0f1e, #1a1a2e)",
                display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14,
              }}>
                <div style={{
                  width: 64, height: 64, borderRadius: 18,
                  background: "rgba(99,102,241,0.1)", border: "1px solid rgba(99,102,241,0.2)",
                  display: "flex", alignItems: "center", justifyContent: "center",
                }}>
                  <Video size={30} color="#6366f1" />
                </div>
                <p style={{ fontSize: 13, color: "rgba(255,255,255,0.4)", textAlign: "center", padding: "0 24px" }}>
                  Allow camera access in your browser, then tap Enable Camera
                </p>
                <button
                  onClick={startCamera}
                  style={{
                    padding: "11px 24px", borderRadius: 12, fontSize: 14, fontWeight: 700,
                    background: "linear-gradient(135deg, #6366f1, #8b5cf6)",
                    border: "none", color: "#fff", cursor: "pointer",
                    boxShadow: "0 4px 16px rgba(99,102,241,0.4)",
                  }}
                >
                  Enable Camera
                </button>
              </div>
            )}

            {/* Video-off overlay */}
            {cameraReady && !videoEnabled && (
              <div style={{
                position: "absolute", inset: 0, background: "#0f0f1e",
                display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10,
              }}>
                {guestName ? <Avatar name={guestName} /> : null}
                <VideoOff size={32} color="rgba(255,255,255,0.25)" />
                <p style={{ fontSize: 12, color: "rgba(255,255,255,0.3)" }}>Camera off</p>
              </div>
            )}

            {/* Streaming badge */}
            {isStreaming && (
              <div style={{
                position: "absolute", top: 12, left: 12,
                display: "flex", alignItems: "center", gap: 5, padding: "5px 11px",
                borderRadius: 999, background: "rgba(220,38,38,0.85)", backdropFilter: "blur(8px)",
              }}>
                <div style={{ width: 7, height: 7, borderRadius: "50%", background: "#fff", animation: "pulse 0.9s infinite" }} />
                <span style={{ fontSize: 11, fontWeight: 800 }}>LIVE</span>
              </div>
            )}

            {/* Name badge */}
            {guestName && (
              <div style={{
                position: "absolute", bottom: 12, left: 12,
                padding: "4px 10px", borderRadius: 8,
                background: "rgba(0,0,0,0.6)", backdropFilter: "blur(8px)",
                fontSize: 12, fontWeight: 700,
              }}>
                {guestName}
              </div>
            )}

            {/* Mic-off indicator */}
            {cameraReady && !micEnabled && (
              <div style={{
                position: "absolute", bottom: 12, right: 12,
                width: 32, height: 32, borderRadius: "50%",
                background: "rgba(229,62,62,0.85)", backdropFilter: "blur(6px)",
                display: "flex", alignItems: "center", justifyContent: "center",
              }}>
                <MicOff size={15} color="#fff" />
              </div>
            )}
          </div>

          {/* ── Live Chat ── */}
          {hasChat && chatOpen && (
            <div style={{
              flex: 1, display: "flex", flexDirection: "column",
              maxWidth: 520, width: "100%", margin: "0 auto",
              minHeight: 0,
              borderTop: "1px solid rgba(255,255,255,0.07)",
            }}>
              <div style={{
                padding: "8px 14px 6px",
                fontSize: 11, fontWeight: 700, letterSpacing: "0.06em",
                color: "rgba(255,255,255,0.35)", textTransform: "uppercase",
                display: "flex", alignItems: "center", gap: 6, flexShrink: 0,
              }}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
                Live Chat
                <span style={{ marginLeft: "auto", color: "rgba(16,185,129,0.7)", fontSize: 9 }}>● LIVE</span>
              </div>
              <div style={{ flex: 1, overflowY: "auto", minHeight: 0 }}>
                {messages.length === 0 ? (
                  <div style={{ padding: "28px 16px", textAlign: "center", color: "rgba(255,255,255,0.25)", fontSize: 13 }}>
                    Chat messages will appear here…
                  </div>
                ) : (
                  messages.map((msg) => <ChatRow key={msg.id} msg={msg} />)
                )}
                <div ref={chatEndRef} />
              </div>
            </div>
          )}

          {/* If chat is off, show empty-state hint */}
          {!hasChat && (
            <div style={{ maxWidth: 520, width: "100%", margin: "0 auto", padding: "12px 16px" }}>
              <div style={{
                padding: "10px 14px", borderRadius: 10, fontSize: 12, lineHeight: 1.6,
                background: "rgba(99,102,241,0.06)", border: "1px solid rgba(99,102,241,0.15)",
                color: "rgba(255,255,255,0.35)", textAlign: "center",
              }}>
                {isStreaming
                  ? "You are streaming live to the broadcast."
                  : "Your camera & mic stream directly to the broadcast once you press Go Live."}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── Controls bar (fixed bottom) ── */}
      <div style={{
        position: "sticky", bottom: 0,
        background: "rgba(6,6,16,0.95)",
        backdropFilter: "blur(20px)",
        borderTop: "1px solid rgba(255,255,255,0.07)",
        padding: "12px 16px 16px",
      }}>
        {/* Status line */}
        {statusMessage && (
          <div style={{
            maxWidth: 520, margin: "0 auto 10px",
            padding: "7px 12px", borderRadius: 8, fontSize: 12,
            background: streamStatus === "error" ? "rgba(239,68,68,0.1)" : "rgba(255,255,255,0.04)",
            border: `1px solid ${streamStatus === "error" ? "rgba(239,68,68,0.2)" : "rgba(255,255,255,0.08)"}`,
            color: streamStatus === "error" ? "#f87171" : "rgba(255,255,255,0.45)",
          }}>
            {statusMessage}
          </div>
        )}

        <div style={{ maxWidth: 520, margin: "0 auto", display: "flex", gap: 10, alignItems: "center" }}>
          {/* Mic */}
          <button
            onClick={toggleMic}
            disabled={!cameraReady}
            title={micEnabled ? "Mute mic" : "Unmute mic"}
            style={{
              width: 48, height: 48, borderRadius: 13, flexShrink: 0, cursor: cameraReady ? "pointer" : "not-allowed",
              border: `1px solid ${micEnabled ? "rgba(99,102,241,0.4)" : "rgba(239,68,68,0.35)"}`,
              background: micEnabled ? "rgba(99,102,241,0.15)" : "rgba(239,68,68,0.12)",
              color: micEnabled ? "#a5b4fc" : "#f87171",
              display: "flex", alignItems: "center", justifyContent: "center", transition: "all 0.18s",
            }}
          >
            {micEnabled ? <Mic size={19} /> : <MicOff size={19} />}
          </button>

          {/* Camera */}
          <button
            onClick={toggleVideo}
            disabled={!cameraReady}
            title={videoEnabled ? "Turn off camera" : "Turn on camera"}
            style={{
              width: 48, height: 48, borderRadius: 13, flexShrink: 0, cursor: cameraReady ? "pointer" : "not-allowed",
              border: `1px solid ${videoEnabled ? "rgba(99,102,241,0.4)" : "rgba(239,68,68,0.35)"}`,
              background: videoEnabled ? "rgba(99,102,241,0.15)" : "rgba(239,68,68,0.12)",
              color: videoEnabled ? "#a5b4fc" : "#f87171",
              display: "flex", alignItems: "center", justifyContent: "center", transition: "all 0.18s",
            }}
          >
            {videoEnabled ? <Video size={19} /> : <VideoOff size={19} />}
          </button>

          {/* Go Live / Stop */}
          {!isStreaming ? (
            <button
              onClick={startStreaming}
              disabled={!canStream}
              style={{
                flex: 1, height: 48, borderRadius: 13, fontSize: 15, fontWeight: 800,
                cursor: canStream ? "pointer" : "not-allowed",
                background: canStream
                  ? "linear-gradient(135deg, #dc2626, #b91c1c)"
                  : "rgba(255,255,255,0.06)",
                border: "none",
                color: canStream ? "#fff" : "rgba(255,255,255,0.25)",
                boxShadow: canStream ? "0 4px 20px rgba(220,38,38,0.4)" : "none",
                transition: "all 0.2s ease", letterSpacing: "0.01em",
              }}
            >
              {isConnecting ? "Connecting…" : !cameraReady ? "Enable Camera First" : "▶  Go Live"}
            </button>
          ) : (
            <button
              onClick={stopStreaming}
              style={{
                flex: 1, height: 48, borderRadius: 13, fontSize: 15, fontWeight: 800,
                cursor: "pointer",
                background: "rgba(220,38,38,0.15)",
                border: "1px solid rgba(220,38,38,0.35)",
                color: "#f87171", transition: "all 0.2s ease",
              }}
            >
              ■  Stop Streaming
            </button>
          )}
        </div>
      </div>

      <style>{`
        @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.3} }
        * { -webkit-tap-highlight-color: transparent; box-sizing: border-box; }
        input:focus { outline: none; border-color: rgba(99,102,241,0.5) !important; }
        ::-webkit-scrollbar { width: 3px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.1); border-radius: 3px; }
      `}</style>
    </div>
  );
}
