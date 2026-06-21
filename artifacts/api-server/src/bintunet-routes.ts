import type { Express, Request, Response, NextFunction } from "express";
import type { Server } from "http";
import { WebSocketServer } from "ws";
import session from "express-session";
import crypto from "crypto";
import path from "path";
import fs from "fs";
import multer from "multer";
import { storage } from "./storage";
import { insertStreamSchema } from "./schema";
import {
  startStream,
  stopStream,
  restartStream,
  toggleMute,
  addWSClient,
  broadcastGlobal,
  broadcastStream,
  updateStreamOverlays,
  setCameraLink,
  clearCameraLink,
  feedMicAudio,
  updateStreamVolume,
  writeToBrowserCamera,
  browserCameraStreams,
  getStreamLogBuffers,
  setScreenShareFrameForAll,
} from "./stream-manager";
import { getTikTokStreamUrl } from "./tiktok-extractor";
import { startLiveCountPolling, stopLiveCountPolling, getLiveChatId, fetchLiveChat } from "./youtube-counter";
import type { OverlayPosition } from "./overlay-renderer";
import { getOpenAI, SYSTEM_PROMPT } from "./ai-assistant";

interface BroadcastState {
  newsActive: boolean;
  newsText: string;
  newsTitle: string;
  newsBgColor: string;
  newsStyle: string;
  newsAnimation: string;
  newsPosition: OverlayPosition;
  adActive: boolean;
  adText: string;
  adSub: string;
  adStyle: string;
  adPosition: OverlayPosition;
  breakActive: boolean;
  breakText: string;
  breakStyle: string;
  breakVideoUrl: string;
  breakVideoMode: "fullscreen" | "live-bg" | "gradient-bg";
  breakVideoMuted: boolean;
  breakVideoPanX: number;
  breakVideoPanY: number;
  liveAudioMuted: boolean;
  chatStyle: string;
  statsActive: boolean;
  statsPosition: OverlayPosition;
  subsOverlayActive: boolean;
  subsStyle: string;
  subsPosition: OverlayPosition;
  subsGoal: number;
  // Sub sparkline chart
  subChartActive: boolean;
  subChartData: number[];
  subChartPosition: OverlayPosition;
  mobileSubChartPosition: OverlayPosition;
  // Sub milestone alert
  subAlertActive: boolean;
  subAlertMessage: string;
  chatBurnActive: boolean;
  chatBurnStyle: string;
  chatBurnPosition: OverlayPosition;
  // Super chat
  superChatMessages: Array<{ user: string; amount: string; text: string; color: string; ts: number }>;
  // Guest name tag
  guestNameActive: boolean;
  guestName: string;
  guestTitle: string;
  guestStyle: string;
  guestPosition: OverlayPosition;
  mobileGuestPosition: OverlayPosition;
  // Background gradient
  bgGradientActive: boolean;
  bgGradient1: string;
  bgGradient2: string;
  bgGradientOpacity: number;
  // Mobile (portrait) position overrides
  mobileStatsPosition: OverlayPosition;
  mobileSubsPosition: OverlayPosition;
  mobileChatBurnPosition: OverlayPosition;
  mobileNewsPosition: OverlayPosition;
  mobileAdPosition: OverlayPosition;
  // Element scale (50–200, 100 = actual size)
  statsScale: number;
  subsScale: number;
  chatBurnScale: number;
  newsScale: number;
  adScale: number;
  guestScale: number;
  subChartScale: number;
  globalStreamVolume: number;
  // QR code overlay
  qrActive: boolean;
  qrUrl: string;
  qrTitle: string;
  qrSize: number;
  qrPosition: { x: number; y: number };
  // Featured comment (StreamYard-style single highlighted comment)
  featuredComment: { name: string; text: string; color?: string; ts: number } | null;
  // Screen share PIP overlay
  screenShareActive: boolean;
  screenShareX: number;
  screenShareY: number;
  screenShareW: number;
  screenShareRadius: number;
}

let broadcastState: BroadcastState = {
  newsActive: false,
  newsText: "Welcome to the live stream! Stay tuned for more updates.",
  newsTitle: "",
  newsBgColor: "#cc0001",
  newsStyle: "Ticker",
  newsAnimation: "Fade",
  newsPosition: { x: 0, y: 95 },
  adActive: false,
  adText: "Big Sale — 50% Off Today Only!",
  adSub: "Use code LIVE at checkout.",
  adStyle: "Banner",
  adPosition: { x: 0, y: 0 },
  breakActive: false,
  breakText: "Be right back — taking a short break!",
  breakStyle: "Countdown",
  breakVideoUrl: "",
  breakVideoMode: "live-bg",
  breakVideoMuted: false,
  breakVideoPanX: 50,
  breakVideoPanY: 50,
  liveAudioMuted: false,
  chatStyle: "TV",
  statsActive: true,
  statsPosition: { x: 2, y: 2 },
  subsOverlayActive: false,
  subsStyle: "HUD",
  subsPosition: { x: 72, y: 2 },
  subsGoal: 1000000,
  subChartActive: false,
  subChartData: [],
  subChartPosition: { x: 68, y: 8 },
  mobileSubChartPosition: { x: 5, y: 8 },
  subAlertActive: false,
  subAlertMessage: "",
  chatBurnActive: false,
  chatBurnStyle: "Bubble",
  chatBurnPosition: { x: 2, y: 62 },
  superChatMessages: [],
  guestNameActive: false,
  guestName: "Guest Name",
  guestTitle: "Title / Channel",
  guestStyle: "Classic",
  guestPosition: { x: 2, y: 78 },
  mobileGuestPosition: { x: 2, y: 78 },
  bgGradientActive: false,
  bgGradient1: "#6d28d9",
  bgGradient2: "#0891b2",
  bgGradientOpacity: 0.45,
  mobileStatsPosition: { x: 2, y: 2 },
  mobileSubsPosition: { x: 60, y: 2 },
  mobileChatBurnPosition: { x: 2, y: 55 },
  mobileNewsPosition: { x: 0, y: 92 },
  mobileAdPosition: { x: 0, y: 0 },
  statsScale: 100,
  subsScale: 100,
  chatBurnScale: 100,
  newsScale: 100,
  adScale: 100,
  guestScale: 100,
  subChartScale: 100,
  globalStreamVolume: 100,
  qrActive: false,
  qrUrl: "",
  qrTitle: "",
  qrSize: 160,
  qrPosition: { x: 88, y: 10 },
  featuredComment: null,
  screenShareActive: false,
  screenShareX: 60,
  screenShareY: 5,
  screenShareW: 38,
  screenShareRadius: 16,
};

const uploadDir = path.join(process.cwd(), "uploads");
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
// Purge leftover break-video files (prefix "break-") but NOT stream-source videos (prefix "stream-")
try {
  fs.readdirSync(uploadDir).forEach((f) => {
    if (f !== ".gitkeep" && f.startsWith("break-")) {
      try { fs.unlinkSync(path.join(uploadDir, f)); } catch {}
    }
  });
} catch {}

const multerStorage = multer.diskStorage({
  destination: uploadDir,
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `break-${Date.now()}${ext}`);
  },
});
const upload = multer({
  storage: multerStorage,
  limits: { fileSize: 500 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = [".mp4", ".webm", ".mov", ".avi", ".mkv", ".m4v"];
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, allowed.includes(ext));
  },
});

// Separate multer config for stream-source video uploads (preserved across restarts)
const streamVideoStorage = multer.diskStorage({
  destination: uploadDir,
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeName = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
    cb(null, `stream-${Date.now()}-${safeName}${ext}`);
  },
});
const uploadStreamVideo = multer({
  storage: streamVideoStorage,
  limits: { fileSize: 2 * 1024 * 1024 * 1024 }, // 2 GB
  fileFilter: (_req, file, cb) => {
    const allowed = [".mp4", ".webm", ".mov", ".avi", ".mkv", ".m4v", ".ts"];
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, allowed.includes(ext));
  },
});

declare module "express-session" {
  interface SessionData {
    authenticated: boolean;
  }
}

const PASSWORD = process.env.BINTUNET_PASSWORD || "bintunet";

let inviteToken: string = crypto.randomBytes(6).toString("hex");

export async function registerBintunetRoutes(
  httpServer: Server,
  app: Express
): Promise<void> {
  const MemoryStore = (await import("memorystore")).default(session);

  app.use(
    session({
      secret: process.env.SESSION_SECRET || "bintunet-secret-key",
      resave: false,
      saveUninitialized: false,
      store: new MemoryStore({ checkPeriod: 86400000 }),
      cookie: {
        maxAge: 24 * 60 * 60 * 1000,
        httpOnly: true,
        secure: false,
        sameSite: "lax",
      },
    })
  );

  function requireAuth(req: Request, res: Response, next: NextFunction): void {
    if (!req.session?.authenticated) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }
    next();
  }

  function buildInviteUrl(req: Request): string {
    const proto =
      (req.get("x-forwarded-proto") as string | undefined)?.split(",")[0].trim() ||
      req.protocol;
    const host = req.get("x-forwarded-host") || req.get("host");
    return `${proto}://${host}/join?token=${inviteToken}`;
  }

  app.post("/api/auth/login", (req: Request, res: Response): void => {
    const { password } = req.body;
    if (password === PASSWORD) {
      req.session.authenticated = true;
      res.json({ success: true });
      return;
    }
    res.status(401).json({ message: "Invalid password" });
  });

  app.get("/api/auth/check", (req: Request, res: Response): void => {
    if (req.session?.authenticated) {
      res.json({ authenticated: true });
      return;
    }
    res.status(401).json({ authenticated: false });
  });

  app.post("/api/auth/logout", (req: Request, res: Response): void => {
    req.session.destroy(() => {
      res.json({ success: true });
    });
  });

  app.get("/api/invite", requireAuth, (req: Request, res: Response): void => {
    res.json({ token: inviteToken, url: buildInviteUrl(req) });
  });

  app.post(
    "/api/invite/regenerate",
    requireAuth,
    (req: Request, res: Response): void => {
      inviteToken = crypto.randomBytes(6).toString("hex");
      res.json({ token: inviteToken, url: buildInviteUrl(req) });
    }
  );

  app.post("/api/invite/claim", (req: Request, res: Response): void => {
    const { token } = req.body;
    if (!token || token !== inviteToken) {
      res.status(401).json({ message: "Invalid or expired invite link." });
      return;
    }
    req.session.authenticated = true;
    res.json({ success: true });
  });

  app.get("/api/streams", requireAuth, (_req: Request, res: Response): void => {
    res.json(storage.getStreams());
  });

  app.post("/api/streams", requireAuth, (req: Request, res: Response): void => {
    try {
      const data = insertStreamSchema.parse(req.body);
      const stream = storage.createStream(data);
      res.json(stream);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  app.patch(
    "/api/streams/:id",
    requireAuth,
    (req: Request, res: Response): void => {
      const stream = storage.updateStream(String(req.params.id), req.body);
      if (!stream) {
        res.status(404).json({ message: "Stream not found" });
        return;
      }
      res.json(stream);
    }
  );

  app.delete(
    "/api/streams/:id",
    requireAuth,
    (req: Request, res: Response): void => {
      const id = String(req.params.id);
      // stopStream removes from activeStreams; safe to call even if not running.
      try { stopStream(id); } catch {}
      const deleted = storage.deleteStream(id);
      if (!deleted) {
        res.status(404).json({ message: "Stream not found" });
        return;
      }
      // Notify all frontends to remove the card and purge local data.
      broadcastStream(id, "deleted", {});
      res.json({ success: true });
    }
  );

  app.post(
    "/api/streams/:id/start",
    requireAuth,
    async (req: Request, res: Response): Promise<void> => {
      try {
        await startStream(String(req.params.id));
        res.json({ success: true });
      } catch (e: any) {
        res.status(400).json({ message: e.message });
      }
    }
  );

  app.post(
    "/api/streams/:id/stop",
    requireAuth,
    (req: Request, res: Response): void => {
      try {
        const id = String(req.params.id);
        // stopStream now deletes from activeStreams immediately, so handleProcessExit
        // won't fire and won't double-broadcast "deleted" when FFmpeg finally exits.
        stopStream(id);
        storage.deleteStream(id);
        // Notify all connected frontends to clean up stream state right away
        // (logs, stats, chat) — don't wait for FFmpeg to fully exit.
        broadcastStream(id, "deleted", {});
        res.json({ success: true });
      } catch (e: any) {
        res.status(400).json({ message: e.message });
      }
    }
  );

  app.post(
    "/api/streams/:id/restart",
    requireAuth,
    (req: Request, res: Response): void => {
      try {
        restartStream(String(req.params.id));
        res.json({ success: true });
      } catch (e: any) {
        res.status(400).json({ message: e.message });
      }
    }
  );

  app.post(
    "/api/streams/:id/mute",
    requireAuth,
    (req: Request, res: Response): void => {
      try {
        const { muted } = req.body;
        toggleMute(String(req.params.id), muted);
        res.json({ success: true });
      } catch (e: any) {
        res.status(400).json({ message: e.message });
      }
    }
  );

  // ── Upload a video file as the stream source ──────────────────────────────
  app.post(
    "/api/streams/:id/upload-video",
    requireAuth,
    uploadStreamVideo.single("video"),
    (req: Request, res: Response): void => {
      const id = String(req.params.id);
      const stream = storage.getStream(id);
      if (!stream) {
        res.status(404).json({ message: "Stream not found" });
        return;
      }
      if (!req.file) {
        res.status(400).json({ message: "No video file received or unsupported format (mp4, webm, mov, avi, mkv, m4v, ts)." });
        return;
      }
      // Delete old stream video for this stream if one exists and is different
      if (stream.uploadedVideoPath && stream.uploadedVideoPath !== req.file.path) {
        try { if (fs.existsSync(stream.uploadedVideoPath)) fs.unlinkSync(stream.uploadedVideoPath); } catch {}
      }
      storage.updateStream(id, { uploadedVideoPath: req.file.path });
      res.json({
        success: true,
        path: req.file.path,
        filename: req.file.originalname,
        size: req.file.size,
      });
    }
  );

  // Delete uploaded stream video
  app.delete(
    "/api/streams/:id/upload-video",
    requireAuth,
    (req: Request, res: Response): void => {
      const id = String(req.params.id);
      const stream = storage.getStream(id);
      if (!stream) { res.status(404).json({ message: "Stream not found" }); return; }
      if (stream.uploadedVideoPath) {
        try { if (fs.existsSync(stream.uploadedVideoPath)) fs.unlinkSync(stream.uploadedVideoPath); } catch {}
        storage.updateStream(id, { uploadedVideoPath: "" });
      }
      res.json({ success: true });
    }
  );

  app.get(
    "/api/streams/:id/preview",
    requireAuth,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const stream = storage.getStream(String(req.params.id));
        if (!stream) {
          res.status(404).json({ message: "Stream not found" });
          return;
        }
        if (!stream.tiktokUsername) {
          res.status(400).json({ message: "No TikTok username set" });
          return;
        }
        const url = await getTikTokStreamUrl(stream.tiktokUsername, stream.quality || "best");
        const isHls = url.includes(".m3u8");
        res.json({
          isLive: true,
          hlsUrl: isHls ? url : null,
          flvUrl: isHls ? null : url,
          title: null,
          roomId: "streamlink",
        });
      } catch (e: any) {
        res.status(400).json({ message: e.message, isLive: false });
      }
    }
  );

  app.get(
    "/api/preview/:username",
    requireAuth,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const url = await getTikTokStreamUrl(String(req.params.username), "best");
        const isHls = url.includes(".m3u8");
        res.json({
          isLive: true,
          hlsUrl: isHls ? url : null,
          flvUrl: isHls ? null : url,
          title: null,
          roomId: "streamlink",
        });
      } catch (e: any) {
        res.status(400).json({ message: e.message, isLive: false });
      }
    }
  );

  const cameraTokens = new Map<string, { streamId: string; expires: number }>();

  app.get(
    "/api/streams/:id/camera-token",
    requireAuth,
    (req: Request, res: Response): void => {
      const streamId = String(req.params.id);
      const stream = storage.getStream(streamId);
      if (!stream) {
        res.status(404).json({ message: "Stream not found" });
        return;
      }
      const token = crypto.randomBytes(12).toString("hex");
      cameraTokens.set(token, { streamId, expires: Date.now() + 7 * 24 * 60 * 60 * 1000 });
      const proto =
        (req.get("x-forwarded-proto") as string | undefined)?.split(",")[0].trim() ||
        req.protocol;
      const host = req.get("x-forwarded-host") || req.get("host");
      const url = `${proto}://${host}/camera/${token}`;
      setCameraLink(streamId, url);
      res.json({ token, url });
    }
  );

  app.get(
    "/api/camera/:token",
    async (req: Request, res: Response): Promise<void> => {
      const entry = cameraTokens.get(String(req.params.token));
      if (!entry || Date.now() > entry.expires) {
        res.status(404).json({ message: "Invalid or expired camera link" });
        return;
      }
      const stream = storage.getStream(entry.streamId);
      if (!stream) {
        res.status(404).json({ message: "Stream not found" });
        return;
      }
      res.json({
        streamId: entry.streamId,
        youtubeChannelId: stream.youtubeChannelId,
        status: stream.status,
        sourceType: stream.sourceType,
      });
    }
  );

  app.get(
    "/api/streams/:id/chat",
    requireAuth,
    async (req: Request, res: Response): Promise<void> => {
      const streamId = String(req.params.id);
      const chatId = getLiveChatId(streamId);
      if (!chatId) {
        res.json({ messages: [], hasChat: false });
        return;
      }
      try {
        const messages = await fetchLiveChat(streamId, chatId);
        res.json({ messages, hasChat: true });
      } catch (e: any) {
        res.status(400).json({ message: e.message });
      }
    }
  );

  app.get(
    "/api/camera/:token/chat",
    async (req: Request, res: Response): Promise<void> => {
      const entry = cameraTokens.get(String(req.params.token));
      if (!entry || Date.now() > entry.expires) {
        res.status(404).json({ message: "Invalid or expired camera link" });
        return;
      }
      const chatId = getLiveChatId(entry.streamId);
      if (!chatId) {
        res.json({ messages: [], hasChat: false });
        return;
      }
      try {
        const messages = await fetchLiveChat(entry.streamId, chatId);
        res.json({ messages, hasChat: true });
      } catch (e: any) {
        res.status(400).json({ message: e.message });
      }
    }
  );

  // ── Broadcast state ──────────────────────────────────────────────────────
  app.get("/api/broadcast", (_req: Request, res: Response): void => {
    res.json(broadcastState);
  });

  app.post("/api/broadcast", requireAuth, (req: Request, res: Response): void => {
    broadcastState = { ...broadcastState, ...req.body };
    broadcastGlobal("broadcast", broadcastState);

    // Propagate stream volume immediately (triggers fast FFmpeg restart on all active streams)
    if (req.body.globalStreamVolume !== undefined) {
      updateStreamVolume(broadcastState.globalStreamVolume);
    }

    updateStreamOverlays({
      newsActive:             broadcastState.newsActive,
      newsText:               broadcastState.newsText,
      newsTitle:              broadcastState.newsTitle,
      newsBgColor:            broadcastState.newsBgColor,
      newsStyle:              broadcastState.newsStyle,
      newsAnimation:          broadcastState.newsAnimation,
      newsPosition:           broadcastState.newsPosition,
      adActive:               broadcastState.adActive,
      adText:                 broadcastState.adText,
      adSub:                  broadcastState.adSub,
      adStyle:                broadcastState.adStyle,
      adPosition:             broadcastState.adPosition,
      breakActive:            broadcastState.breakActive,
      breakText:              broadcastState.breakText,
      breakStyle:             broadcastState.breakStyle,
      breakVideoUrl:          broadcastState.breakVideoUrl,
      breakVideoMode:         broadcastState.breakVideoMode,
      breakVideoPanX:         broadcastState.breakVideoPanX,
      breakVideoPanY:         broadcastState.breakVideoPanY,
      liveAudioMuted:         broadcastState.liveAudioMuted,
      breakVideoMuted:        broadcastState.breakVideoMuted,
      statsActive:            broadcastState.statsActive,
      statsPosition:          broadcastState.statsPosition,
      subsOverlayActive:      broadcastState.subsOverlayActive,
      subsStyle:              broadcastState.subsStyle,
      subsPosition:           broadcastState.subsPosition,
      subsGoal:               broadcastState.subsGoal,
      subChartActive:         broadcastState.subChartActive,
      subChartData:           broadcastState.subChartData,
      subChartPosition:       broadcastState.subChartPosition,
      mobileSubChartPosition: broadcastState.mobileSubChartPosition,
      subAlertActive:         broadcastState.subAlertActive,
      subAlertMessage:        broadcastState.subAlertMessage,
      chatBurnActive:         broadcastState.chatBurnActive,
      chatBurnStyle:          broadcastState.chatBurnStyle,
      chatBurnPosition:       broadcastState.chatBurnPosition,
      superChatMessages:      broadcastState.superChatMessages,
      guestNameActive:        broadcastState.guestNameActive,
      guestName:              broadcastState.guestName,
      guestTitle:             broadcastState.guestTitle,
      guestStyle:             broadcastState.guestStyle,
      guestPosition:          broadcastState.guestPosition,
      mobileGuestPosition:    broadcastState.mobileGuestPosition,
      bgGradientActive:       broadcastState.bgGradientActive,
      bgGradient1:            broadcastState.bgGradient1,
      bgGradient2:            broadcastState.bgGradient2,
      bgGradientOpacity:      broadcastState.bgGradientOpacity,
      mobileStatsPosition:    broadcastState.mobileStatsPosition,
      mobileSubsPosition:     broadcastState.mobileSubsPosition,
      mobileChatBurnPosition: broadcastState.mobileChatBurnPosition,
      mobileNewsPosition:     broadcastState.mobileNewsPosition,
      mobileAdPosition:       broadcastState.mobileAdPosition,
      statsScale:             broadcastState.statsScale,
      subsScale:              broadcastState.subsScale,
      chatBurnScale:          broadcastState.chatBurnScale,
      newsScale:              broadcastState.newsScale,
      adScale:                broadcastState.adScale,
      guestScale:             broadcastState.guestScale,
      subChartScale:          broadcastState.subChartScale,
      qrActive:               broadcastState.qrActive,
      qrUrl:                  broadcastState.qrUrl,
      qrTitle:                broadcastState.qrTitle,
      qrSize:                 broadcastState.qrSize,
      qrPosition:             broadcastState.qrPosition,
      featuredComment:        broadcastState.featuredComment,
      screenShareActive:      broadcastState.screenShareActive,
      screenShareX:           broadcastState.screenShareX,
      screenShareY:           broadcastState.screenShareY,
      screenShareW:           broadcastState.screenShareW,
      screenShareRadius:      broadcastState.screenShareRadius,
    });
    res.json(broadcastState);
  });

  // ── Music URL resolve + proxy ─────────────────────────────────────────────
  // Store the original source URL (not the CDN URL) — the CDN URL is session-
  // tied and returns 403 when fetched outside yt-dlp's own session. Instead,
  // re-invoke yt-dlp at proxy time and pipe its stdout straight to the client.
  const musicProxyTokens = new Map<string, { originalUrl: string; title: string }>();

  app.post("/api/music/resolve", requireAuth, async (req: Request, res: Response): Promise<void> => {
    const { url } = req.body as { url?: string };
    if (!url?.trim()) { res.status(400).json({ error: "url is required" }); return; }

    const { spawn } = await import("child_process");
    const { getCookiesArgs } = await import("./youtube-source");
    const cookieArgs = getCookiesArgs();

    // Only fetch the title — no CDN URL needed at resolve time
    const args = [
      "--get-title",
      "--no-playlist",
      "--no-check-certificate",
      "--socket-timeout", "20",
      "--extractor-args", "youtube:player_client=ios,mweb,android;formats=missing_pot",
      ...cookieArgs,
      url.trim(),
    ];

    let stdout = "";
    let stderr = "";

    const proc = spawn("yt-dlp", args);
    proc.stdout.on("data", (d: Buffer) => { stdout += d.toString(); });
    proc.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });

    proc.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") { res.status(500).json({ error: "yt-dlp is not installed on the server." }); }
      else { res.status(500).json({ error: err.message }); }
    });

    proc.on("close", (code: number | null) => {
      if (code !== 0) {
        const msg = stderr.includes("Sign in") ? "YouTube requires sign-in. Upload a cookies.txt file in the Cookies tab." :
                    stderr.includes("not a bot") ? "YouTube bot-detection triggered. Try uploading a cookies.txt file." :
                    `yt-dlp exited with code ${code}: ${stderr.slice(0, 300)}`;
        res.status(500).json({ error: msg });
        return;
      }

      const title = stdout.trim() || "Unknown Track";
      const token = crypto.randomUUID();
      musicProxyTokens.set(token, { originalUrl: url.trim(), title });
      // Auto-expire after 24 hours (token points to original URL, always fresh)
      setTimeout(() => musicProxyTokens.delete(token), 24 * 60 * 60 * 1000);

      res.json({ proxyUrl: `/api/music/proxy/${token}`, title });
    });
  });

  // Stream audio by piping yt-dlp stdout directly — avoids the 403 that occurs
  // when Node fetch() tries to use a session-tied CDN URL from a different session.
  // NOTE: no requireAuth here — the UUID token IS the credential. The audio element
  // uses crossOrigin="anonymous" so it sends no cookies; requireAuth would always 401.
  app.get("/api/music/proxy/:token", (req: Request, res: Response): void => {
    const entry = musicProxyTokens.get(String(req.params.token));
    if (!entry) {
      res.status(404).json({ error: "Track not found or session expired. Re-add the track." });
      return;
    }

    import("child_process").then(({ spawn }) => {
      import("./youtube-source").then(({ getCookiesArgs }) => {
        const cookieArgs = getCookiesArgs();
        const args = [
          "--no-playlist",
          "--format", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best",
          "--no-check-certificate",
          "--socket-timeout", "30",
          "--extractor-args", "youtube:player_client=ios,mweb,android;formats=missing_pot",
          "--output", "-",          // pipe audio bytes to stdout
          "--quiet",                // silence progress to stderr
          ...cookieArgs,
          entry.originalUrl,
        ];

        const ytdlp = spawn("yt-dlp", args);

        // Detect format from first chunk to set Content-Type
        let headersSent = false;
        const setHeaders = (chunk: Buffer) => {
          if (headersSent) return;
          headersSent = true;
          // Sniff magic bytes: ftyp M4A = 0x66747970, WebM = 0x1a45dfa3
          let ct = "audio/mp4";
          if (chunk.length >= 4 && chunk[0] === 0x1a && chunk[1] === 0x45) ct = "audio/webm";
          res.setHeader("Content-Type", ct);
          res.setHeader("Accept-Ranges", "none");
          res.setHeader("Access-Control-Allow-Origin", "*");
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("Transfer-Encoding", "chunked");
        };

        ytdlp.stdout.on("data", (chunk: Buffer) => {
          setHeaders(chunk);
          if (!res.writableEnded) res.write(chunk);
        });

        ytdlp.stderr.on("data", (d: Buffer) => {
          const line = d.toString();
          // Only log actual errors, not progress
          if (line.includes("ERROR") || line.includes("error")) {
            console.error("[music-proxy] yt-dlp:", line.trim());
          }
        });

        ytdlp.on("close", (code) => {
          if (!headersSent && !res.headersSent) {
            res.status(502).json({ error: code !== 0 ? "yt-dlp failed to stream audio. Check server logs." : "Empty audio stream." });
          } else if (!res.writableEnded) {
            res.end();
          }
        });

        ytdlp.on("error", (err: NodeJS.ErrnoException) => {
          if (!res.headersSent) {
            res.status(500).json({ error: err.code === "ENOENT" ? "yt-dlp is not installed." : err.message });
          }
        });

        // Kill yt-dlp when client disconnects (e.g. user pauses or closes tab)
        req.on("close", () => {
          if (!ytdlp.killed) ytdlp.kill("SIGTERM");
        });
      });
    });
  });

  // ── Break video upload ────────────────────────────────────────────────────
  app.post(
    "/api/upload/break-video",
    requireAuth,
    upload.single("video"),
    (req: Request, res: Response): void => {
      if (!req.file) {
        res.status(400).json({ message: "No video file provided or unsupported format." });
        return;
      }
      const fileUrl = `/api/uploads/${req.file.filename}`;
      res.json({ url: fileUrl, filename: req.file.filename, size: req.file.size });
    }
  );

  app.get("/api/uploads/:filename", (req: Request, res: Response): void => {
    const filename = path.basename(String(req.params.filename));
    const filePath = path.join(uploadDir, filename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ message: "File not found" });
      return;
    }
    res.sendFile(filePath);
  });

  // ── YouTube Cookies management ─────────────────────────────────────────────
  // Cookies are stored as cookies.txt (Netscape format) at <cwd>/cookies.txt.
  // They allow yt-dlp to bypass bot detection and age restrictions on YouTube.
  const cookiesUpload = multer({ dest: uploadDir });
  const cookiesPath = path.join(process.cwd(), "cookies.txt");

  app.get("/api/settings/cookies", requireAuth, (_req: Request, res: Response): void => {
    res.json({ configured: fs.existsSync(cookiesPath) });
  });

  app.post(
    "/api/settings/cookies",
    requireAuth,
    cookiesUpload.single("cookies"),
    (req: Request, res: Response): void => {
      if (!req.file) {
        res.status(400).json({ message: "No cookies file provided" });
        return;
      }
      // Move temp upload to the dedicated cookies.txt path
      fs.renameSync(req.file.path, cookiesPath);
      res.json({ ok: true, message: "Cookies saved — YouTube URLs will now use them" });
    }
  );

  app.delete("/api/settings/cookies", requireAuth, (_req: Request, res: Response): void => {
    if (fs.existsSync(cookiesPath)) fs.unlinkSync(cookiesPath);
    res.json({ ok: true, message: "Cookies removed" });
  });

  // ── TikTok Cookies management ──────────────────────────────────────────────
  // Separate cookies.txt for TikTok (tiktok.com domain cookies).
  // Used by streamlink (--http-cookie-jar) and yt-dlp (--cookies).
  const tikTokCookiesUpload = multer({ dest: uploadDir });
  const tikTokCookiesPath = path.join(process.cwd(), "tiktok-cookies.txt");

  app.get("/api/settings/tiktok-cookies", requireAuth, (_req: Request, res: Response): void => {
    res.json({ configured: fs.existsSync(tikTokCookiesPath) });
  });

  app.post(
    "/api/settings/tiktok-cookies",
    requireAuth,
    tikTokCookiesUpload.single("cookies"),
    (req: Request, res: Response): void => {
      if (!req.file) {
        res.status(400).json({ message: "No cookies file provided" });
        return;
      }
      fs.renameSync(req.file.path, tikTokCookiesPath);
      res.json({ ok: true, message: "TikTok cookies saved" });
    }
  );

  app.delete("/api/settings/tiktok-cookies", requireAuth, (_req: Request, res: Response): void => {
    if (fs.existsSync(tikTokCookiesPath)) fs.unlinkSync(tikTokCookiesPath);
    res.json({ ok: true, message: "TikTok cookies removed" });
  });

  // Use noServer:true for all WebSocket servers and route upgrades manually.
  // If multiple WebSocketServer instances share the same httpServer via the
  // `server` option, the ws library calls abortHandshake() when a path
  // doesn't match — destroying the socket before the correct server handles it.
  const wss    = new WebSocketServer({ noServer: true });
  const micWss = new WebSocketServer({ noServer: true });
  const camWss = new WebSocketServer({ noServer: true });
  const screenWss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (req, socket, head) => {
    const url = req.url ?? "";
    const pathname = url.split("?")[0];
    const route = (target: typeof wss) => {
      target.handleUpgrade(req, socket, head, (ws) => target.emit("connection", ws, req));
    };
    if (pathname === "/ws")         return route(wss);
    if (pathname === "/ws-mic")     return route(micWss);
    if (pathname === "/ws-cam")     return route(camWss);
    if (pathname === "/ws-screen")  return route(screenWss);
    socket.destroy();
  });

  wss.on("connection", (ws) => {
    addWSClient(ws);
    if (ws.readyState === ws.OPEN) {
      // Send current broadcast state so stage page syncs instantly
      ws.send(JSON.stringify({ type: "broadcast", streamId: null, data: broadcastState }));
      // Replay buffered logs for all active streams so a page-refresh doesn't lose history
      for (const [streamId, lines] of getStreamLogBuffers()) {
        for (const data of lines) {
          ws.send(JSON.stringify({ type: "log", streamId, data }));
        }
      }
    }
  });

  // ── /ws-mic — browser microphone → FFmpeg pipe:5 (PCM16 mono 44100 Hz) ──
  micWss.on("connection", (ws) => {
    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        feedMicAudio(data as Buffer);
      }
    });
  });

  // ── /ws-screen — browser screen-share JPEG frames → uiRenderer PIP ──────
  screenWss.on("connection", (ws) => {
    let authenticated = false;
    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        if (authenticated) setScreenShareFrameForAll(data as Buffer);
        return;
      }
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === "screen_auth" && msg.sessionId) {
          authenticated = true;
          ws.send(JSON.stringify({ type: "screen_auth_ok" }));
        }
      } catch {}
    });
    ws.on("close", () => { authenticated = false; });
  });

  // ── /ws-cam — browser camera WebM → FFmpeg stdin (pipe:0) ─────────────
  camWss.on("connection", (ws) => {
    let camStreamId: string | null = null;
    let authenticated = false;

    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        // Binary frames = WebM video chunks from MediaRecorder
        if (authenticated && camStreamId) {
          writeToBrowserCamera(camStreamId, data as Buffer);
        }
        return;
      }
      try {
        const msg = JSON.parse(data.toString());

        if (msg.type === "cam_auth") {
          const entry = cameraTokens.get(String(msg.token));
          if (!entry || Date.now() > entry.expires) {
            ws.send(JSON.stringify({ type: "cam_auth_fail", message: "Invalid or expired camera link" }));
            return;
          }
          authenticated = true;
          camStreamId = entry.streamId;
          const stream = storage.getStream(entry.streamId);
          ws.send(JSON.stringify({
            type: "cam_auth_ok",
            streamId: entry.streamId,
            streamStatus: stream?.status || "idle",
          }));
          return;
        }

        if (!authenticated || !camStreamId) return;

        if (msg.type === "cam_start") {
          browserCameraStreams.add(camStreamId);
          const stream = storage.getStream(camStreamId);
          if (stream) {
            // Always (re)start so the stream uses the browser camera as its source.
            // startStream() calls stopStream() first, handling any already-running state.
            startStream(camStreamId).catch((e: any) => {
              ws.send(JSON.stringify({ type: "cam_error", message: e.message }));
            });
          }
        }

        if (msg.type === "cam_stop") {
          browserCameraStreams.delete(camStreamId);
          stopStream(camStreamId);
          ws.send(JSON.stringify({ type: "cam_stopped" }));
        }
      } catch {}
    });

    ws.on("close", () => {
      if (camStreamId) {
        browserCameraStreams.delete(camStreamId);
        stopStream(camStreamId);
      }
    });
  });

  // ── AI Assistant ─────────────────────────────────────────────────────────
  app.post("/api/ai-assistant", requireAuth, async (req: Request, res: Response): Promise<void> => {
    const { messages: history, streams: clientStreams } = req.body as {
      messages: Array<{ role: "user" | "assistant"; content: string }>;
      streams?: Array<{ id: string; status: string; sourceType: string; tiktokUsername?: string }>;
    };

    if (!history || history.length === 0) {
      res.status(400).json({ error: "No messages provided" });
      return;
    }

    // Build context block about current broadcast state + streams
    const stateSnippet = JSON.stringify({
      broadcastState: {
        newsActive: broadcastState.newsActive, newsText: broadcastState.newsText, newsStyle: broadcastState.newsStyle, newsAnimation: broadcastState.newsAnimation,
        adActive: broadcastState.adActive, adText: broadcastState.adText, adStyle: broadcastState.adStyle,
        breakActive: broadcastState.breakActive, breakStyle: broadcastState.breakStyle,
        statsActive: broadcastState.statsActive,
        subsOverlayActive: broadcastState.subsOverlayActive,
        chatBurnActive: broadcastState.chatBurnActive,
        bgGradientActive: broadcastState.bgGradientActive,
        qrActive: broadcastState.qrActive, qrUrl: broadcastState.qrUrl, qrTitle: broadcastState.qrTitle,
        guestNameActive: broadcastState.guestNameActive, guestName: broadcastState.guestName,
        globalStreamVolume: broadcastState.globalStreamVolume,
      },
      streams: (clientStreams ?? storage.getStreams()).map((s: any) => ({
        id: s.id, status: s.status, sourceType: s.sourceType,
        tiktokUsername: s.tiktokUsername || undefined,
        youtubeSourceUrl: s.youtubeSourceUrl || undefined,
      })),
      streamLogs: (() => {
        const logs: Record<string, string[]> = {};
        const bufs = getStreamLogBuffers();
        for (const [id, lines] of Object.entries(bufs)) {
          logs[id] = (lines as string[]).slice(-20);
        }
        return logs;
      })(),
    }, null, 2);

    const systemWithContext = SYSTEM_PROMPT + `\n\n## CURRENT STATE\n\`\`\`json\n${stateSnippet}\n\`\`\``;

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");

    try {
      const stream = await getOpenAI().chat.completions.create({
        model: "gpt-4o",
        messages: [
          { role: "system", content: systemWithContext },
          ...history,
        ],
        stream: true,
        max_tokens: 1024,
      });

      let fullText = "";
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta?.content ?? "";
        if (delta) {
          fullText += delta;
          res.write(`data: ${JSON.stringify({ type: "delta", text: delta })}\n\n`);
        }
      }

      // Parse and execute actions from the response
      const actionsMatch = fullText.match(/```actions\n([\s\S]*?)```/);
      const executedActions: string[] = [];

      if (actionsMatch) {
        try {
          const actions: any[] = JSON.parse(actionsMatch[1]);

          for (const act of actions) {
            if (act.action === "broadcast" && act.patch) {
              broadcastState = { ...broadcastState, ...act.patch };
              broadcastGlobal("broadcast", broadcastState);
              updateStreamOverlays({
                newsActive: broadcastState.newsActive, newsText: broadcastState.newsText, newsTitle: broadcastState.newsTitle,
                newsBgColor: broadcastState.newsBgColor, newsStyle: broadcastState.newsStyle, newsAnimation: broadcastState.newsAnimation,
                newsPosition: broadcastState.newsPosition, newsScale: broadcastState.newsScale, mobileNewsPosition: broadcastState.mobileNewsPosition,
                adActive: broadcastState.adActive, adText: broadcastState.adText, adSub: broadcastState.adSub,
                adStyle: broadcastState.adStyle, adPosition: broadcastState.adPosition, adScale: broadcastState.adScale, mobileAdPosition: broadcastState.mobileAdPosition,
                breakActive: broadcastState.breakActive, breakText: broadcastState.breakText,
                breakStyle: broadcastState.breakStyle, breakVideoUrl: broadcastState.breakVideoUrl,
                liveAudioMuted: broadcastState.liveAudioMuted, breakVideoMuted: broadcastState.breakVideoMuted,
                statsActive: broadcastState.statsActive, statsPosition: broadcastState.statsPosition,
                statsScale: broadcastState.statsScale, mobileStatsPosition: broadcastState.mobileStatsPosition,
                subsOverlayActive: broadcastState.subsOverlayActive, subsStyle: broadcastState.subsStyle,
                subsPosition: broadcastState.subsPosition, subsGoal: broadcastState.subsGoal,
                subsScale: broadcastState.subsScale, mobileSubsPosition: broadcastState.mobileSubsPosition,
                subChartActive: broadcastState.subChartActive, subChartData: broadcastState.subChartData,
                subChartPosition: broadcastState.subChartPosition, subChartScale: broadcastState.subChartScale,
                mobileSubChartPosition: broadcastState.mobileSubChartPosition,
                subAlertActive: broadcastState.subAlertActive, subAlertMessage: broadcastState.subAlertMessage,
                chatBurnActive: broadcastState.chatBurnActive, chatBurnStyle: broadcastState.chatBurnStyle,
                chatBurnPosition: broadcastState.chatBurnPosition, chatBurnScale: broadcastState.chatBurnScale,
                mobileChatBurnPosition: broadcastState.mobileChatBurnPosition,
                superChatMessages: broadcastState.superChatMessages,
                guestNameActive: broadcastState.guestNameActive, guestName: broadcastState.guestName,
                guestTitle: broadcastState.guestTitle, guestStyle: broadcastState.guestStyle,
                guestPosition: broadcastState.guestPosition, guestScale: broadcastState.guestScale,
                mobileGuestPosition: broadcastState.mobileGuestPosition,
                bgGradientActive: broadcastState.bgGradientActive, bgGradient1: broadcastState.bgGradient1,
                bgGradient2: broadcastState.bgGradient2, bgGradientOpacity: broadcastState.bgGradientOpacity,
                qrActive: broadcastState.qrActive, qrUrl: broadcastState.qrUrl, qrTitle: broadcastState.qrTitle, qrSize: broadcastState.qrSize,
                qrPosition: broadcastState.qrPosition,
              });
              if (act.patch.globalStreamVolume !== undefined) updateStreamVolume(act.patch.globalStreamVolume);
              executedActions.push("broadcast");
            } else if (act.action === "stream_start" && act.streamId) {
              startStream(String(act.streamId)).catch(() => {});
              executedActions.push(`stream_start:${act.streamId}`);
            } else if (act.action === "stream_stop" && act.streamId) {
              stopStream(String(act.streamId));
              executedActions.push(`stream_stop:${act.streamId}`);
            } else if (act.action === "stream_restart" && act.streamId) {
              restartStream(String(act.streamId));
              executedActions.push(`stream_restart:${act.streamId}`);
            } else if (act.action === "stream_mute" && act.streamId) {
              toggleMute(String(act.streamId), act.muted ?? true);
              executedActions.push(`stream_mute:${act.streamId}`);
            } else if (act.action === "schedule" && act.delayMs && act.then) {
              const delay = Math.min(Number(act.delayMs), 3_600_000);
              const scheduled = act.then;
              setTimeout(() => {
                if (scheduled.action === "broadcast" && scheduled.patch) {
                  broadcastState = { ...broadcastState, ...scheduled.patch };
                  broadcastGlobal("broadcast", broadcastState);
                  updateStreamOverlays(scheduled.patch);
                }
              }, delay);
              executedActions.push(`schedule:${delay}ms`);
            }
          }
        } catch {}
      }

      res.write(`data: ${JSON.stringify({ type: "done", executedActions })}\n\n`);
      res.end();
    } catch (err: any) {
      res.write(`data: ${JSON.stringify({ type: "error", error: err.message ?? "AI error" })}\n\n`);
      res.end();
    }
  });

  startLiveCountPolling();
  httpServer.on("close", stopLiveCountPolling);
}
