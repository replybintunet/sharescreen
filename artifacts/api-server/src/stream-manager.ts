import { ChildProcess, spawn } from "child_process";
import { storage } from "./storage";
import { logger } from "./lib/logger";
import { getTikTokStreamUrl } from "./tiktok-extractor";
import { getYouTubeStreamUrl, getYouTubeVideoDirectUrl, downloadYouTubeVideoToTemp } from "./youtube-source";
import type { WebSocket } from "ws";
import type { StreamConfig } from "./schema";
import { OverlayRenderer, defaultOverlayState, type OverlayState } from "./overlay-renderer";
import path from "path";
import fs from "fs";

// ── MicAudioPipe ──────────────────────────────────────────────────────────────
// Maintains a continuous PCM16 mono 44100 Hz audio stream to FFmpeg pipe:5.
// Silence is written when no browser mic data is available; real PCM16 audio
// when the control-room operator has the mic enabled.
class MicAudioPipe {
  private buf: Buffer;
  private writePos = 0;
  private readPos = 0;
  private intervalId: NodeJS.Timeout | null = null;

  static readonly INTERVAL_MS = 50;
  // 50 ms of mono PCM16 at 44100 Hz = 44100 * 0.05 * 2 = 4410 bytes
  static readonly CHUNK_BYTES = Math.floor(44100 * 0.05) * 2;
  // 4-second ring buffer capacity
  static readonly CAPACITY = 44100 * 2 * 4;

  constructor() {
    this.buf = Buffer.alloc(MicAudioPipe.CAPACITY);
  }

  feed(pcm: Buffer) {
    const cap = MicAudioPipe.CAPACITY;
    // Drop oldest bytes when overflow would occur
    if (this.writePos - this.readPos + pcm.byteLength > cap) {
      this.readPos = this.writePos - cap + pcm.byteLength;
    }
    for (let i = 0; i < pcm.byteLength; i++) {
      this.buf[(this.writePos + i) % cap] = pcm[i];
    }
    this.writePos += pcm.byteLength;
  }

  startWritingTo(dest: NodeJS.WritableStream) {
    const chunkBytes = MicAudioPipe.CHUNK_BYTES;
    const cap = MicAudioPipe.CAPACITY;
    this.intervalId = setInterval(() => {
      if (!(dest as any).writable) return;
      const available = this.writePos - this.readPos;
      const out = Buffer.allocUnsafe(chunkBytes);
      if (available >= chunkBytes) {
        for (let i = 0; i < chunkBytes; i++) {
          out[i] = this.buf[(this.readPos + i) % cap];
        }
        this.readPos += chunkBytes;
      } else {
        out.fill(0); // silence when buffer is empty
      }
      try { (dest as any).write(out); } catch {}
    }, MicAudioPipe.INTERVAL_MS);
  }

  stop() {
    if (this.intervalId) { clearInterval(this.intervalId); this.intervalId = null; }
  }
}

// Global mic audio distribution — one MicAudioPipe per active FFmpeg process
const activeMicPipes = new Set<MicAudioPipe>();
export function feedMicAudio(pcm: Buffer): void {
  activeMicPipes.forEach((p) => p.feed(pcm));
}

// ── VolumeControlPipe ──────────────────────────────────────────────────────────
// Maintains a continuous f32le stereo 44100 Hz audio stream to FFmpeg pipe:6.
// All samples equal `gain` (0.0 = silence / muted, 1.0 = full pass-through).
// FFmpeg's `amultiply` filter multiplies source audio sample-by-sample by this
// signal — allowing real-time volume/mute control with ZERO stream reconnection.
class VolumeControlPipe {
  private gain: number;
  private intervalId: NodeJS.Timeout | null = null;

  // 50 ms of stereo f32le at 44100 Hz = 2205 frames × 2 ch × 4 bytes = 17640 bytes
  static readonly INTERVAL_MS = 50;
  static readonly CHUNK_FRAMES = Math.floor(44100 * 0.05);
  static readonly CHUNK_BYTES = VolumeControlPipe.CHUNK_FRAMES * 2 * 4;

  constructor(initialGain: number) {
    this.gain = Math.max(0, Math.min(1, initialGain));
  }

  setGain(g: number) {
    this.gain = Math.max(0, Math.min(1, g));
  }

  startWritingTo(dest: NodeJS.WritableStream) {
    const frames = VolumeControlPipe.CHUNK_FRAMES;
    const chunkBytes = VolumeControlPipe.CHUNK_BYTES;
    this.intervalId = setInterval(() => {
      if (!(dest as any).writable) return;
      const buf = Buffer.allocUnsafe(chunkBytes);
      const g = this.gain;
      for (let i = 0; i < frames * 2; i++) {
        buf.writeFloatLE(g, i * 4);
      }
      try { (dest as any).write(buf); } catch {}
    }, VolumeControlPipe.INTERVAL_MS);
  }

  stop() {
    if (this.intervalId) { clearInterval(this.intervalId); this.intervalId = null; }
  }
}

function computeGain(streamMuted: boolean, liveAudioMuted: boolean, vol: number): number {
  if (streamMuted || liveAudioMuted) return 0;
  return Math.max(0, Math.min(1, vol / 100));
}

function updateAllVolumeGains(): void {
  activeStreams.forEach((proc, streamId) => {
    if (!proc.volumePipe) return;
    const stream = storage.getStream(streamId);
    const gain = computeGain(stream?.muted ?? false, currentOverlayState.liveAudioMuted, globalStreamVolume);
    proc.volumePipe.setGain(gain);
  });
}

// Browser camera streams — tracks which streams use __browser__ as camera input
export const browserCameraStreams = new Set<string>();

// Browser camera stdin pipes (streamId → FFmpeg stdin writable stream)
const browserCameraPipes = new Map<string, NodeJS.WritableStream>();
// Pre-start buffer: accumulates WebM chunks (including init segment) before FFmpeg spawns
const browserCameraBuffers = new Map<string, Buffer[]>();
export function writeToBrowserCamera(streamId: string, data: Buffer): boolean {
  const pipe = browserCameraPipes.get(streamId);
  if (!pipe) {
    // FFmpeg not started yet — buffer so the init segment isn't lost
    const arr = browserCameraBuffers.get(streamId) ?? [];
    arr.push(data);
    browserCameraBuffers.set(streamId, arr);
    return false;
  }
  try { (pipe as any).write(data); return true; } catch { return false; }
}

// Global stream source volume (0–100). Controlled live via VolumeControlPipe — no restart.
let globalStreamVolume = 100;
export function updateStreamVolume(vol: number): void {
  globalStreamVolume = Math.max(0, Math.min(100, Math.round(vol)));
  updateAllVolumeGains();
}

interface StreamProcess {
  ffmpegProcess?: ChildProcess;
  bgRenderer?: OverlayRenderer;
  uiRenderer?: OverlayRenderer;
  micPipe?: MicAudioPipe;
  volumePipe?: VolumeControlPipe; // f32le gain signal to FFmpeg pipe:6 (no-restart volume/mute)
  breakDecoder?: ChildProcess;   // secondary FFmpeg decoding break video → pipe:4 RGBA frames
  muted: boolean;
  autoRestart: boolean;
  watchdog?: NodeJS.Timeout;
  stallWatchdog?: NodeJS.Timeout;
  inputUrl?: string;
  sourceType?: string;
  urlExpired?: boolean;
}

// ── URL cache: reuse recently resolved URLs to skip 20-35s re-resolution on restart ──
interface CachedUrl {
  url: string;
  sourceType: "tiktok" | "youtube" | "camera";
  resolvedAt: number;
}
const URL_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const urlCache = new Map<string, CachedUrl>();

// ── Break video overrides: when a break is active with a video URL, the stream
//    restarts using this URL as its input source (replaces TikTok/YouTube live).
//    Cleared when break ends, triggering another restart back to live source.
const breakVideoOverrides = new Map<string, string>();

function getCachedUrl(streamId: string): CachedUrl | null {
  const entry = urlCache.get(streamId);
  if (!entry) return null;
  if (Date.now() - entry.resolvedAt > URL_CACHE_TTL_MS) {
    urlCache.delete(streamId);
    return null;
  }
  return entry;
}

const activeStreams = new Map<string, StreamProcess>();
const wsClients = new Set<WebSocket>();

let currentOverlayState: OverlayState = defaultOverlayState();

const cameraLinks = new Map<string, string>();
export function setCameraLink(streamId: string, url: string) { cameraLinks.set(streamId, url); }
export function clearCameraLink(streamId: string) { cameraLinks.delete(streamId); }

export function addWSClient(ws: WebSocket) {
  wsClients.add(ws);
  ws.on("close", () => wsClients.delete(ws));
}

export function broadcastGlobal(type: string, data: any) {
  const json = JSON.stringify({ type, streamId: null, data });
  wsClients.forEach((ws) => {
    if (ws.readyState === ws.OPEN) ws.send(json);
  });
}

export function broadcastStream(streamId: string, type: string, data: any) {
  broadcast({ type, streamId, data });
}

function broadcast(msg: { type: string; streamId: string; data: any }) {
  const json = JSON.stringify(msg);
  wsClients.forEach((ws) => {
    if (ws.readyState === ws.OPEN) ws.send(json);
  });
}

const streamLogBuffers = new Map<string, string[]>();
const LOG_BUFFER_SIZE = 50;

function sendLog(streamId: string, line: string) {
  const timestamp = new Date().toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const data = `[${timestamp}] ${line}`;
  if (!streamLogBuffers.has(streamId)) streamLogBuffers.set(streamId, []);
  const buf = streamLogBuffers.get(streamId)!;
  buf.push(data);
  if (buf.length > LOG_BUFFER_SIZE) buf.shift();
  broadcast({ type: "log", streamId, data });
}

export function getStreamLogBuffers(): Map<string, string[]> {
  return streamLogBuffers;
}

function sendStatus(streamId: string, status: string) {
  storage.updateStream(streamId, { status: status as any });
  broadcast({ type: "status", streamId, data: status });
}

function isYouTubeUrl(url: string): boolean {
  return /youtube\.com|youtu\.be/.test(url);
}

export function updateStreamOverlays(patch: Partial<OverlayState>) {
  const prevBreakActive = currentOverlayState.breakActive;
  const prevBreakVideoUrl = currentOverlayState.breakVideoUrl ?? "";
  const prevBreakVideoMode = currentOverlayState.breakVideoMode ?? "live-bg";
  const prevBreakVideoPanX = currentOverlayState.breakVideoPanX ?? 50;
  const prevBreakVideoPanY = currentOverlayState.breakVideoPanY ?? 50;
  const prevLiveAudioMuted = currentOverlayState.liveAudioMuted;

  currentOverlayState = { ...currentOverlayState, ...patch };

  const nowBreakActive = currentOverlayState.breakActive;
  const nowBreakVideoUrl = currentOverlayState.breakVideoUrl ?? "";
  const nowBreakVideoMode = currentOverlayState.breakVideoMode ?? "live-bg";
  const nowBreakVideoPanX = currentOverlayState.breakVideoPanX ?? 50;
  const nowBreakVideoPanY = currentOverlayState.breakVideoPanY ?? 50;

  // ── Break video transitions — secondary FFmpeg decoder (NO stream reconnection) ──
  // ONLY activates when breakStyle === "Video Play". Other styles (Countdown, Wave,
  // Glass, etc.) render exclusively via the canvas — starting the decoder for them
  // would override their canvas frames with the external frame buffer.
  const nowBreakStyle = currentOverlayState.breakStyle;
  const isVideoPlayStyle = nowBreakStyle === "Video Play" || nowBreakStyle === "Video";

  // Restart decoder when URL, mode, or pan values change (mode/pan are baked into the FFmpeg filter)
  const breakVideoChanged =
    isVideoPlayStyle &&
    (nowBreakActive && nowBreakVideoUrl) &&
    (!prevBreakActive ||
      nowBreakVideoUrl !== prevBreakVideoUrl ||
      nowBreakVideoMode !== prevBreakVideoMode ||
      nowBreakVideoPanX !== prevBreakVideoPanX ||
      nowBreakVideoPanY !== prevBreakVideoPanY);
  const breakJustEnded = !nowBreakActive && prevBreakActive;

  if (breakVideoChanged) {
    const streamIds = [...activeStreams.keys()];
    const mode = currentOverlayState.breakVideoMode ?? "live-bg";
    const isHTTP = nowBreakVideoUrl.startsWith("http://") || nowBreakVideoUrl.startsWith("https://");

    const startDecoderOnAll = (resolvedUrl: string) => {
      const px = currentOverlayState.breakVideoPanX ?? 50;
      const py = currentOverlayState.breakVideoPanY ?? 50;
      streamIds.forEach((id) => {
        if (activeStreams.has(id)) startBreakDecoder(id, resolvedUrl, mode, px, py);
      });
    };

    if (isHTTP && isYouTubeUrl(nowBreakVideoUrl)) {
      const ytUrl = nowBreakVideoUrl;

      const applyVideo = (pathOrUrl: string, forceLoop = false) => {
        if (currentOverlayState.breakActive && currentOverlayState.breakVideoUrl === ytUrl) {
          const px = currentOverlayState.breakVideoPanX ?? 50;
          const py = currentOverlayState.breakVideoPanY ?? 50;
          logger.info({ pathOrUrl, forceLoop }, "Break video: ready, starting decoder");
          streamIds.forEach((id) => sendLog(id, `Break video: starting playback`));
          streamIds.forEach((id) => {
            if (activeStreams.has(id)) startBreakDecoder(id, pathOrUrl, mode, px, py, forceLoop);
          });
        } else {
          logger.info({ pathOrUrl }, "Break video: ready but break no longer active — skipping");
        }
      };

      // Phase 1 — try HLS streaming (fast; works when URL is a YouTube live stream)
      logger.info({ url: ytUrl }, "Break video: resolving YouTube URL (trying live HLS first)");
      streamIds.forEach((id) => sendLog(id, `Break video: resolving YouTube URL…`));
      getYouTubeStreamUrl(ytUrl)
        .then((streamUrl) => {
          logger.info({ streamUrl }, "Break video: got live HLS URL — using streaming mode");
          streamIds.forEach((id) => sendLog(id, `Break video: live stream detected — starting playback`));
          applyVideo(streamUrl, false);
        })
        .catch(() => {
          // Phase 2 — not a live stream; try getting the direct CDN video URL (instant, no download)
          logger.info({ url: ytUrl }, "Break video: not a live stream, trying direct CDN URL");
          streamIds.forEach((id) => sendLog(id, `Break video: fetching direct video URL…`));
          getYouTubeVideoDirectUrl(ytUrl)
            .then((cdnUrl) => {
              logger.info("Break video: got direct CDN URL — starting looping playback");
              streamIds.forEach((id) => sendLog(id, `Break video: URL resolved — starting playback`));
              applyVideo(cdnUrl, true); // forceLoop=true: CDN URLs support seek/loop
            })
            .catch((cdnErr) => {
              // Phase 3 — CDN URL also failed (restricted/private); fall back to full download
              logger.warn({ err: cdnErr.message }, "Break video: CDN URL failed, falling back to download");
              streamIds.forEach((id) => sendLog(id, `Break video: ${cdnErr.message.includes("cookies") ? cdnErr.message : "downloading video (may take 1–2 min on first load, cached after)…"}`));
              downloadYouTubeVideoToTemp(ytUrl, (msg) => {
                streamIds.forEach((id) => sendLog(id, `Break video: ${msg}`));
              })
                .then((filePath) => applyVideo(filePath, false))
                .catch((dlErr) => {
                  logger.error({ err: dlErr.message }, "Break video: all strategies failed");
                  streamIds.forEach((id) => sendLog(id, `Break video error: ${dlErr.message}`));
                });
            });
        });
    } else if (isHTTP) {
      logger.info({ url: nowBreakVideoUrl }, "Break video: starting decoder (HTTP source)");
      startDecoderOnAll(nowBreakVideoUrl);
    } else {
      // Local upload — resolve absolute path from uploads directory
      const filename = path.basename(nowBreakVideoUrl.replace(/^\/api\/uploads\//, ""));
      const filePath = path.join(process.cwd(), "uploads", filename);
      if (fs.existsSync(filePath)) {
        logger.info({ filePath }, "Break video: starting decoder (local file)");
        startDecoderOnAll(filePath);
      } else {
        logger.warn({ filePath }, "Break video file not found on disk");
        streamIds.forEach((id) => sendLog(id, `Break video: file not found — ${filename}`));
      }
    }
  } else if (breakJustEnded) {
    // Break ended — stop secondary decoders only if Video Play was active.
    // For other styles the decoder was never started, so there's nothing to stop.
    const streamIds = [...activeStreams.keys()];
    streamIds.forEach((id) => {
      breakVideoOverrides.delete(id);
      stopBreakDecoder(id); // no-op if decoder wasn't running
    });
    logger.info("Break ended — secondary decoders stopped, UI renderer resumed");
  } else if (nowBreakActive && !isVideoPlayStyle) {
    // Style changed away from Video Play while break is active — stop any running decoder
    // so the canvas (Countdown/Wave/etc.) is no longer overridden by external frames.
    const streamIds = [...activeStreams.keys()];
    const anyRunning = streamIds.some((id) => !!activeStreams.get(id)?.breakDecoder);
    if (anyRunning) {
      streamIds.forEach((id) => stopBreakDecoder(id));
      logger.info({ nowBreakStyle }, "Break style changed away from Video Play — decoder stopped");
    }
  }

  // When liveAudioMuted changes, update all VolumeControlPipes instantly — no reconnection.
  if (currentOverlayState.liveAudioMuted !== prevLiveAudioMuted) {
    updateAllVolumeGains();
  }

  activeStreams.forEach((proc) => {
    proc.bgRenderer?.updateState(currentOverlayState);
    proc.uiRenderer?.updateState(currentOverlayState);
  });
}

function buildFFmpegArgs(
  stream: StreamConfig,
  inputUrl: string,
  outputs: string[],
  sourceType: string,
): string[] {
  const fps = parseInt(stream.fps);
  const isVertical = stream.ratio === "mobile";
  const isHDQuality = stream.quality === "best" || stream.quality === "720p";

  const scaleW = isVertical ? (isHDQuality ? 720 : 480) : (isHDQuality ? 1280 : 854);
  const scaleH = isVertical ? (isHDQuality ? 1280 : 854) : (isHDQuality ? 720 : 480);

  // ── Bitrate ladder ────────────────────────────────────────────────────────
  let bitrate = "1200k";
  let maxrate = "1500k";
  let bufsize = "1200k";

  if (stream.quality === "best") {
    bitrate = "1500k"; maxrate = "1800k"; bufsize = "1500k";
  } else if (stream.quality === "720p") {
    bitrate = "1200k"; maxrate = "1500k"; bufsize = "1200k";
  } else {
    bitrate = "800k"; maxrate = "1000k"; bufsize = "800k";
  }

  // Browser camera (__browser__) reads from stdin (pipe:0).
  // ALL non-browser camera sources (local v4l2/avfoundation devices AND RTSP/HTTP
  // cameras) are treated as "no guaranteed audio track".  Using the local-camera
  // audio path (silence fallback + mic only) prevents the FFmpeg filter graph from
  // failing with "Stream specifier 0:a matches no streams" on cameras that have no
  // audio track (which is the majority of IP/RTSP cameras).
  const isBrowserCamera = sourceType === "camera" && inputUrl === "__browser__";
  const isLocalCamera = !isBrowserCamera && sourceType === "camera";

  const args: string[] = ["-loglevel", "warning"];

  // ── Input 0: live source (or browser camera) ──────────────────────────────
  if (isBrowserCamera) {
    // ── Browser camera: read stream from stdin (pipe:0) ──────────────────────
    // MediaRecorder sends binary chunks via WebSocket; the backend pipes them to
    // FFmpeg stdin.  Omit -f so FFmpeg auto-detects the container — this covers
    // both WebM (Chrome/Android) and MP4 (Safari/iOS) without needing to know
    // the client's codec in advance.  Give FFmpeg enough probe budget to parse
    // the container header before it starts decoding.
    args.push(
      "-analyzeduration", "5000000",
      "-probesize", "500000",
      "-thread_queue_size", "4096",
      "-i", "pipe:0",
    );
  } else if (sourceType === "camera") {
    const isNetworkUrl = !isLocalCamera;
    if (isNetworkUrl) {
      args.push(
        "-reconnect", "1",
        "-reconnect_streamed", "1",
        "-reconnect_on_network_error", "1",
        "-reconnect_delay_max", "5",
        "-rw_timeout", "10000000",
        "-thread_queue_size", "4096",
        "-fflags", "+discardcorrupt",
        "-i", inputUrl,
      );
    } else {
      const isWin = process.platform === "win32";
      const isMac = process.platform === "darwin";
      if (isWin) {
        args.push("-f", "dshow", "-thread_queue_size", "4096", "-i", `video=${inputUrl}`);
      } else if (isMac) {
        args.push("-f", "avfoundation", "-framerate", String(fps), "-thread_queue_size", "4096", "-i", inputUrl);
      } else {
        args.push("-f", "v4l2", "-framerate", String(fps), "-thread_queue_size", "4096", "-i", inputUrl);
      }
    }
  } else if (sourceType === "break") {
    // Break video — loop indefinitely as a replacement for the live source
    const isHttp = inputUrl.startsWith("http://") || inputUrl.startsWith("https://");
    if (isHttp) {
      args.push(
        "-stream_loop", "-1",
        "-reconnect", "1",
        "-reconnect_streamed", "1",
        "-reconnect_on_network_error", "1",
        "-reconnect_delay_max", "5",
        "-thread_queue_size", "4096",
        "-i", inputUrl,
      );
    } else {
      args.push(
        "-stream_loop", "-1",
        "-thread_queue_size", "4096",
        "-i", inputUrl,
      );
    }
  } else if (sourceType === "youtube") {
    args.push(
      "-reconnect", "1",
      "-reconnect_streamed", "1",
      "-reconnect_on_network_error", "1",
      "-reconnect_at_eof", "1",
      "-reconnect_delay_max", "5",
      "-rw_timeout", "10000000",
      "-thread_queue_size", "4096",
      // genpts: regenerate timestamps on reconnect so PTS discontinuities
      // don't stall the filter graph and cause a visible cut.
      "-fflags", "+genpts+discardcorrupt",
      "-user_agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "-i", inputUrl,
    );
  } else {
    // TikTok HLS
    args.push(
      "-reconnect", "1",
      "-reconnect_streamed", "1",
      "-reconnect_on_network_error", "1",
      "-reconnect_at_eof", "1",
      "-reconnect_delay_max", "5",
      "-rw_timeout", "10000000",
      "-user_agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "-referer", "https://www.tiktok.com/",
      "-thread_queue_size", "4096",
      // genpts: regenerate timestamps on reconnect so PTS discontinuities
      // don't stall the filter graph and cause a visible cut.
      "-fflags", "+genpts+discardcorrupt",
      "-i", inputUrl,
    );
  }

  // ── Input 1: lavfi black video — the "never-dies" fallback ───────────────
  args.push(
    "-f", "lavfi",
    "-thread_queue_size", "64",
    "-i", `color=c=black:size=${scaleW}x${scaleH}:rate=${fps}`,
  );

  // ── Input 2: lavfi silence — audio fallback ───────────────────────────────
  args.push(
    "-f", "lavfi",
    "-thread_queue_size", "64",
    "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
  );

  // ── Input 3: background gradient raw-RGBA pipe (fd 3) ────────────────────
  args.push(
    "-f", "rawvideo",
    "-pix_fmt", "rgba",
    "-video_size", `${scaleW}x${scaleH}`,
    "-framerate", "10",
    "-thread_queue_size", "512",
    "-i", "pipe:3",
  );

  // ── Input 4: UI overlay raw-RGBA pipe (fd 4) ──────────────────────────────
  args.push(
    "-f", "rawvideo",
    "-pix_fmt", "rgba",
    "-video_size", `${scaleW}x${scaleH}`,
    "-framerate", "10",
    "-thread_queue_size", "512",
    "-i", "pipe:4",
  );

  // ── Input 5: browser mic audio — PCM16 mono 44100 Hz via pipe:5 ──────────
  // MicAudioPipe continuously writes silence (or real PCM16 when the control-room
  // operator has the mic enabled). This input is always present so the filter
  // graph stays consistent and no FFmpeg restart is needed to toggle mic on/off.
  args.push(
    "-f", "s16le",
    "-ar", "44100",
    "-ac", "1",
    "-thread_queue_size", "4096",
    "-i", "pipe:5",
  );

  // ── Input 6: volume control signal — f32le stereo 44100 Hz via pipe:6 ────
  // VolumeControlPipe writes constant-amplitude samples (0.0 = muted, 1.0 = full).
  // amultiply in the filter graph multiplies source audio sample-by-sample by this
  // signal, enabling real-time volume/mute with ZERO stream reconnection.
  args.push(
    "-f", "f32le",
    "-ar", "44100",
    "-ac", "2",
    "-thread_queue_size", "512",
    "-i", "pipe:6",
  );

  args.push(
    "-threads", "2",
    "-max_muxing_queue_size", "1024",
  );

  // ── Filter graph ──────────────────────────────────────────────────────────
  //
  // Video chain:
  //   [0:v] live source  → scale + letterbox (yuva420p with transparent bars) → [_src]
  //   [1:v] lavfi black  → always-on base layer
  //   [3:v] bg gradient  → overlay behind video                               → [_composed]
  //   [4:v] UI overlay   → chat/news/stats on top                             → [_final]
  //
  // Audio chain:
  //   Source volume applied via `volume=X` filter (X from globalStreamVolume).
  //   When muted, source volume = 0 but mic pipe (pipe:5) still contributes.
  //   mic pipe is always present; silence when inactive, real PCM16 when active.
  //   isLocalCamera: source has no audio — silence fallback + mic only.

  // Mic noise reduction: highpass removes low-frequency rumble, noise gate suppresses
  // background noise between words. Applied before mixing so it doesn't affect source audio.
  const micClean = `[5:a]highpass=f=80,agate=threshold=0.015:ratio=8:attack=0.01:release=0.15[_mic]`;

  // Volume is controlled dynamically via VolumeControlPipe on pipe:6 — no restart needed.
  // [6:a] is a constant-amplitude f32le stereo signal; amultiply scales source audio by it.
  let audioFilter: string;
  if (isLocalCamera) {
    // Local v4l2/avfoundation device has no audio track — silence fallback + mic only.
    audioFilter = [
      `[6:a]aformat=sample_fmts=fltp:channel_layouts=stereo[_vol]`,
      `[2:a][_vol]amultiply[_srcFin]`,
      micClean,
      `[_srcFin][_mic]amix=inputs=2:dropout_transition=2:normalize=0[_rawA]`,
      `[_rawA]aresample=async=1000[_audio]`,
    ].join(";");
  } else {
    // Live source (TikTok / YouTube / RTSP / browser camera / break video) has audio.
    // Blend source + silence fallback, multiply by volume pipe, then mix in cleaned mic.
    audioFilter = [
      // dropout_transition=10: bridge up to 10s of source audio dropout with silence
      // so a brief network hiccup never causes an audible gap in the RTMP output.
      `[2:a][0:a]amix=inputs=2:duration=first:dropout_transition=10:normalize=0[_srcRaw]`,
      `[6:a]aformat=sample_fmts=fltp:channel_layouts=stereo[_vol]`,
      `[_srcRaw][_vol]amultiply[_srcFin]`,
      micClean,
      `[_srcFin][_mic]amix=inputs=2:dropout_transition=10:normalize=0[_rawA]`,
      `[_rawA]aresample=async=1000[_audio]`,
    ].join(";");
  }

  // Live source is always letterboxed — no cropping, transparent bars let gradient show through.
  // Break video is handled as a pipe:4 overlay (startBreakDecoder), not by changing input 0.
  const videoSrcFilter = `[0:v]scale=${scaleW}:${scaleH}:force_original_aspect_ratio=decrease,format=yuva420p,pad=${scaleW}:${scaleH}:(ow-iw)/2:(oh-ih)/2:color=black@0.0,setsar=1[_src]`;

  const filterGraph = [
    videoSrcFilter,
    `[3:v]format=rgba,scale=${scaleW}:${scaleH}[_bg]`,
    `[1:v][_bg]overlay=0:0:format=auto[_base]`,
    `[_base][_src]overlay=0:0:eof_action=pass[_composed]`,
    `[4:v]scale=${scaleW}:${scaleH}[_ui]`,
    `[_composed][_ui]overlay=0:0:format=auto:eof_action=repeat,format=yuv420p[_final]`,
    audioFilter,
  ].join(";");

  args.push("-filter_complex", filterGraph);
  args.push("-map", "[_final]");
  args.push("-map", "[_audio]");

  args.push(
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-tune", "zerolatency",
    "-b:v", bitrate,
    "-maxrate", maxrate,
    "-bufsize", bufsize,
    "-profile:v", "high",
    "-level", "4.0",
    "-bf", "2",
    "-pix_fmt", "yuv420p",
    "-g", String(fps * 2),
    "-keyint_min", String(fps * 2),
    "-sc_threshold", "0",
    "-r", String(fps),
    "-vsync", "cfr",
    "-flags", "+global_header",
  );

  args.push(
    "-c:a", "aac",
    "-b:a", "128k",
    "-ar", "44100",
    "-ac", "2",
  );

  // ── RTMP output(s) — always tee for resilience ───────────────────────────
  const teeOutputs = outputs
    .map((o) => `[f=flv:flvflags=no_duration_filesize:rtmp_live=1:rw_timeout=5000000:onfail=ignore]${o}`)
    .join("|");
  args.push("-f", "tee", teeOutputs);

  return args;
}

async function resolveInputUrl(
  stream: StreamConfig,
  forceRefresh = false,
): Promise<{ url: string; sourceType: "tiktok" | "youtube" | "camera" | "break" }> {
  // Break video override takes highest priority — replaces live source entirely
  const breakOverride = breakVideoOverrides.get(stream.id);
  if (breakOverride) {
    return { url: breakOverride, sourceType: "break" };
  }

  const sourceType = stream.sourceType || "tiktok";

  if (sourceType === "camera") {
    // Browser camera mode — WebSocket sends video data directly to FFmpeg stdin
    if (browserCameraStreams.has(stream.id)) {
      return { url: "__browser__", sourceType: "camera" };
    }
    const device = stream.cameraDevice || "/dev/video0";
    return { url: device, sourceType: "camera" };
  }

  // Reuse a recently cached URL to skip 20-35s re-resolution on fast restarts
  if (!forceRefresh) {
    const cached = getCachedUrl(stream.id);
    if (cached && cached.sourceType === sourceType) {
      logger.info({ streamId: stream.id, sourceType }, "Reusing cached input URL");
      return { url: cached.url, sourceType: cached.sourceType };
    }
  }

  if (sourceType === "youtube") {
    const input = stream.youtubeSourceUrl || "";
    if (!input) throw new Error("YouTube username/URL is required");
    const url = await getYouTubeStreamUrl(input);
    urlCache.set(stream.id, { url, sourceType, resolvedAt: Date.now() });
    return { url, sourceType: "youtube" };
  }

  if (!stream.tiktokUsername) throw new Error("TikTok username is required");
  const url = await getTikTokStreamUrl(stream.tiktokUsername, stream.quality || "best");
  urlCache.set(stream.id, { url, sourceType, resolvedAt: Date.now() });
  return { url, sourceType: "tiktok" };
}

// ── Frame-stall watchdog ──────────────────────────────────────────────────────
const STALL_TIMEOUT_MS = 30_000;

function makeStallWatchdog(
  streamId: string,
  getLastFrame: () => number,
  trigger: () => void,
): NodeJS.Timeout {
  let lastSeenFrame = getLastFrame();
  return setInterval(() => {
    const currentFrame = getLastFrame();
    if (currentFrame === lastSeenFrame) {
      logger.warn({ streamId, frame: currentFrame }, "Frame stall detected — triggering restart");
      sendLog(streamId, `Frame stall detected (no new frames for ${STALL_TIMEOUT_MS / 1000}s) — restarting...`);
      trigger();
    } else {
      lastSeenFrame = currentFrame;
    }
  }, STALL_TIMEOUT_MS);
}

function cleanupStreamProc(streamId: string, proc: StreamProcess) {
  if (proc.watchdog) clearTimeout(proc.watchdog);
  if (proc.stallWatchdog) clearInterval(proc.stallWatchdog);
  proc.bgRenderer?.stop();
  proc.uiRenderer?.stop();
  if (proc.micPipe) {
    proc.micPipe.stop();
    activeMicPipes.delete(proc.micPipe);
  }
  if (proc.volumePipe) {
    proc.volumePipe.stop();
  }
  if (proc.breakDecoder) {
    try { proc.breakDecoder.kill("SIGKILL"); } catch {}
    proc.breakDecoder = undefined;
  }
  browserCameraPipes.delete(streamId);
  browserCameraBuffers.delete(streamId);
}

// ── Break video decoder ────────────────────────────────────────────────────────
// Spawns a secondary FFmpeg that decodes the break video to raw RGBA frames at 10fps
// and pipes them to the uiRenderer (pipe:4). The live stream (main FFmpeg) is never
// restarted — no reconnection, no viewer drop.
//
// The break video is letterboxed (scale=decrease + pad) with transparent bars so the
// gradient background (pipe:3) shows through the empty areas around the video.
function startBreakDecoder(streamId: string, videoPath: string, mode = "live-bg", panX = 50, panY = 50, forceLoop = false, restartCount = 0) {
  const proc = activeStreams.get(streamId);
  if (!proc?.uiRenderer) {
    logger.warn({ streamId }, "startBreakDecoder: no active stream or uiRenderer found");
    sendLog(streamId, "Break video: stream not active yet — start the stream first");
    return;
  }

  const stream = storage.getStream(streamId);
  const isVertical = stream?.ratio === "mobile";
  const isHDQuality = stream?.quality === "best" || stream?.quality === "720p";
  const w = isVertical ? (isHDQuality ? 720 : 480) : (isHDQuality ? 1280 : 854);
  const h = isVertical ? (isHDQuality ? 1280 : 854) : (isHDQuality ? 720 : 480);
  const frameBytes = w * h * 4;

  // Stop any existing decoder first
  if (proc.breakDecoder) {
    try { proc.breakDecoder.kill("SIGKILL"); } catch {}
    proc.breakDecoder = undefined;
  }

  // fullscreen mode: black opaque bars (break video fully covers what's behind)
  // live-bg / gradient-bg: transparent bars so live video or gradient shows through
  const barColor = mode === "fullscreen" ? "black" : "0x00000000";

  // Pre-fill with a black/transparent frame immediately so the UI overlay
  // shows something right away before the first decoded frame arrives.
  // barColor=="black" (fullscreen mode) → opaque black; transparent otherwise.
  const placeholderPixel = mode === "fullscreen"
    ? Buffer.from([0, 0, 0, 255])
    : Buffer.from([0, 0, 0, 0]);
  const placeholder = Buffer.alloc(frameBytes);
  for (let i = 0; i < frameBytes; i += 4) placeholderPixel.copy(placeholder, i);
  proc.uiRenderer.setExternalFrame(placeholder);

  const isHttpSrc = videoPath.startsWith("http://") || videoPath.startsWith("https://");
  // HLS/DASH streams are non-seekable; regular HTTP video files (mp4, webm, etc.) are seekable.
  const isHlsSrc = isHttpSrc && /\.m3u8|\.mpd/i.test(videoPath);

  // Build decoder args. Use -re to rate-limit to real-time — this prevents the frame
  // buffer from filling faster than the 10fps renderer can consume, which caused stutters.
  // Local files loop via -stream_loop -1. HTTP sources are restarted on exit (see below)
  // because -stream_loop doesn't work reliably on non-seekable HTTP streams.
  const decoderArgs: string[] = [];

  // Give FFmpeg a generous probe budget so it can identify formats that have a slow
  // initial header (e.g. large MP4 moov atoms, DASH manifests).
  decoderArgs.push("-probesize", "20M", "-analyzeduration", "10M");

  if (isHttpSrc) {
    // Always reconnect on network errors.
    decoderArgs.push(
      "-reconnect", "1",
      "-reconnect_on_network_error", "1",
      "-reconnect_delay_max", "5",
    );
    if (isHlsSrc) {
      // HLS/DASH: non-seekable — use reconnect_streamed (safe for live manifests).
      decoderArgs.push("-reconnect_streamed", "1");
    }
    // For regular HTTP video files (MP4, WebM, etc.) do NOT use -reconnect_streamed —
    // it prevents FFmpeg from seeking, which breaks moov-atom parsing and looping.
  } else {
    // Local files support seeking — loop natively at the demuxer level.
    decoderArgs.push("-stream_loop", "-1");
  }

  // Choose scale strategy based on mode:
  //
  //   fullscreen  — scale to COVER (force_original_aspect_ratio=increase) then
  //                 centre-crop with panX/panY.  The opaque black bg pipe hides
  //                 the live feed completely.
  //
  //   live-bg /   — scale to FIT (force_original_aspect_ratio=decrease) then
  //   gradient-bg   pad the remaining space with transparent pixels.  The bg
  //                 pipe (transparent or gradient) shows through the bars.
  //
  // trunc(x/2)*2 ensures even pixel dimensions — rawvideo rejects odd sizes.
  const scaleExpr = mode === "fullscreen"
    ? `scale=w=${w}:h=${h}:force_original_aspect_ratio=increase:flags=lanczos,` +
      `crop=${w}:${h}:` +
        `trunc((iw-${w})*${panX}/100/2)*2:` +
        `trunc((ih-${h})*${panY}/100/2)*2,` +
      `setsar=1,format=rgba`
    : `scale=w=${w}:h=${h}:force_original_aspect_ratio=decrease:flags=lanczos,` +
      `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,` +
      `setsar=1,format=rgba`;

  decoderArgs.push(
    "-re",
    "-i", videoPath,
    "-vf", scaleExpr,
    "-f", "rawvideo",
    "-pix_fmt", "rgba",
    "-r", "10",
    "-an",
    "-max_muxing_queue_size", "512",
    "pipe:1",
  );

  const decoder = spawn("ffmpeg", decoderArgs, { stdio: ["ignore", "pipe", "pipe"] });

  let accumulated = Buffer.alloc(0);
  let firstFrameSent = false;

  decoder.stdout?.on("data", (chunk: Buffer) => {
    accumulated = Buffer.concat([accumulated, chunk]);
    while (accumulated.length >= frameBytes) {
      // Make a copy so the slice is not tied to a large accumulated buffer
      const frame = Buffer.from(accumulated.subarray(0, frameBytes));
      accumulated = accumulated.subarray(frameBytes);
      // Safety cap: keep at most 20 frames of lookahead (with -re this rarely triggers)
      if (accumulated.length > frameBytes * 20) {
        accumulated = accumulated.subarray(accumulated.length - frameBytes * 20);
      }
      proc.uiRenderer?.setExternalFrame(frame);
      if (!firstFrameSent) {
        firstFrameSent = true;
        sendLog(streamId, `Break video: first frame decoded — now composited into stream`);
      }
    }
  });

  // Surface real errors from FFmpeg decoder stderr to the stream log panel
  let stderrBuf = "";
  decoder.stderr?.on("data", (d: Buffer) => {
    stderrBuf += d.toString();
    const lines = stderrBuf.split("\n");
    stderrBuf = lines.pop() ?? "";
    for (const line of lines) {
      const l = line.toLowerCase();
      if (l.includes("error") || l.includes("no such file") || l.includes("invalid data") || l.includes("could not")) {
        sendLog(streamId, `Break decoder: ${line.trim().slice(0, 180)}`);
      }
    }
  });

  decoder.on("exit", (code, signal) => {
    if (signal === "SIGKILL") return; // Intentional kill — no action needed

    const currentProc = activeStreams.get(streamId);
    if (currentProc?.breakDecoder !== decoder) return; // A newer decoder replaced this one

    if (isHttpSrc) {
      // HTTP sources can't use -stream_loop; restart on natural end to simulate looping.
      // Limit retries: if it fails quickly many times in a row, the URL is broken.
      const MAX_RESTARTS = 5;
      if (restartCount >= MAX_RESTARTS) {
        logger.error({ streamId, restartCount }, "Break video: too many rapid restarts — URL may be broken or expired");
        sendLog(streamId, `Break video stopped: the URL failed after ${MAX_RESTARTS} attempts. Try again or use a different video.`);
        currentProc.breakDecoder = undefined;
        currentProc.uiRenderer?.setExternalFrame(null);
        return;
      }

      // Back off longer after rapid failures (code !== 0 means error, not natural end)
      const delay = code !== 0 ? Math.min(200 * Math.pow(2, restartCount), 4000) : 200;
      logger.info({ streamId, code, restartCount, delay }, "Break video HTTP source ended — restarting decoder to loop");
      setTimeout(() => {
        const p = activeStreams.get(streamId);
        if (p?.breakDecoder === decoder) {
          startBreakDecoder(streamId, videoPath, mode, panX, panY, forceLoop, code !== 0 ? restartCount + 1 : 0);
        }
      }, delay);
      return;
    }

    if (code !== 0 && code !== null) {
      logger.warn({ streamId, code }, "Break video decoder exited unexpectedly");
      sendLog(streamId, `Break decoder stopped unexpectedly (exit ${code}) — check file/URL is valid`);
    }
  });

  proc.breakDecoder = decoder;
  sendLog(streamId, `Break video: decoder started (mode: ${mode}) — no stream reconnection`);
}

function stopBreakDecoder(streamId: string) {
  const proc = activeStreams.get(streamId);
  if (!proc) return;
  if (proc.breakDecoder) {
    try { proc.breakDecoder.kill("SIGKILL"); } catch {}
    proc.breakDecoder = undefined;
  }
  proc.uiRenderer?.setExternalFrame(null);
  sendLog(streamId, `Break ended — live source resumed (no reconnection)`);
}

export async function startStream(streamId: string, reuseUrl = false, keepStatus = false) {
  const stream = storage.getStream(streamId);
  if (!stream) throw new Error("Stream not found");

  const sourceType = stream.sourceType || "tiktok";

  if (sourceType === "tiktok" && !stream.tiktokUsername)
    throw new Error("TikTok username is required");
  if (sourceType === "youtube" && !stream.youtubeSourceUrl)
    throw new Error("YouTube username or URL is required");
  if (sourceType === "camera" && !stream.cameraDevice && !browserCameraStreams.has(streamId))
    throw new Error("Camera device path is required (or use the browser camera link)");
  if (!stream.youtubeStreamKey && !stream.facebookRtmpUrl)
    throw new Error("At least one output (YouTube or Facebook) is required");

  stopStream(streamId);

  sendLog(streamId, `--- Starting stream ---`);
  sendLog(streamId, `Quality: ${stream.quality} | FPS: ${stream.fps} | Layout: ${stream.ratio}`);
  sendLog(streamId, `Audio: ${stream.muted ? "Muted" : "On"} | Auto-restart: ${stream.autoRestart ? "On" : "Off"}`);
  sendLog(streamId, `Overlay: burn-in enabled (canvas → FFmpeg pipe)`);
  if (!keepStatus) sendStatus(streamId, "reconnecting");

  try {
    if (sourceType === "tiktok") {
      sendLog(streamId, `Fetching TikTok live stream for @${stream.tiktokUsername}...`);
    } else if (sourceType === "youtube") {
      sendLog(streamId, `Fetching YouTube stream URL for: ${stream.youtubeSourceUrl}...`);
    } else if (browserCameraStreams.has(streamId)) {
      sendLog(streamId, `Source: Browser Camera (waiting for WebSocket stream)`);
    } else {
      sendLog(streamId, `Using camera device: ${stream.cameraDevice}`);
    }

    const { url: inputUrl, sourceType: resolvedType } = await resolveInputUrl(stream, !reuseUrl);

    // Guard: user may have clicked Stop while we were waiting for URL resolution
    // (TikTok/YouTube extraction can take 20–35 s). If the stream was deleted from
    // storage in the meantime, abort — otherwise FFmpeg would spawn as an orphan.
    if (!storage.getStream(streamId)) {
      sendLog(streamId, "Stream was stopped during URL resolution — aborting.");
      return;
    }

    if (sourceType === "tiktok") {
      const inputType = inputUrl.includes(".m3u8") ? "HLS" : "FLV";
      sendLog(streamId, `Using ${inputType} stream input`);
    } else if (sourceType === "youtube") {
      sendLog(streamId, `YouTube stream URL resolved`);
    }

    const outputs: string[] = [];
    if (stream.youtubeStreamKey) {
      outputs.push(`rtmp://a.rtmp.youtube.com/live2/${stream.youtubeStreamKey}`);
      sendLog(streamId, `Output: YouTube`);
    }
    if (stream.facebookRtmpUrl) {
      outputs.push(`rtmps://live-api-s.facebook.com:443/rtmp/${stream.facebookRtmpUrl}`);
      sendLog(streamId, `Output: Facebook`);
    }

    const ffmpegArgs = buildFFmpegArgs(stream, inputUrl, outputs, resolvedType);
    sendLog(streamId, `Launching FFmpeg (1s GOP, 5s RTMP timeout, stall watchdog active)...`);

    // stdio[0] = stdin (pipe:0) — used for browser camera WebM stream
    // stdio[3] = pipe:3 — background gradient RGBA
    // stdio[4] = pipe:4 — UI overlay RGBA
    // stdio[5] = pipe:5 — browser mic PCM16 mono 44100 Hz
    const ffmpegProc = spawn("ffmpeg", ffmpegArgs, {
      stdio: ["pipe", "pipe", "pipe", "pipe", "pipe", "pipe", "pipe"],
      env: { ...process.env },
    });

    const isVertical = stream.ratio === "mobile";
    const isHDQuality = stream.quality === "best" || stream.quality === "720p";
    const overlayW = isVertical ? (isHDQuality ? 720 : 480) : (isHDQuality ? 1280 : 854);
    const overlayH = isVertical ? (isHDQuality ? 1280 : 854) : (isHDQuality ? 720 : 480);

    const bgRenderer = new OverlayRenderer(overlayW, overlayH, currentOverlayState, isVertical, "bg");
    const uiRenderer = new OverlayRenderer(overlayW, overlayH, currentOverlayState, isVertical, "ui");
    const stdioArr = ffmpegProc.stdio as (NodeJS.WritableStream | null | undefined)[];
    const bgPipe = stdioArr[3] as NodeJS.WritableStream;
    const uiPipe = stdioArr[4] as NodeJS.WritableStream;
    const micPipe5 = stdioArr[5] as NodeJS.WritableStream;

    bgPipe.on("error", () => {});
    uiPipe.on("error", () => {});
    micPipe5.on("error", () => {});

    bgRenderer.startWritingTo(bgPipe, 10);
    uiRenderer.startWritingTo(uiPipe, 10);

    // Mic audio pipe: continuously writes PCM16 silence (or real mic audio) to pipe:5
    const micPipe = new MicAudioPipe();
    activeMicPipes.add(micPipe);
    micPipe.startWritingTo(micPipe5);

    const volPipe6 = stdioArr[6] as NodeJS.WritableStream;
    volPipe6.on("error", () => {});
    const volumePipe = new VolumeControlPipe(computeGain(stream.muted ?? false, currentOverlayState.liveAudioMuted, globalStreamVolume));
    volumePipe.startWritingTo(volPipe6);

    // Browser camera: register stdin as the writable camera pipe
    if (inputUrl === "__browser__") {
      const stdinPipe = ffmpegProc.stdin as NodeJS.WritableStream | null;
      if (stdinPipe) {
        stdinPipe.on("error", () => {});
        browserCameraPipes.set(streamId, stdinPipe);
        // Flush any WebM data (including the init segment) that arrived before FFmpeg started
        const buffered = browserCameraBuffers.get(streamId);
        if (buffered?.length) {
          browserCameraBuffers.delete(streamId);
          buffered.forEach((d) => { try { stdinPipe.write(d); } catch {} });
        }
      }
    }

    let gotFrames = false;
    let lastProgressLog = 0;
    let lastFrameCount = 0;
    let stallWatchdog: NodeJS.Timeout | null = null;

    ffmpegProc.stderr?.on("data", (errData: Buffer) => {
      const lines = errData.toString().split("\n").filter(Boolean);
      lines.forEach((line) => {
        const trimmed = line.trim();

        if (trimmed.startsWith("frame=") || trimmed.startsWith("size=")) {
          const frameMatch = trimmed.match(/frame=\s*(\d+)/);
          if (frameMatch) lastFrameCount = parseInt(frameMatch[1]);

          if (!gotFrames) {
            gotFrames = true;
            sendLog(streamId, `Streaming! Encoding and forwarding frames...`);
            sendStatus(streamId, "streaming");

            const camUrl = cameraLinks.get(streamId);
            if (camUrl) broadcastStream(streamId, "camera_link", { url: camUrl });

            stallWatchdog = makeStallWatchdog(
              streamId,
              () => lastFrameCount,
              () => {
                urlCache.delete(streamId);
                const proc = activeStreams.get(streamId);
                if (proc?.ffmpegProcess === ffmpegProc) {
                  hardKillAndRestart(streamId, 1000);
                }
              },
            );
            const currentProc = activeStreams.get(streamId);
            if (currentProc) currentProc.stallWatchdog = stallWatchdog;
          }

          const now = Date.now();
          if (now - lastProgressLog > 30000) {
            lastProgressLog = now;
            const sizeMatch = trimmed.match(/size=\s*(\S+)/);
            const timeMatch = trimmed.match(/time=\s*(\S+)/);
            if (frameMatch) {
              sendLog(
                streamId,
                `Progress: ${frameMatch[1]} frames | ${sizeMatch ? sizeMatch[1] : ""} | ${timeMatch ? timeMatch[1] : ""}`,
              );
            }
          }
          return;
        }

        if (
          trimmed.includes("HTTP error 404") ||
          trimmed.includes("HTTP error 403") ||
          trimmed.includes("404 Not Found") ||
          trimmed.includes("403 Forbidden")
        ) {
          const proc = activeStreams.get(streamId);
          if (proc) proc.urlExpired = true;
          urlCache.delete(streamId);
          sendLog(streamId, `Stream URL expired or unavailable — fetching fresh URL on restart...`);
          return;
        }

        if (
          trimmed.includes("Ignoring failure for output") ||
          trimmed.includes("Too many failure for output") ||
          trimmed.includes("RTMP_SendPacket") ||
          trimmed.includes("Error writing trailer") ||
          trimmed.includes("Broken pipe")
        ) {
          // onfail=ignore in the tee muxer handles transient RTMP errors.
          // Logging only — do NOT restart: a restart causes a real RTMP cut,
          // whereas onfail=ignore auto-recovers without breaking the stream.
          sendLog(streamId, `[ffmpeg] RTMP hiccup (auto-recovering via onfail=ignore)...`);
          return;
        }

        if (
          trimmed.includes("Connection timed out") ||
          trimmed.includes("Operation timed out")
        ) {
          // Persistent timeout — RTMP server is unreachable. Restart to reconnect.
          sendLog(streamId, `[ffmpeg] RTMP connection timed out — reconnecting...`);
          const proc = activeStreams.get(streamId);
          if (proc?.ffmpegProcess === ffmpegProc) {
            hardKillAndRestart(streamId, 3000);
          }
          return;
        }

        if (
          trimmed.includes("Last message repeated") ||
          trimmed.includes("moov atom not found") ||
          trimmed === ""
        ) return;

        sendLog(streamId, `[ffmpeg] ${trimmed}`);
      });
    });

    ffmpegProc.stdout?.on("data", () => {});

    ffmpegProc.on("error", (err) => {
      if (stallWatchdog) clearInterval(stallWatchdog);
      bgRenderer.stop();
      uiRenderer.stop();
      micPipe.stop();
      activeMicPipes.delete(micPipe);
      browserCameraPipes.delete(streamId);
      if (err.message.includes("ENOENT")) {
        sendLog(streamId, `ERROR: ffmpeg not found. Install ffmpeg on your system.`);
      } else {
        sendLog(streamId, `FFmpeg error: ${err.message}`);
      }
      sendStatus(streamId, "error");
      activeStreams.delete(streamId);
    });

    ffmpegProc.on("exit", (code, signal) => {
      if (stallWatchdog) clearInterval(stallWatchdog);
      bgRenderer.stop();
      uiRenderer.stop();
      micPipe.stop();
      activeMicPipes.delete(micPipe);
      browserCameraPipes.delete(streamId);
      sendLog(streamId, `FFmpeg exited (code: ${code}, signal: ${signal})`);
      const currentProc = activeStreams.get(streamId);
      if (currentProc?.ffmpegProcess !== ffmpegProc) return;
      handleProcessExit(streamId, code);
    });

    // Startup watchdog: no frames within 90s for browser camera (needs time to connect), 60s otherwise
    const startupTimeout = inputUrl === "__browser__" ? 90000 : 60000;
    const watchdog = setTimeout(() => {
      if (!gotFrames) {
        sendLog(streamId, `Timeout: No frames encoded after ${startupTimeout / 1000} seconds.`);
        stopStream(streamId);
      }
    }, startupTimeout);

    activeStreams.set(streamId, {
      ffmpegProcess: ffmpegProc,
      bgRenderer,
      uiRenderer,
      micPipe,
      volumePipe,
      muted: stream.muted,
      autoRestart: stream.autoRestart,
      watchdog,
      inputUrl,
      sourceType,
    });

    logger.info({ streamId }, `Stream started`);
  } catch (err: any) {
    sendLog(streamId, `Failed: ${err.message}`);
    sendStatus(streamId, "error");

    if (stream.autoRestart) {
      sendLog(streamId, "Auto-restart enabled. Retrying in 15 seconds...");
      sendStatus(streamId, "reconnecting");
      setTimeout(() => {
        if (storage.getStream(streamId)) {
          startStream(streamId).catch((e: any) => {
            sendLog(streamId, `Auto-restart failed: ${e.message}`);
            sendStatus(streamId, "error");
          });
        }
      }, 15000);
    }
  }
}

// ── Immediate hard-kill + fast restart ───────────────────────────────────────
// forceNewUrl=true  — bypass the URL cache (use when ending a break video so
//                     TikTok/YouTube live URLs are re-fetched).
// keepStatus=true   — do NOT emit "reconnecting"; UI stays as "streaming"
//                     (used for seamless mute/unmute where the gap is ~100 ms
//                      and is invisible to the viewer behind platform buffers).
function hardKillAndRestart(streamId: string, delayMs: number, forceNewUrl = false, keepStatus = false) {
  const proc = activeStreams.get(streamId);
  if (!proc) return;

  proc.autoRestart = false;
  cleanupStreamProc(streamId, proc);

  try { proc.ffmpegProcess?.kill("SIGKILL"); } catch {}
  activeStreams.delete(streamId);
  if (!keepStatus) sendStatus(streamId, "reconnecting");

  setTimeout(() => {
    if (storage.getStream(streamId)) {
      startStream(streamId, !forceNewUrl /* reuseUrl */, keepStatus).catch((e: any) => {
        sendLog(streamId, `Fast-restart failed: ${e.message}`);
        sendStatus(streamId, "error");
      });
    }
  }, delayMs);
}

function handleProcessExit(streamId: string, code: number | null) {
  const proc = activeStreams.get(streamId);
  if (!proc) return;

  cleanupStreamProc(streamId, proc);
  activeStreams.delete(streamId);
  try { proc.ffmpegProcess?.kill("SIGKILL"); } catch {}

  if (proc.autoRestart && storage.getStream(streamId)) {
    const delay = proc.urlExpired ? 500 : 1000;
    sendLog(streamId, `Auto-restart enabled. Retrying in ${delay / 1000}s...`);
    sendStatus(streamId, "reconnecting");
    setTimeout(() => {
      if (storage.getStream(streamId)) {
        startStream(streamId, !proc.urlExpired).catch((e: any) => {
          sendLog(streamId, `Auto-restart failed: ${e.message}`);
          sendStatus(streamId, "error");
        });
      }
    }, delay);
  } else {
    clearCameraLink(streamId);
    broadcastStream(streamId, "chat_clear", {});
    storage.deleteStream(streamId);
    broadcast({ type: "deleted", streamId, data: {} });
  }
}

export function stopStream(streamId: string) {
  const proc = activeStreams.get(streamId);
  if (!proc) return;

  sendLog(streamId, "Stopping stream...");
  proc.autoRestart = false;
  clearCameraLink(streamId);
  cleanupStreamProc(streamId, proc);
  // Remove from activeStreams NOW so handleProcessExit doesn't fire when FFmpeg
  // finally exits — we don't want it to re-broadcast "deleted" or try to auto-restart.
  activeStreams.delete(streamId);

  // Don't send 'q' to FFmpeg stdin when it's used for browser camera video data
  if (proc.inputUrl !== "__browser__") {
    try {
      if (proc.ffmpegProcess?.stdin?.writable) {
        proc.ffmpegProcess.stdin.write("q");
        proc.ffmpegProcess.stdin.end();
      }
    } catch {}
  }

  setTimeout(() => {
    try { proc.ffmpegProcess?.kill("SIGTERM"); } catch {}
  }, 300);
  setTimeout(() => {
    try { proc.ffmpegProcess?.kill("SIGKILL"); } catch {}
  }, 2000);

  activeStreams.delete(streamId);
  sendStatus(streamId, "idle");
  broadcastStream(streamId, "chat_clear", {});
  sendLog(streamId, "Stream stopped");
  streamLogBuffers.delete(streamId);
  logger.info({ streamId }, `Stream stopped`);
}

export function restartStream(streamId: string) {
  sendLog(streamId, "Restarting stream (manual)...");
  // hardKillAndRestart handles: cleanup → SIGKILL → "reconnecting" status →
  // delayed startStream with cached URL.  This avoids the old stopStream() path
  // which left the proc in activeStreams, causing handleProcessExit to delete
  // the stream from storage before startStream could run again.
  hardKillAndRestart(streamId, 800, false);
}

export function toggleMute(streamId: string, muted: boolean) {
  storage.updateStream(streamId, { muted });
  const proc = activeStreams.get(streamId);
  if (!proc?.ffmpegProcess) {
    sendLog(streamId, muted ? "Audio muted (takes effect on next start)" : "Audio unmuted (takes effect on next start)");
    return;
  }
  if (proc.volumePipe) {
    // Zero-restart mute — VolumeControlPipe on pipe:6 changes gain in-place.
    // No FFmpeg reconnection, no stream interruption, no platform buffer gap.
    const gain = computeGain(muted, currentOverlayState.liveAudioMuted, globalStreamVolume);
    proc.volumePipe.setGain(gain);
    sendLog(streamId, muted ? "Audio muted (live — no stream interruption)" : "Audio unmuted (live — no stream interruption)");
  } else {
    sendLog(streamId, muted ? "Audio muted (takes effect on next start)" : "Audio unmuted (takes effect on next start)");
  }
}

export function isStreamActive(streamId: string): boolean {
  return activeStreams.has(streamId);
}
