import { useState, useRef, useCallback, useEffect } from "react";
import { X, Minus, Maximize2, Minimize2, Youtube, MessageSquare, GripVertical, Move } from "lucide-react";
import { Button } from "@/components/ui/button";

interface YoutubePanelProps {
  url: string;
  label?: string;
  onClose: () => void;
}

function extractVideoId(raw: string): string | null {
  if (!raw) return null;
  const s = raw.trim();
  const stdMatch = s.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
  if (stdMatch) return stdMatch[1];
  const shortMatch = s.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
  if (shortMatch) return shortMatch[1];
  const liveMatch = s.match(/\/live\/([a-zA-Z0-9_-]{11})/);
  if (liveMatch) return liveMatch[1];
  const embedMatch = s.match(/\/embed\/([a-zA-Z0-9_-]{11})/);
  if (embedMatch) return embedMatch[1];
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  return null;
}

const MIN_W = 320;
const MIN_H = 280;
const DEFAULT_W = 460;
const DEFAULT_H = 560;

export function YoutubePanel({ url, label, onClose }: YoutubePanelProps) {
  const videoId = extractVideoId(url);
  const [tab, setTab] = useState<"video" | "chat">("video");
  const [minimized, setMinimized] = useState(false);
  const [pos, setPos] = useState(() => {
    const x = Math.max(0, window.innerWidth - DEFAULT_W - 24);
    const y = 72;
    return { x, y };
  });
  const [size, setSize] = useState({ w: DEFAULT_W, h: DEFAULT_H });

  const panelRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<{ mx: number; my: number; px: number; py: number } | null>(null);
  const resizeStartRef = useRef<{ mx: number; my: number; pw: number; ph: number } | null>(null);

  const onDragMouseDown = useCallback((e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    dragStartRef.current = { mx: e.clientX, my: e.clientY, px: pos.x, py: pos.y };
  }, [pos]);

  const onResizeMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    resizeStartRef.current = { mx: e.clientX, my: e.clientY, pw: size.w, ph: size.h };
  }, [size]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (dragStartRef.current) {
        const dx = e.clientX - dragStartRef.current.mx;
        const dy = e.clientY - dragStartRef.current.my;
        const nx = Math.max(0, Math.min(window.innerWidth - size.w, dragStartRef.current.px + dx));
        const ny = Math.max(0, Math.min(window.innerHeight - 48, dragStartRef.current.py + dy));
        setPos({ x: nx, y: ny });
      }
      if (resizeStartRef.current) {
        const dx = e.clientX - resizeStartRef.current.mx;
        const dy = e.clientY - resizeStartRef.current.my;
        setSize({
          w: Math.max(MIN_W, resizeStartRef.current.pw + dx),
          h: Math.max(MIN_H, resizeStartRef.current.ph + dy),
        });
      }
    };
    const onUp = () => {
      dragStartRef.current = null;
      resizeStartRef.current = null;
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    return () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
  }, [size.w]);

  const embedDomain = typeof window !== "undefined" ? window.location.hostname : "localhost";
  const videoSrc = videoId
    ? `https://www.youtube.com/embed/${videoId}?autoplay=1&rel=0`
    : null;
  const chatSrc = videoId
    ? `https://www.youtube.com/live_chat?v=${videoId}&embed_domain=${embedDomain}`
    : null;

  return (
    <div
      ref={panelRef}
      style={{
        position: "fixed",
        left: pos.x,
        top: pos.y,
        width: size.w,
        zIndex: 9000,
        userSelect: "none",
        display: "flex",
        flexDirection: "column",
        borderRadius: 12,
        overflow: "hidden",
        boxShadow: "0 8px 40px rgba(0,0,0,0.55), 0 2px 8px rgba(0,0,0,0.3)",
        border: "1px solid rgba(255,255,255,0.10)",
        background: "hsl(var(--card))",
      }}
      data-testid="youtube-panel"
    >
      {/* Title bar — drag handle */}
      <div
        onMouseDown={onDragMouseDown}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "8px 10px",
          cursor: dragStartRef.current ? "grabbing" : "grab",
          background: "hsl(var(--card))",
          borderBottom: minimized ? "none" : "1px solid rgba(255,255,255,0.07)",
          flexShrink: 0,
        }}
      >
        <Move style={{ width: 14, height: 14, opacity: 0.35, flexShrink: 0 }} />
        <Youtube style={{ width: 16, height: 16, color: "#ff0000", flexShrink: 0 }} />
        <span style={{ fontSize: 13, fontWeight: 600, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", opacity: 0.9 }}>
          {label ? label : "YouTube Monitor"}
        </span>

        {/* Tab switcher */}
        {!minimized && (
          <div
            style={{
              display: "flex",
              background: "rgba(255,255,255,0.06)",
              borderRadius: 6,
              padding: 2,
              gap: 1,
            }}
          >
            <button
              onClick={(e) => { e.stopPropagation(); setTab("video"); }}
              style={{
                fontSize: 11,
                fontWeight: 600,
                padding: "2px 8px",
                borderRadius: 4,
                border: "none",
                cursor: "pointer",
                background: tab === "video" ? "rgba(255,255,255,0.15)" : "transparent",
                color: tab === "video" ? "white" : "rgba(255,255,255,0.45)",
                transition: "all 0.15s",
              }}
            >
              Video
            </button>
            <button
              onClick={(e) => { e.stopPropagation(); setTab("chat"); }}
              style={{
                fontSize: 11,
                fontWeight: 600,
                padding: "2px 8px",
                borderRadius: 4,
                border: "none",
                cursor: "pointer",
                background: tab === "chat" ? "rgba(255,255,255,0.15)" : "transparent",
                color: tab === "chat" ? "white" : "rgba(255,255,255,0.45)",
                transition: "all 0.15s",
              }}
            >
              Chat
            </button>
          </div>
        )}

        <button
          onClick={() => setMinimized((v) => !v)}
          title={minimized ? "Expand" : "Minimise"}
          style={{
            width: 24,
            height: 24,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 5,
            border: "none",
            cursor: "pointer",
            background: "transparent",
            color: "rgba(255,255,255,0.5)",
          }}
          onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(255,255,255,0.1)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
        >
          {minimized ? <Maximize2 style={{ width: 12, height: 12 }} /> : <Minimize2 style={{ width: 12, height: 12 }} />}
        </button>
        <button
          onClick={onClose}
          title="Close"
          style={{
            width: 24,
            height: 24,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 5,
            border: "none",
            cursor: "pointer",
            background: "transparent",
            color: "rgba(255,255,255,0.5)",
          }}
          onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(220,38,38,0.35)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
        >
          <X style={{ width: 12, height: 12 }} />
        </button>
      </div>

      {/* Body */}
      {!minimized && (
        <div style={{ position: "relative", flex: 1 }}>
          {!videoId ? (
            <div
              style={{
                height: size.h - 40,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 10,
                padding: 24,
                textAlign: "center",
                color: "rgba(255,255,255,0.4)",
              }}
            >
              <Youtube style={{ width: 40, height: 40, opacity: 0.25 }} />
              <p style={{ fontSize: 13, lineHeight: 1.5 }}>
                No valid YouTube URL.<br />
                Set a YouTube source URL on the stream card.
              </p>
            </div>
          ) : (
            <>
              {/* Video iframe */}
              <div style={{ display: tab === "video" ? "block" : "none" }}>
                <iframe
                  key={`video-${videoId}`}
                  src={videoSrc!}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                  style={{
                    width: "100%",
                    height: size.h - 40,
                    border: "none",
                    display: "block",
                    background: "#000",
                  }}
                  title="YouTube live video"
                />
              </div>

              {/* Chat iframe */}
              <div style={{ display: tab === "chat" ? "block" : "none" }}>
                <iframe
                  key={`chat-${videoId}`}
                  src={chatSrc!}
                  style={{
                    width: "100%",
                    height: size.h - 40,
                    border: "none",
                    display: "block",
                    background: "#0f0f0f",
                    colorScheme: "dark",
                  }}
                  title="YouTube live chat"
                />
              </div>
            </>
          )}

          {/* Resize handle */}
          <div
            onMouseDown={onResizeMouseDown}
            title="Resize"
            style={{
              position: "absolute",
              bottom: 0,
              right: 0,
              width: 20,
              height: 20,
              cursor: "nwse-resize",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              zIndex: 10,
            }}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" style={{ opacity: 0.4 }}>
              <path d="M9 1L1 9M9 5L5 9M9 9" stroke="white" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </div>
        </div>
      )}
    </div>
  );
}
