import { useState, useRef, useEffect, useCallback } from "react";
import {
  Bot, X, Send, Sparkles, ChevronDown, Clock, CheckCircle2,
  AlertCircle, Radio, Square, RotateCcw, Trash2, Zap, Loader2,
} from "lucide-react";
import type { StreamConfig } from "@/types/schema";

// ─── Types ──────────────────────────────────────────────────────────────────

interface Message {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: Date;
  error?: boolean;
}

interface ScheduledAction {
  id: string;
  description: string;
  executeAt: number;
  execute: () => Promise<void>;
}

export interface AIAssistantProps {
  streams: StreamConfig[];
  onRefreshStreams: () => void;
}

// ─── Quick actions ───────────────────────────────────────────────────────────

const QUICK_ACTIONS = [
  { label: "📡 Status", command: "status" },
  { label: "🟢 Start all", command: "start all streams" },
  { label: "⏸️ Break 5 min", command: "break in 5 minutes" },
  { label: "⏹ Stop break", command: "stop break" },
  { label: "📰 News on", command: "show news 🔴 LIVE NOW" },
  { label: "🎙 Guest", command: "show guest Special Guest" },
  { label: "⚪ Stop all", command: "stop all streams" },
  { label: "❓ Help", command: "help" },
];

// ─── Tiny markdown renderer ───────────────────────────────────────────────────

function renderContent(text: string) {
  return text.split("\n").map((line, li) => {
    const parts: React.ReactNode[] = [];
    let remaining = line;
    let key = 0;
    while (remaining.length > 0) {
      const boldIdx = remaining.indexOf("**");
      if (boldIdx === -1) { parts.push(<span key={key++}>{remaining}</span>); break; }
      if (boldIdx > 0) parts.push(<span key={key++}>{remaining.slice(0, boldIdx)}</span>);
      const endBold = remaining.indexOf("**", boldIdx + 2);
      if (endBold === -1) { parts.push(<span key={key++}>{remaining.slice(boldIdx)}</span>); break; }
      parts.push(<strong key={key++} style={{ color: "#fff", fontWeight: 700 }}>{remaining.slice(boldIdx + 2, endBold)}</strong>);
      remaining = remaining.slice(endBold + 2);
    }
    return (
      <span key={li} style={{ display: "block", marginBottom: li < text.split("\n").length - 1 ? 2 : 0 }}>
        {parts.length ? parts : <>&nbsp;</>}
      </span>
    );
  });
}

// ─── Countdown display ───────────────────────────────────────────────────────

function useCountdowns(scheduled: ScheduledAction[]) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!scheduled.length) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [scheduled.length]);
  return scheduled.map(a => ({
    ...a,
    remaining: Math.max(0, Math.ceil((a.executeAt - now) / 1000)),
  }));
}

// ─── Main component ──────────────────────────────────────────────────────────

export function AIAssistant({ streams, onRefreshStreams }: AIAssistantProps) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([
    {
      id: "welcome",
      role: "assistant",
      content: `🎙 **BintuNet AI — Stream Control**\n\nFully connected to your dashboard. No external APIs.\n\n**I can:**\n• Start / stop / restart streams\n• Schedule breaks & countdowns\n• Control overlays (news, ads, guest tags, QR)\n• Show subscriber count, stats bar, chat burn-in\n\nTap a quick action or type a command.`,
      timestamp: new Date(),
    },
  ]);
  const [input, setInput] = useState("");
  const [thinking, setThinking] = useState(false);
  const [scheduled, setScheduled] = useState<ScheduledAction[]>([]);
  const scheduledRef = useRef<ScheduledAction[]>([]);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const countdowns = useCountdowns(scheduled);

  useEffect(() => { scheduledRef.current = scheduled; }, [scheduled]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, thinking]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 120);
  }, [open]);

  // Tick scheduled actions
  useEffect(() => {
    const t = setInterval(async () => {
      const now = Date.now();
      const due = scheduledRef.current.filter((a) => a.executeAt <= now);
      if (!due.length) return;
      for (const action of due) {
        addMessage("system", `⏰ Executing: ${action.description}`);
        try {
          await action.execute();
          addMessage("assistant", `✅ Scheduled action complete: ${action.description}`);
        } catch (e: any) {
          addMessage("assistant", `❌ Scheduled action failed: ${e.message}`, true);
        }
      }
      setScheduled((prev) => prev.filter((a) => a.executeAt > now));
    }, 1000);
    return () => clearInterval(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addMessage = useCallback((role: Message["role"], content: string, error = false) => {
    setMessages((prev) => [
      ...prev,
      { id: crypto.randomUUID(), role, content, timestamp: new Date(), error },
    ]);
  }, []);

  // ─── API helper ───────────────────────────────────────────────────────────

  const apiFetch = async (method: string, path: string, body?: object): Promise<any> => {
    const res = await fetch(path, {
      method,
      credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || err.message || `Server returned ${res.status}`);
    }
    return res.json().catch(() => ({}));
  };

  // ─── Stream helpers ───────────────────────────────────────────────────────

  const getStreamByRef = (ref: string, list: StreamConfig[]): StreamConfig | null => {
    const num = parseInt(ref);
    if (!isNaN(num) && num >= 1 && num <= list.length) return list[num - 1];
    const lower = ref.replace(/^@/, "").toLowerCase();
    return (
      list.find(
        (s) =>
          s.tiktokUsername?.toLowerCase().includes(lower) ||
          s.youtubeSourceUrl?.toLowerCase().includes(lower)
      ) ?? null
    );
  };

  const streamLabel = (s: StreamConfig, idx: number) => {
    if (s.sourceType === "tiktok" && s.tiktokUsername) return `Stream ${idx + 1} (TikTok @${s.tiktokUsername})`;
    if (s.sourceType === "youtube") return `Stream ${idx + 1} (YouTube)`;
    if (s.sourceType === "camera") return `Stream ${idx + 1} (Camera)`;
    if (s.sourceType === "xspace") return `Stream ${idx + 1} (X Space)`;
    return `Stream ${idx + 1}`;
  };

  const statusEmoji = (s: StreamConfig["status"]) =>
    ({ streaming: "🟢", idle: "⚪", error: "🔴", reconnecting: "🟡" }[s] ?? "⚪");

  // ─── Command processor ────────────────────────────────────────────────────

  const processCommand = async (raw: string, currentStreams: StreamConfig[]): Promise<string> => {
    const lower = raw.toLowerCase().trim();

    // ── HELP ────────────────────────────────────────────────────────────────
    if (/^help/.test(lower)) {
      return `📋 **Stream Control**
• \`start stream [1 / all]\` — Go live
• \`stop stream [1 / all]\` — End stream
• \`restart stream 1\` — Restart FFmpeg
• \`mute / unmute stream 1\`
• \`add stream tiktok @user\` — New TikTok stream
• \`add stream youtube [url]\` — New YouTube stream
• \`delete stream 1\`

**Overlays**
• \`show news [text]\` / \`hide news\`
• \`show ad [text]\` / \`hide ad\`
• \`show guest [Name] as [Title]\` / \`hide guest\`
• \`show stats\` / \`hide stats\`
• \`show subs\` / \`hide subs\`
• \`show chat\` / \`hide chat\`
• \`show qr [url]\` / \`hide qr\`
• \`start break\` / \`stop break\`

**Scheduling**
• \`break in [N] minutes\`
• \`start stream [N] in [M] minutes\`
• \`cancel scheduled\`

**Info** — \`status\` · \`list streams\``;
    }

    // ── STATUS ──────────────────────────────────────────────────────────────
    if (/^status|^show status|^status report/.test(lower)) {
      const bcast = await apiFetch("GET", "/api/broadcast").catch(() => null);
      if (currentStreams.length === 0) {
        return `📊 **Status Report**\n\nNo streams configured.\n\n${bcast?.newsActive ? `📰 News: "${bcast.newsText}"` : ""}${bcast?.adActive ? `\n📢 Ad: "${bcast.adText}"` : ""}`;
      }
      const streamLines = currentStreams.map((s, i) =>
        `${statusEmoji(s.status)} **${streamLabel(s, i)}** — ${s.status}`
      );
      const overlayLines: string[] = [];
      if (bcast?.newsActive) overlayLines.push(`📰 News ticker: "${bcast.newsText}"`);
      if (bcast?.adActive) overlayLines.push(`📢 Ad banner: "${bcast.adText}"`);
      if (bcast?.breakActive) overlayLines.push(`⏸️ Break overlay: active`);
      return `📊 **Status Report**\n\n${streamLines.join("\n")}${overlayLines.length ? "\n\n**Overlays**\n" + overlayLines.join("\n") : ""}${scheduled.length ? `\n\n**Scheduled (${scheduled.length})**\n` + scheduled.map((a) => `⏰ ${a.description}`).join("\n") : ""}`;
    }

    // ── LIST STREAMS ─────────────────────────────────────────────────────────
    if (/^list streams|^show streams|^streams$/.test(lower)) {
      if (currentStreams.length === 0) return "No streams configured yet.\n\nTry: `add stream tiktok @username`";
      const lines = currentStreams.map((s, i) => {
        const yk = s.youtubeStreamKey ? `· YouTube key: ${s.youtubeStreamKey.slice(0, 8)}…` : "";
        const fb = s.facebookRtmpUrl ? "· Facebook ✓" : "";
        return `${statusEmoji(s.status)} **${streamLabel(s, i)}**\n   ${s.status} ${yk} ${fb}`.trim();
      });
      return `📡 **${currentStreams.length} Stream${currentStreams.length !== 1 ? "s" : ""}**\n\n${lines.join("\n\n")}`;
    }

    // ── ADD STREAM ───────────────────────────────────────────────────────────
    if (/add\s+(?:a\s+)?(?:new\s+)?stream|create\s+(?:a\s+)?stream|new\s+stream/.test(lower)) {
      let sourceType: StreamConfig["sourceType"] = "tiktok";
      const extraData: Partial<StreamConfig> = {};
      let description = "";

      const srcMatch = raw.match(/\b(tiktok|youtube|yt|camera|cam|xspace|x\s+space)\b/i);
      const src = srcMatch?.[1]?.toLowerCase().replace(/\s+/, "") ?? "tiktok";

      if (src === "youtube" || src === "yt") {
        sourceType = "youtube";
        const urlMatch = raw.match(/https?:\/\/\S+/);
        if (urlMatch) { extraData.youtubeSourceUrl = urlMatch[0]; description = `YouTube — ${urlMatch[0]}`; }
        else description = "YouTube source (set URL in stream card)";
      } else if (src === "camera" || src === "cam") {
        sourceType = "camera";
        const rtspMatch = raw.match(/rtsp:\/\/\S+/i);
        if (rtspMatch) { extraData.cameraDevice = rtspMatch[0]; description = `Camera RTSP: ${rtspMatch[0]}`; }
        else description = "Camera (/dev/video0)";
      } else if (src === "xspace") {
        sourceType = "xspace";
        description = "X Space (set URL in stream card)";
      } else {
        sourceType = "tiktok";
        const usernameMatch = raw.match(/@([A-Za-z0-9_.]+)/);
        if (usernameMatch) {
          extraData.tiktokUsername = usernameMatch[1];
          description = `TikTok @${usernameMatch[1]}`;
        } else description = "TikTok (set username in stream card)";
      }

      const ytKeyMatch = raw.match(/(?:youtube|yt)\s+key[:\s]+([A-Za-z0-9\-_]+)/i) ??
                         raw.match(/key[:\s]+([A-Za-z0-9\-_]{8,})/i);
      if (ytKeyMatch) { extraData.youtubeStreamKey = ytKeyMatch[1]; }

      const fbMatch = raw.match(/(?:facebook|fb)\s+(?:rtmp\s+)?(rtmp:\/\/\S+)/i);
      if (fbMatch) { extraData.facebookRtmpUrl = fbMatch[1]; }

      const newStream = await apiFetch("POST", "/api/streams", {
        sourceType,
        tiktokUsername: extraData.tiktokUsername ?? "",
        youtubeSourceUrl: extraData.youtubeSourceUrl ?? "",
        cameraDevice: extraData.cameraDevice ?? "/dev/video0",
        xspaceUrl: "",
        uploadedVideoPath: "",
        uploadedVideoLoop: false,
        youtubeStreamKey: extraData.youtubeStreamKey ?? "",
        facebookRtmpUrl: extraData.facebookRtmpUrl ?? "",
        tiktokStreamKey: "",
        youtubeChannelId: "",
        ratio: "mobile",
        quality: "best",
        fps: "30",
        muted: false,
        autoRestart: false,
      });

      onRefreshStreams();

      const andStart = /\band\s+start\b|\bthen\s+start\b|\bstart\s+it\b/.test(lower);
      if (andStart) {
        await apiFetch("POST", `/api/streams/${newStream.id}/start`);
        onRefreshStreams();
        return `✅ **Stream created and started!**\n\n📡 Source: ${description}${extraData.youtubeStreamKey ? "\n🔑 YouTube key: configured ✓" : ""}${extraData.facebookRtmpUrl ? "\n📘 Facebook RTMP: configured ✓" : ""}\n\nFFmpeg is now live. Check the stream card for logs.`;
      }
      return `✅ **Stream created!**\n\n📡 Source: ${description}${extraData.youtubeStreamKey ? "\n🔑 YouTube key: configured ✓" : ""}${extraData.facebookRtmpUrl ? "\n📘 Facebook RTMP: configured ✓" : ""}\n\nStream ${currentStreams.length + 1} added to dashboard. Use \`start stream ${currentStreams.length + 1}\` to go live.`;
    }

    // ── START STREAM ─────────────────────────────────────────────────────────
    if (/\bstart\b.*\bstream\b|\bgo\s+live\b/.test(lower)) {
      const delayMatch = lower.match(/in\s+(\d+)\s*(?:min|minute|minutes?)/);
      const streamRefMatch = lower.match(/stream\s+(\d+|all|\w+)/);
      const streamRef = streamRefMatch?.[1] ?? "all";

      if (delayMatch) {
        const mins = parseInt(delayMatch[1]);
        const action: ScheduledAction = {
          id: crypto.randomUUID(),
          description: `Start stream ${streamRef}`,
          executeAt: Date.now() + mins * 60 * 1000,
          execute: async () => {
            const list: StreamConfig[] = await apiFetch("GET", "/api/streams").catch(() => currentStreams);
            const targets = streamRef === "all" ? list : [getStreamByRef(streamRef, list)].filter(Boolean) as StreamConfig[];
            for (const s of targets) await apiFetch("POST", `/api/streams/${s.id}/start`).catch(() => {});
            onRefreshStreams();
          },
        };
        setScheduled((prev) => [...prev, action]);
        return `⏰ **Scheduled!** Stream ${streamRef} will start in **${mins} minute${mins !== 1 ? "s" : ""}**.\n\nUse \`cancel scheduled\` to cancel.`;
      }

      if (streamRef === "all" || !streamRef) {
        if (currentStreams.length === 0) return "❌ No streams configured. Add one first.";
        const results: string[] = [];
        for (const s of currentStreams) {
          try { await apiFetch("POST", `/api/streams/${s.id}/start`); results.push(`✅ ${streamLabel(s, currentStreams.indexOf(s))} started`); }
          catch (e: any) { results.push(`❌ ${streamLabel(s, currentStreams.indexOf(s))}: ${e.message}`); }
        }
        onRefreshStreams();
        return `**Start All Streams**\n\n${results.join("\n")}`;
      }
      const target = getStreamByRef(streamRef, currentStreams);
      if (!target) return `❌ Stream "${streamRef}" not found.\n\nUse \`list streams\` to see available streams.`;
      await apiFetch("POST", `/api/streams/${target.id}/start`);
      onRefreshStreams();
      return `🟢 **${streamLabel(target, currentStreams.indexOf(target))} is now live!**\n\nFFmpeg is encoding. Check the stream card for real-time logs.`;
    }

    // ── STOP STREAM ──────────────────────────────────────────────────────────
    if (/\bstop\b.*\bstream\b|\bend\b.*\bstream\b|\bkill\b.*\bstream\b/.test(lower)) {
      const streamRefMatch = lower.match(/stream\s+(\d+|all|\w+)/);
      const streamRef = streamRefMatch?.[1] ?? "all";
      if (streamRef === "all" || !streamRef) {
        if (currentStreams.length === 0) return "No streams to stop.";
        const results: string[] = [];
        for (const s of currentStreams) {
          try { await apiFetch("POST", `/api/streams/${s.id}/stop`); results.push(`⚪ ${streamLabel(s, currentStreams.indexOf(s))} stopped`); }
          catch (e: any) { results.push(`❌ ${streamLabel(s, currentStreams.indexOf(s))}: ${e.message}`); }
        }
        onRefreshStreams();
        return `**Stop All Streams**\n\n${results.join("\n")}`;
      }
      const target = getStreamByRef(streamRef, currentStreams);
      if (!target) return `❌ Stream "${streamRef}" not found.`;
      await apiFetch("POST", `/api/streams/${target.id}/stop`);
      onRefreshStreams();
      return `⚪ **${streamLabel(target, currentStreams.indexOf(target))} stopped and removed.**`;
    }

    // ── RESTART STREAM ───────────────────────────────────────────────────────
    if (/\brestart\b.*\bstream\b/.test(lower)) {
      const streamRefMatch = lower.match(/stream\s+(\d+|\w+)/);
      const streamRef = streamRefMatch?.[1] ?? "1";
      const target = getStreamByRef(streamRef, currentStreams) ?? currentStreams[0];
      if (!target) return `❌ No stream found. Add one first.`;
      await apiFetch("POST", `/api/streams/${target.id}/restart`);
      onRefreshStreams();
      return `🔄 **${streamLabel(target, currentStreams.indexOf(target))} is restarting…**`;
    }

    // ── DELETE STREAM ────────────────────────────────────────────────────────
    if (/\bdelete\b.*\bstream\b|\bremove\b.*\bstream\b/.test(lower)) {
      const streamRefMatch = lower.match(/stream\s+(\d+|\w+)/);
      const streamRef = streamRefMatch?.[1] ?? "";
      const target = streamRef ? getStreamByRef(streamRef, currentStreams) : null;
      if (!target) return `❌ Specify which stream to delete.\n\nExample: \`delete stream 1\``;
      await apiFetch("DELETE", `/api/streams/${target.id}`);
      onRefreshStreams();
      return `🗑️ **${streamLabel(target, currentStreams.indexOf(target))} deleted.**`;
    }

    // ── MUTE / UNMUTE ────────────────────────────────────────────────────────
    if (/\bunmute\b/.test(lower)) {
      const ref = lower.match(/stream\s+(\d+)/)?.[1] ?? "1";
      const target = getStreamByRef(ref, currentStreams) ?? currentStreams[0];
      if (!target) return "❌ No stream found.";
      await apiFetch("PATCH", `/api/streams/${target.id}`, { muted: false });
      onRefreshStreams();
      return `🔊 **${streamLabel(target, currentStreams.indexOf(target))} unmuted.**`;
    }
    if (/\bmute\b/.test(lower)) {
      const ref = lower.match(/stream\s+(\d+)/)?.[1] ?? "1";
      const target = getStreamByRef(ref, currentStreams) ?? currentStreams[0];
      if (!target) return "❌ No stream found.";
      await apiFetch("PATCH", `/api/streams/${target.id}`, { muted: true });
      onRefreshStreams();
      return `🔇 **${streamLabel(target, currentStreams.indexOf(target))} muted.**`;
    }

    // ── SET CONFIGURATION ────────────────────────────────────────────────────
    if (/\bset\b/.test(lower)) {
      const refMatch = lower.match(/(?:on\s+)?stream\s+(\d+)/);
      const idx = refMatch ? parseInt(refMatch[1]) - 1 : 0;
      const target = currentStreams[idx] ?? currentStreams[0];
      if (!target) return "❌ No stream found. Add a stream first.";

      const patch: Partial<StreamConfig> = {};
      const changes: string[] = [];

      const tikMatch = raw.match(/tiktok\s+@?([A-Za-z0-9_.]+)/i);
      if (tikMatch) { patch.tiktokUsername = tikMatch[1]; patch.sourceType = "tiktok"; changes.push(`TikTok → @${tikMatch[1]}`); }

      const ytKeyMatch = raw.match(/(?:youtube|yt)\s+key[:\s]+([A-Za-z0-9\-_]+)/i);
      if (ytKeyMatch) { patch.youtubeStreamKey = ytKeyMatch[1]; changes.push(`YouTube key → ${ytKeyMatch[1].slice(0, 8)}…`); }

      const fbMatch = raw.match(/(?:facebook|fb)\s+(?:rtmp\s+)?(rtmp:\/\/\S+)/i);
      if (fbMatch) { patch.facebookRtmpUrl = fbMatch[1]; changes.push(`Facebook RTMP → set`); }

      const tikKeyMatch = raw.match(/tiktok\s+key[:\s]+([A-Za-z0-9\-_]+)/i);
      if (tikKeyMatch) { patch.tiktokStreamKey = tikKeyMatch[1]; changes.push(`TikTok key → ${tikKeyMatch[1].slice(0, 8)}…`); }

      const qualityMatch = raw.match(/quality\s+(best|720p|480p)/i);
      if (qualityMatch) { patch.quality = qualityMatch[1].toLowerCase() as StreamConfig["quality"]; changes.push(`Quality → ${qualityMatch[1]}`); }

      const fpsMatch = raw.match(/fps\s+(20|25|30)/i);
      if (fpsMatch) { patch.fps = fpsMatch[1] as StreamConfig["fps"]; changes.push(`FPS → ${fpsMatch[1]}`); }

      const ytSrcMatch = raw.match(/youtube\s+source\s+(https?:\/\/\S+)/i);
      if (ytSrcMatch) { patch.youtubeSourceUrl = ytSrcMatch[1]; patch.sourceType = "youtube"; changes.push(`YouTube source → set`); }

      if (changes.length === 0) {
        return `❌ Nothing to set. Examples:\n• \`set tiktok @username on stream 1\`\n• \`set youtube key ABC123 on stream 1\`\n• \`set quality 720p on stream 1\``;
      }
      await apiFetch("PATCH", `/api/streams/${target.id}`, patch);
      onRefreshStreams();
      return `✅ **${streamLabel(target, idx)} updated:**\n${changes.map((c) => `• ${c}`).join("\n")}`;
    }

    // ── SCHEDULE BREAK ───────────────────────────────────────────────────────
    if (/\bbreak\s+in\b|\bschedule\s+break\b/.test(lower)) {
      const minsMatch = lower.match(/(\d+)\s*(?:min|minute|minutes?)/);
      const mins = minsMatch ? parseInt(minsMatch[1]) : 5;
      const action: ScheduledAction = {
        id: crypto.randomUUID(),
        description: `Break overlay in ${mins} min`,
        executeAt: Date.now() + mins * 60 * 1000,
        execute: async () => { await apiFetch("POST", "/api/broadcast", { breakActive: true }); },
      };
      setScheduled((prev) => [...prev, action]);
      return `⏰ **Break scheduled in ${mins} minute${mins !== 1 ? "s" : ""}!**\n\nBreak overlay will activate automatically.\nUse \`cancel scheduled\` to cancel.`;
    }

    // ── CANCEL SCHEDULED ─────────────────────────────────────────────────────
    if (/\bcancel\b.*(?:\bschedule|\bbreak|\btimer\btimer\b)/.test(lower) || lower === "cancel scheduled" || lower === "cancel") {
      const count = scheduledRef.current.length;
      setScheduled([]);
      return count ? `✅ Cancelled ${count} scheduled action${count !== 1 ? "s" : ""}.` : "No scheduled actions to cancel.";
    }

    // ── START BREAK ──────────────────────────────────────────────────────────
    if (/\bstart\s+break\b|\bactivate\s+break\b|\benable\s+break\b/.test(lower)) {
      await apiFetch("POST", "/api/broadcast", { breakActive: true });
      return `⏸️ **Break overlay activated.**\n\nAll streams show the break screen. Use \`stop break\` to resume.`;
    }

    // ── STOP BREAK ───────────────────────────────────────────────────────────
    if (/\bstop\s+break\b|\bend\s+break\b|\bdeactivate\s+break\b/.test(lower)) {
      await apiFetch("POST", "/api/broadcast", { breakActive: false });
      return `▶️ **Break overlay deactivated.** Live content resumed.`;
    }

    // ── SHOW NEWS ────────────────────────────────────────────────────────────
    if (/\bshow\s+news\b|\bstart\s+news\b|\bnews\s+on\b/.test(lower)) {
      const textMatch = raw.match(/news[:\s]+(.+)/i);
      const newsText = textMatch?.[1]?.trim() ?? "";
      if (!newsText) return `Please include the news text.\n\nExample: \`show news 🔴 Breaking: Live event now!\``;
      await apiFetch("POST", "/api/broadcast", { newsActive: true, newsText });
      return `📰 **News ticker on:**\n"${newsText}"`;
    }

    // ── HIDE NEWS ────────────────────────────────────────────────────────────
    if (/\bhide\s+news\b|\bstop\s+news\b|\bnews\s+off\b/.test(lower)) {
      await apiFetch("POST", "/api/broadcast", { newsActive: false });
      return `📰 News ticker hidden.`;
    }

    // ── SHOW AD ──────────────────────────────────────────────────────────────
    if (/\bshow\s+ad\b|\bstart\s+ad\b|\bad\s+on\b/.test(lower)) {
      const textMatch = raw.match(/ad[:\s]+(.+)/i);
      const adText = textMatch?.[1]?.trim() ?? "";
      if (!adText) return `Please include the ad text.\n\nExample: \`show ad Follow us @youraccount for more!\``;
      await apiFetch("POST", "/api/broadcast", { adActive: true, adText });
      return `📢 **Ad banner on:**\n"${adText}"`;
    }

    // ── HIDE AD ──────────────────────────────────────────────────────────────
    if (/\bhide\s+ad\b|\bstop\s+ad\b|\bad\s+off\b/.test(lower)) {
      await apiFetch("POST", "/api/broadcast", { adActive: false });
      return `📢 Ad banner hidden.`;
    }

    // ── SHOW / HIDE STATS ─────────────────────────────────────────────────────
    if (/\bshow\s+stats\b|\bstats\s+on\b|\benable\s+stats\b/.test(lower)) {
      await apiFetch("POST", "/api/broadcast", { statsActive: true });
      return `📊 **Stats bar visible.**`;
    }
    if (/\bhide\s+stats\b|\bstats\s+off\b|\bdisable\s+stats\b/.test(lower)) {
      await apiFetch("POST", "/api/broadcast", { statsActive: false });
      return `📊 Stats bar hidden.`;
    }

    // ── SHOW / HIDE SUBSCRIBER COUNT ──────────────────────────────────────────
    if (/\bshow\s+subs?\b|\bsubs?\s+on\b|\bsubscriber.+on\b/.test(lower)) {
      const goalMatch = raw.match(/goal[:\s]+(\d+)/i);
      const patch: any = { subsOverlayActive: true };
      if (goalMatch) patch.subsGoal = parseInt(goalMatch[1]);
      await apiFetch("POST", "/api/broadcast", patch);
      return `👥 **Subscriber count overlay on.**${goalMatch ? `\nGoal set to ${goalMatch[1]}.` : ""}`;
    }
    if (/\bhide\s+subs?\b|\bsubs?\s+off\b|\bsubscriber.+off\b/.test(lower)) {
      await apiFetch("POST", "/api/broadcast", { subsOverlayActive: false });
      return `👥 Subscriber count overlay hidden.`;
    }

    // ── SHOW / HIDE CHAT BURN-IN ──────────────────────────────────────────────
    if (/\bshow\s+chat\b|\bchat\s+on\b|\benable\s+chat\b/.test(lower)) {
      const styleMatch = raw.match(/\b(bubble|float|sidebar|highlight|ticker)\b/i);
      const patch: any = { chatBurnActive: true };
      if (styleMatch) patch.chatBurnStyle = styleMatch[1].charAt(0).toUpperCase() + styleMatch[1].slice(1).toLowerCase();
      await apiFetch("POST", "/api/broadcast", patch);
      return `💬 **Chat burn-in on.**${styleMatch ? ` Style: ${patch.chatBurnStyle}.` : ""}`;
    }
    if (/\bhide\s+chat\b|\bchat\s+off\b|\bdisable\s+chat\b/.test(lower)) {
      await apiFetch("POST", "/api/broadcast", { chatBurnActive: false });
      return `💬 Chat burn-in hidden.`;
    }

    // ── SHOW / HIDE GUEST NAME TAG ────────────────────────────────────────────
    if (/\bshow\s+guest\b|\bguest\s+on\b|\bdisplay\s+guest\b/.test(lower)) {
      const asMatch = raw.match(/\bas\s+(.+)$/i);
      const nameMatch = raw.match(/(?:guest|show)\s+(?:guest\s+)?([A-Z][^\s]+(?:\s+[A-Z][^\s]+)?)/i);
      const name = nameMatch?.[1]?.replace(/\bas\b.*/i, "").trim() ?? "Special Guest";
      const title = asMatch?.[1]?.trim() ?? "Guest";
      await apiFetch("POST", "/api/broadcast", { guestNameActive: true, guestName: name, guestTitle: title });
      return `🎙 **Guest tag on:**\n**${name}** — ${title}`;
    }
    if (/\bhide\s+guest\b|\bguest\s+off\b/.test(lower)) {
      await apiFetch("POST", "/api/broadcast", { guestNameActive: false });
      return `🎙 Guest tag hidden.`;
    }

    // ── SHOW / HIDE QR CODE ───────────────────────────────────────────────────
    if (/\bshow\s+qr\b|\bqr\s+on\b|\benable\s+qr\b/.test(lower)) {
      const urlMatch = raw.match(/https?:\/\/\S+/);
      if (!urlMatch) return `Please include a URL.\n\nExample: \`show qr https://youtube.com/@yourchannel\``;
      await apiFetch("POST", "/api/broadcast", { qrActive: true, qrUrl: urlMatch[0] });
      return `📱 **QR code on:**\n${urlMatch[0]}`;
    }
    if (/\bhide\s+qr\b|\bqr\s+off\b/.test(lower)) {
      await apiFetch("POST", "/api/broadcast", { qrActive: false });
      return `📱 QR code hidden.`;
    }

    // ── FALLBACK ─────────────────────────────────────────────────────────────
    return `I didn't understand that.\n\n**Try:**\n• \`start stream 1\`\n• \`show news 🔴 BREAKING\`\n• \`show guest DJ Shiti as Special Guest\`\n• \`break in 5 minutes\`\n• \`status\`\n\nType \`help\` for all commands.`;
  };

  // ─── Send handler ─────────────────────────────────────────────────────────

  const handleSend = useCallback(async (text?: string) => {
    const cmd = (text ?? input).trim();
    if (!cmd || thinking) return;
    setInput("");
    addMessage("user", cmd);
    setThinking(true);
    await new Promise((r) => setTimeout(r, 350));
    try {
      const response = await processCommand(cmd, streams);
      addMessage("assistant", response);
    } catch (e: any) {
      addMessage("assistant", `❌ **Error:** ${e.message}`, true);
    } finally {
      setThinking(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, thinking, streams]);

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <>
      {/* Floating trigger button */}
      <button
        onClick={() => setOpen((v) => !v)}
        title="BintuNet AI"
        style={{
          position: "fixed",
          bottom: 24,
          right: 24,
          zIndex: 9000,
          width: 56,
          height: 56,
          borderRadius: 16,
          border: "none",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: open
            ? "linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%)"
            : "linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%)",
          boxShadow: "0 4px 24px rgba(99,102,241,0.45), 0 0 0 1px rgba(99,102,241,0.3)",
          transition: "all 0.2s ease",
          transform: open ? "scale(0.92)" : "scale(1)",
        }}
      >
        {open ? <X size={22} color="#fff" /> : <Sparkles size={22} color="#fff" />}
      </button>

      {/* Unread / scheduled badge */}
      {!open && scheduled.length > 0 && (
        <div style={{
          position: "fixed", bottom: 70, right: 24, zIndex: 9001,
          background: "#f59e0b", color: "#000", fontWeight: 800,
          fontSize: 10, borderRadius: 999, padding: "2px 6px",
          boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
        }}>
          {scheduled.length} TIMER{scheduled.length > 1 ? "S" : ""}
        </div>
      )}

      {/* Panel */}
      {open && (
        <div style={{
          position: "fixed",
          bottom: 90,
          right: 16,
          width: "min(420px, calc(100vw - 32px))",
          height: "min(640px, calc(100vh - 110px))",
          zIndex: 8999,
          borderRadius: 20,
          background: "#0d1117",
          border: "1px solid rgba(99,102,241,0.25)",
          boxShadow: "0 24px 64px rgba(0,0,0,0.6), 0 0 0 1px rgba(255,255,255,0.04)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          animation: "aiSlideIn 0.22s cubic-bezier(0.34,1.56,0.64,1)",
        }}>

          {/* Header */}
          <div style={{
            background: "linear-gradient(135deg, #1e1b4b 0%, #1a1533 100%)",
            borderBottom: "1px solid rgba(99,102,241,0.2)",
            padding: "14px 16px",
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexShrink: 0,
          }}>
            <div style={{
              width: 36, height: 36, borderRadius: 10, flexShrink: 0,
              background: "linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%)",
              display: "flex", alignItems: "center", justifyContent: "center",
              boxShadow: "0 2px 12px rgba(99,102,241,0.5)",
            }}>
              <Bot size={18} color="#fff" />
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 14, fontWeight: 800, color: "#e0e7ff", letterSpacing: -0.3 }}>
                BintuNet AI
              </div>
              <div style={{ fontSize: 10, color: "rgba(165,180,252,0.6)", marginTop: 1 }}>
                Connected to dashboard · {streams.length} stream{streams.length !== 1 ? "s" : ""}
              </div>
            </div>
            <div style={{
              fontSize: 9, fontWeight: 800, color: "#a5b4fc", letterSpacing: 1.5,
              background: "rgba(99,102,241,0.15)", border: "1px solid rgba(99,102,241,0.3)",
              borderRadius: 6, padding: "2px 6px",
            }}>
              LIVE
            </div>
            <button onClick={() => setOpen(false)} style={{
              background: "none", border: "none", cursor: "pointer",
              color: "rgba(165,180,252,0.5)", padding: 4, borderRadius: 6,
              display: "flex", alignItems: "center", justifyContent: "center",
            }}>
              <ChevronDown size={16} />
            </button>
          </div>

          {/* Scheduled actions bar */}
          {countdowns.length > 0 && (
            <div style={{
              background: "rgba(245,158,11,0.08)", borderBottom: "1px solid rgba(245,158,11,0.2)",
              padding: "8px 14px", flexShrink: 0,
            }}>
              {countdowns.map((a) => {
                const mins = Math.floor(a.remaining / 60);
                const secs = a.remaining % 60;
                return (
                  <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11 }}>
                    <Clock size={12} color="#f59e0b" />
                    <span style={{ color: "#fcd34d", flex: 1 }}>{a.description}</span>
                    <span style={{ color: "#f59e0b", fontWeight: 800, fontVariantNumeric: "tabular-nums" }}>
                      {mins}:{String(secs).padStart(2, "0")}
                    </span>
                    <button
                      onClick={() => setScheduled((prev) => prev.filter((x) => x.id !== a.id))}
                      style={{ background: "none", border: "none", cursor: "pointer", color: "rgba(245,158,11,0.5)", padding: 0, display: "flex" }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Messages */}
          <div style={{ flex: 1, overflowY: "auto", padding: "12px 14px", display: "flex", flexDirection: "column", gap: 10 }}>
            {messages.map((msg) => (
              <div
                key={msg.id}
                style={{
                  display: "flex",
                  flexDirection: msg.role === "user" ? "row-reverse" : "row",
                  alignItems: "flex-start",
                  gap: 8,
                }}
              >
                {/* Avatar */}
                {msg.role === "assistant" && (
                  <div style={{
                    width: 28, height: 28, borderRadius: 8, flexShrink: 0,
                    background: "linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%)",
                    display: "flex", alignItems: "center", justifyContent: "center",
                    marginTop: 2,
                  }}>
                    <Bot size={14} color="#fff" />
                  </div>
                )}
                {msg.role === "system" && (
                  <div style={{
                    width: 28, height: 28, borderRadius: 8, flexShrink: 0,
                    background: "rgba(245,158,11,0.15)", border: "1px solid rgba(245,158,11,0.3)",
                    display: "flex", alignItems: "center", justifyContent: "center", marginTop: 2,
                  }}>
                    <Clock size={13} color="#f59e0b" />
                  </div>
                )}

                {/* Bubble */}
                <div style={{
                  maxWidth: "80%",
                  padding: "9px 12px",
                  borderRadius: msg.role === "user" ? "14px 4px 14px 14px" : "4px 14px 14px 14px",
                  background: msg.role === "user"
                    ? "linear-gradient(135deg, #6366f1 0%, #7c3aed 100%)"
                    : msg.error
                      ? "rgba(239,68,68,0.1)"
                      : msg.role === "system"
                        ? "rgba(245,158,11,0.08)"
                        : "rgba(255,255,255,0.05)",
                  border: `1px solid ${msg.role === "user" ? "rgba(99,102,241,0.5)" : msg.error ? "rgba(239,68,68,0.25)" : msg.role === "system" ? "rgba(245,158,11,0.2)" : "rgba(255,255,255,0.07)"}`,
                  fontSize: 12,
                  lineHeight: 1.65,
                  color: msg.role === "user" ? "#ede9fe" : msg.error ? "#fca5a5" : "rgba(255,255,255,0.8)",
                  fontFamily: "inherit",
                  wordBreak: "break-word",
                }}>
                  {renderContent(msg.content)}
                  <div style={{ fontSize: 9, color: "rgba(255,255,255,0.25)", marginTop: 4, textAlign: msg.role === "user" ? "right" : "left" }}>
                    {msg.timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </div>
                </div>
              </div>
            ))}

            {/* Thinking indicator */}
            {thinking && (
              <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                <div style={{
                  width: 28, height: 28, borderRadius: 8, flexShrink: 0,
                  background: "linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%)",
                  display: "flex", alignItems: "center", justifyContent: "center",
                }}>
                  <Loader2 size={14} color="#fff" style={{ animation: "spin 1s linear infinite" }} />
                </div>
                <div style={{
                  padding: "10px 14px", borderRadius: "4px 14px 14px 14px",
                  background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.07)",
                  display: "flex", gap: 4, alignItems: "center",
                }}>
                  {[0, 150, 300].map((delay) => (
                    <div key={delay} style={{
                      width: 6, height: 6, borderRadius: "50%",
                      background: "rgba(165,180,252,0.6)",
                      animation: `aiPulse 1.2s ease-in-out ${delay}ms infinite`,
                    }} />
                  ))}
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Quick actions */}
          <div style={{
            padding: "8px 12px", borderTop: "1px solid rgba(255,255,255,0.05)",
            display: "flex", gap: 6, flexWrap: "wrap", flexShrink: 0,
            background: "rgba(0,0,0,0.2)",
          }}>
            {QUICK_ACTIONS.map((qa) => (
              <button
                key={qa.command}
                onClick={() => handleSend(qa.command)}
                disabled={thinking}
                style={{
                  fontSize: 10, fontWeight: 600, cursor: thinking ? "not-allowed" : "pointer",
                  padding: "4px 9px", borderRadius: 20,
                  background: "rgba(99,102,241,0.1)", border: "1px solid rgba(99,102,241,0.25)",
                  color: "#a5b4fc", transition: "all 0.15s ease",
                  opacity: thinking ? 0.5 : 1,
                }}
                onMouseEnter={(e) => { if (!thinking) { (e.currentTarget as HTMLButtonElement).style.background = "rgba(99,102,241,0.2)"; } }}
                onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "rgba(99,102,241,0.1)"; }}
              >
                {qa.label}
              </button>
            ))}
          </div>

          {/* Input row */}
          <div style={{
            padding: "10px 12px",
            borderTop: "1px solid rgba(255,255,255,0.06)",
            background: "#0a0d14",
            display: "flex", gap: 8, alignItems: "center", flexShrink: 0,
          }}>
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
              placeholder="Type a command or ask anything…"
              disabled={thinking}
              style={{
                flex: 1, background: "rgba(255,255,255,0.05)",
                border: "1px solid rgba(255,255,255,0.1)",
                borderRadius: 12, padding: "9px 13px",
                fontSize: 12, color: "#e0e7ff", outline: "none",
                fontFamily: "inherit",
                opacity: thinking ? 0.6 : 1,
              }}
              onFocus={(e) => { e.currentTarget.style.borderColor = "rgba(99,102,241,0.5)"; }}
              onBlur={(e) => { e.currentTarget.style.borderColor = "rgba(255,255,255,0.1)"; }}
            />
            <button
              onClick={() => handleSend()}
              disabled={!input.trim() || thinking}
              style={{
                width: 36, height: 36, borderRadius: 10, flexShrink: 0,
                background: !input.trim() || thinking ? "rgba(99,102,241,0.2)" : "linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%)",
                border: "1px solid rgba(99,102,241,0.3)",
                cursor: !input.trim() || thinking ? "not-allowed" : "pointer",
                display: "flex", alignItems: "center", justifyContent: "center",
                transition: "all 0.15s ease",
              }}
            >
              <Send size={15} color={!input.trim() || thinking ? "rgba(165,180,252,0.4)" : "#fff"} />
            </button>
          </div>
        </div>
      )}

      {/* Global keyframes */}
      <style>{`
        @keyframes aiSlideIn {
          from { opacity: 0; transform: translateY(20px) scale(0.95); }
          to { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes aiPulse {
          0%, 80%, 100% { transform: scale(0.7); opacity: 0.4; }
          40% { transform: scale(1); opacity: 1; }
        }
        @keyframes spin {
          to { transform: rotate(360deg); }
        }
      `}</style>
    </>
  );
}
