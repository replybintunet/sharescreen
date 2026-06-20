import { useState, useEffect, useRef, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Play, Square, RotateCcw, Trash2, ChevronDown, ChevronUp,
  Volume2, VolumeX, Monitor, Smartphone, Settings2, Terminal,
  Video, Camera, Radio, Info, Wifi, Usb, HelpCircle, Youtube,
  Link2, Copy, Check, BarChart2, Loader2, Lock, Unlock, ShieldAlert, Tv,
} from "lucide-react";
import { SiTiktok } from "react-icons/si";
import type { StreamConfig } from "@/types/schema";
import { LivePreview } from "./live-preview";
import { StatsWidget } from "./stats-widget";
import { useToast } from "@/hooks/use-toast";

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

interface StreamCardProps {
  stream: StreamConfig;
  logs: string[];
  stats: { subs: string | null; viewers: string | null; hasChat: boolean } | null;
  procStats?: { cpu: number; mem: number; frames?: number; uptime?: number };
  chatMessages: ChatMessage[];
  onStart: (id: string) => void;
  onStop: (id: string) => void;
  onRestart: (id: string) => void;
  onDelete: (id: string) => void;
  onUpdate: (id: string, data: Partial<StreamConfig>) => void;
  onToggleMute: (id: string) => void;
  onOpenMonitor?: (url: string, label: string) => void;
  index: number;
  isStarting?: boolean;
}

const statusConfig = {
  idle: { color: "bg-gray-400 dark:bg-gray-500", label: "Idle", badgeVariant: "secondary" as const },
  streaming: { color: "bg-emerald-500", label: "Live", badgeVariant: "default" as const },
  error: { color: "bg-red-500", label: "Error", badgeVariant: "destructive" as const },
  reconnecting: { color: "bg-amber-500", label: "Reconnecting", badgeVariant: "secondary" as const },
};

const sourceTypeConfig = {
  tiktok: { label: "TikTok", icon: SiTiktok, color: "text-pink-500" },
  youtube: { label: "YouTube", icon: Youtube, color: "text-red-500" },
  camera: { label: "Camera", icon: Camera, color: "text-blue-500" },
};

function CameraGuide() {
  const [open, setOpen] = useState(false);

  const methods = [
    {
      icon: Usb,
      color: "text-blue-500",
      title: "USB Webcam",
      value: "/dev/video0",
      steps: [
        "Plug your USB webcam into the server",
        "Check available devices: ls /dev/video*",
        "Use /dev/video0 (or video1, video2…)",
      ],
    },
    {
      icon: Smartphone,
      color: "text-pink-500",
      title: "Android Phone (DroidCam)",
      value: "rtsp://192.168.x.x:4747/video",
      steps: [
        "Install DroidCam on your Android phone",
        "Install DroidCam client on the server (optional)",
        "Or just copy the RTSP URL shown in the app and paste it here",
        "Default URL: rtsp://PHONE_IP:4747/video",
      ],
    },
    {
      icon: Smartphone,
      color: "text-gray-400",
      title: "iPhone / iPad (EpocCam)",
      value: "rtsp://192.168.x.x:4747/video",
      steps: [
        "Install EpocCam app on your iPhone",
        "Install EpocCam driver on the computer",
        "Phone appears as virtual camera: use /dev/video0",
        "Or use the RTSP URL shown in the EpocCam app",
      ],
    },
    {
      icon: Wifi,
      color: "text-emerald-500",
      title: "IP / Network Camera (RTSP)",
      value: "rtsp://admin:password@192.168.1.100:554/stream",
      steps: [
        "Find your camera's RTSP URL in its settings or manual",
        "Common format: rtsp://USER:PASS@IP:554/stream",
        "IP Webcam (Android) app → use the URL it displays",
        "Paste the full RTSP URL into the device field above",
      ],
    },
    {
      icon: Video,
      color: "text-orange-500",
      title: "OBS Virtual Camera",
      value: "/dev/video0",
      steps: [
        "In OBS: Tools → Start Virtual Camera",
        "OBS will appear as a V4L2 device on Linux",
        "Use /dev/video0 (or check with ls /dev/video*)",
        "Install v4l2loopback if needed: sudo apt install v4l2loopback-dkms",
      ],
    },
  ];

  return (
    <div className="rounded-lg border border-dashed border-border">
      <button
        className="w-full flex items-center justify-between px-3 py-2.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
        onClick={() => setOpen((v) => !v)}
        data-testid="button-camera-guide"
      >
        <span className="flex items-center gap-2">
          <HelpCircle className="w-3.5 h-3.5" />
          How to connect a camera
        </span>
        {open ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
      </button>

      {open && (
        <div className="border-t border-border px-3 pb-3 pt-2 space-y-3">
          <p className="text-xs text-muted-foreground">
            Enter a device path like <code className="bg-muted px-1 rounded">/dev/video0</code> for local cameras,
            or an RTSP/HTTP URL for remote cameras. All methods supported.
          </p>
          <div className="space-y-2">
            {methods.map((method) => {
              const Icon = method.icon;
              return (
                <div key={method.title} className="rounded-md bg-muted/40 p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="flex items-center gap-1.5 font-medium text-xs">
                      <Icon className={`w-3.5 h-3.5 ${method.color}`} />
                      {method.title}
                    </span>
                    <code className="text-[10px] bg-background border rounded px-1.5 py-0.5 text-muted-foreground font-mono select-all">
                      {method.value}
                    </code>
                  </div>
                  <ul className="space-y-0.5">
                    {method.steps.map((step, i) => (
                      <li key={i} className="text-xs text-muted-foreground flex gap-1.5">
                        <span className="shrink-0 text-primary font-bold">{i + 1}.</span>
                        {step}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">
            <Info className="w-3 h-3 inline mr-1" />
            Make sure your server and camera are on the same network for RTSP streams.
          </p>
        </div>
      )}
    </div>
  );
}

function CameraLinkButton({ streamId }: { streamId: string }) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [cameraUrl, setCameraUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const generate = async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/streams/${streamId}/camera-token`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to generate link");
      const data = await res.json();
      setCameraUrl(data.url);
      await navigator.clipboard.writeText(data.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
      toast({ title: "Camera link ready!", description: "Copied to clipboard. Open on your phone when streaming starts." });
    } catch (e: any) {
      toast({ title: "Error", description: e.message, variant: "destructive" });
    }
    setLoading(false);
  };

  const copyUrl = async () => {
    if (!cameraUrl) return;
    await navigator.clipboard.writeText(cameraUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">Generate a phone-friendly link to monitor this stream's chat and status.</p>
        <Button
          variant="outline"
          size="sm"
          onClick={generate}
          disabled={loading}
          className="gap-1.5 text-xs h-8 shrink-0"
          data-testid={`button-camera-link-${streamId}`}
        >
          {loading ? (
            <><Link2 className="w-3.5 h-3.5 animate-pulse" /> Generating…</>
          ) : (
            <><Link2 className="w-3.5 h-3.5" /> Generate Link</>
          )}
        </Button>
      </div>
      {cameraUrl && (
        <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
          <span className="flex-1 text-xs font-mono text-muted-foreground truncate" title={cameraUrl}>{cameraUrl}</span>
          <Button variant="ghost" size="icon" className="w-6 h-6 shrink-0" onClick={copyUrl} title="Copy link">
            {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
          </Button>
          <a href={cameraUrl} target="_blank" rel="noopener noreferrer" title="Open on phone">
            <Button variant="ghost" size="icon" className="w-6 h-6 shrink-0">
              <Link2 className="w-3 h-3" />
            </Button>
          </a>
        </div>
      )}
    </div>
  );
}

function getSourceDisplay(stream: StreamConfig): string {
  if (stream.sourceType === "youtube") return stream.youtubeSourceUrl || "";
  if (stream.sourceType === "camera") return stream.cameraDevice || "/dev/video0";
  return stream.tiktokUsername ? `@${stream.tiktokUsername}` : "";
}

function canStart(stream: StreamConfig): boolean {
  const hasOutput = !!(stream.youtubeStreamKey || stream.facebookRtmpUrl);
  if (stream.sourceType === "youtube") return !!(stream.youtubeSourceUrl) && hasOutput;
  if (stream.sourceType === "camera") return !!(stream.cameraDevice) && hasOutput;
  return !!(stream.tiktokUsername) && hasOutput;
}

export function StreamCard({
  stream, logs, stats, procStats, chatMessages,
  onStart, onStop, onRestart, onDelete, onUpdate, onToggleMute, onOpenMonitor, index,
  isStarting = false,
}: StreamCardProps) {
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [logsOpen, setLogsOpen] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [locked, setLocked] = useState(false);
  const [pendingAction, setPendingAction] = useState<"stop" | "restart" | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);
  const isActive = stream.status === "streaming" || stream.status === "reconnecting";
  const config = statusConfig[stream.status];
  const sourceType = stream.sourceType || "tiktok";
  const SourceIcon = sourceTypeConfig[sourceType].icon;

  useEffect(() => {
    if (logsOpen && logEndRef.current) {
      logEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs, logsOpen]);

  const sourceDisplay = getSourceDisplay(stream);

  return (
    <>
      {showStats && (
        <StatsWidget
          streamId={stream.id}
          subs={stats?.subs ?? null}
          viewers={stats?.viewers ?? null}
          hasChat={stats?.hasChat ?? false}
          chatMessages={chatMessages}
          channelId={stream.youtubeChannelId}
        />
      )}

      <Card className="relative" data-testid={`card-stream-${stream.id}`}>
        <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex items-center gap-2">
              <div className={`w-2.5 h-2.5 rounded-full ${config.color} ${isActive ? "animate-pulse" : ""}`} />
              <CardTitle className="text-base truncate">
                Stream {index + 1}
                {sourceDisplay && (
                  <span className="text-muted-foreground font-normal text-sm ml-2 flex items-center gap-1 inline-flex">
                    <SourceIcon className={`w-3 h-3 ${sourceTypeConfig[sourceType].color}`} />
                    {sourceDisplay}
                  </span>
                )}
              </CardTitle>
            </div>
            <Badge variant={config.badgeVariant} className="text-xs shrink-0" data-testid={`badge-status-${stream.id}`}>
              {config.label}
            </Badge>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {isActive && procStats && (
              <div
                className="flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border"
                style={{
                  background: "rgba(var(--muted)/0.4)",
                  borderColor: "rgba(var(--border)/0.6)",
                }}
                title="FFmpeg CPU & RAM usage"
              >
                <span
                  className={
                    procStats.cpu > 80 ? "text-red-500" :
                    procStats.cpu > 50 ? "text-amber-500" :
                    "text-emerald-500"
                  }
                >
                  {procStats.cpu.toFixed(1)}%
                </span>
                <span className="text-muted-foreground/60">·</span>
                <span className="text-muted-foreground">{procStats.mem}MB</span>
              </div>
            )}
            {/* Stream lock button — visible when live */}
            {isActive && (
              <Button
                size="icon"
                variant="ghost"
                onClick={() => { setLocked((v) => !v); setPendingAction(null); }}
                className={`w-7 h-7 transition-colors ${locked ? "text-amber-500 hover:text-amber-400" : "text-muted-foreground hover:text-amber-500"}`}
                title={locked ? "Stream locked — click to unlock" : "Lock stream (prevents accidental stop/restart)"}
                data-testid={`button-lock-${stream.id}`}
              >
                {locked ? <Lock className="w-4 h-4" /> : <Unlock className="w-4 h-4" />}
              </Button>
            )}
            {stream.youtubeChannelId && (
              <Button
                size="icon"
                variant="ghost"
                onClick={() => setShowStats((v) => !v)}
                className={`w-7 h-7 ${showStats ? "text-primary" : "text-muted-foreground"}`}
                title="Toggle stats widget"
                data-testid={`button-stats-${stream.id}`}
              >
                <BarChart2 className="w-4 h-4" />
              </Button>
            )}
            <Button
              size="icon"
              variant="ghost"
              onClick={() => onDelete(stream.id)}
              className="w-7 h-7 text-muted-foreground"
              data-testid={`button-delete-${stream.id}`}
            >
              <Trash2 className="w-4 h-4" />
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <Collapsible open={settingsOpen} onOpenChange={setSettingsOpen}>
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" className="w-full justify-between text-muted-foreground" data-testid={`button-toggle-settings-${stream.id}`}>
                <span className="flex items-center gap-2">
                  <Settings2 className="w-4 h-4" />
                  Configuration
                </span>
                {settingsOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-3 space-y-4">

              <div className="space-y-2">
                <Label className="text-sm">Input Source</Label>
                <div className="grid grid-cols-3 gap-2">
                  {(["tiktok", "youtube", "camera"] as const).map((type) => {
                    const cfg = sourceTypeConfig[type];
                    const Icon = cfg.icon;
                    const selected = sourceType === type;
                    return (
                      <button
                        key={type}
                        onClick={() => !isActive && onUpdate(stream.id, { sourceType: type })}
                        disabled={isActive}
                        data-testid={`button-source-${type}-${stream.id}`}
                        className={`flex flex-col items-center gap-1.5 p-2.5 rounded-lg border text-xs font-medium transition-all ${
                          selected
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-card text-muted-foreground hover:border-primary/50 hover:text-foreground"
                        } disabled:opacity-50 disabled:cursor-not-allowed`}
                      >
                        <Icon className={`w-4 h-4 ${selected ? "text-primary" : cfg.color}`} />
                        {cfg.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {sourceType === "tiktok" && (
                <div className="space-y-2">
                  <Label htmlFor={`tiktok-${stream.id}`} className="text-sm flex items-center gap-1.5">
                    <SiTiktok className="w-3.5 h-3.5 text-pink-500" /> TikTok Username
                  </Label>
                  <Input
                    id={`tiktok-${stream.id}`}
                    placeholder="username (without @)"
                    value={stream.tiktokUsername}
                    onChange={(e) => onUpdate(stream.id, { tiktokUsername: e.target.value })}
                    disabled={isActive}
                    data-testid={`input-tiktok-${stream.id}`}
                  />
                </div>
              )}

              {sourceType === "youtube" && (
                <div className="space-y-2">
                  <Label htmlFor={`yt-src-${stream.id}`} className="text-sm flex items-center gap-1.5">
                    <Youtube className="w-3.5 h-3.5 text-red-500" /> YouTube Username or URL
                  </Label>
                  <Input
                    id={`yt-src-${stream.id}`}
                    placeholder="@channelname  or  youtube.com/watch?v=..."
                    value={stream.youtubeSourceUrl}
                    onChange={(e) => onUpdate(stream.id, { youtubeSourceUrl: e.target.value })}
                    disabled={isActive}
                    data-testid={`input-youtube-source-${stream.id}`}
                  />
                  <p className="text-xs text-muted-foreground">
                    Requires <code className="bg-muted px-1 rounded">yt-dlp</code> installed on the server. Channel must be live.
                  </p>
                </div>
              )}

              {sourceType === "camera" && (
                <div className="space-y-3">
                  <div className="space-y-2">
                    <Label htmlFor={`cam-${stream.id}`} className="text-sm flex items-center gap-1.5">
                      <Camera className="w-3.5 h-3.5 text-blue-500" /> Camera Device or RTSP URL
                    </Label>
                    <Input
                      id={`cam-${stream.id}`}
                      placeholder="/dev/video0  or  rtsp://192.168.1.x:8080/video"
                      value={stream.cameraDevice}
                      onChange={(e) => onUpdate(stream.id, { cameraDevice: e.target.value })}
                      disabled={isActive}
                      data-testid={`input-camera-${stream.id}`}
                    />
                    <p className="text-xs text-muted-foreground">
                      Enter a local device path or any RTSP/HTTP stream URL
                    </p>
                  </div>
                  <CameraLinkButton streamId={stream.id} />
                  <CameraGuide />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor={`youtube-key-${stream.id}`} className="text-sm flex items-center gap-1.5">
                    <Youtube className="w-3.5 h-3.5 text-red-500" /> YouTube Stream Key
                  </Label>
                  <Input
                    id={`youtube-key-${stream.id}`}
                    placeholder="xxxx-xxxx-xxxx-xxxx"
                    type="password"
                    value={stream.youtubeStreamKey}
                    onChange={(e) => onUpdate(stream.id, { youtubeStreamKey: e.target.value })}
                    disabled={isActive}
                    data-testid={`input-youtube-${stream.id}`}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor={`facebook-${stream.id}`} className="text-sm">
                    Facebook Stream Key <span className="text-muted-foreground font-normal">(optional)</span>
                  </Label>
                  <Input
                    id={`facebook-${stream.id}`}
                    placeholder="Leave empty if not needed"
                    type="password"
                    value={stream.facebookRtmpUrl}
                    onChange={(e) => onUpdate(stream.id, { facebookRtmpUrl: e.target.value })}
                    disabled={isActive}
                    data-testid={`input-facebook-${stream.id}`}
                  />
                </div>
              </div>

              {/* YouTube Channel ID for stats */}
              <div className="space-y-2">
                <Label htmlFor={`channel-id-${stream.id}`} className="text-sm flex items-center gap-1.5">
                  <BarChart2 className="w-3.5 h-3.5 text-violet-500" /> YouTube Channel ID
                  <span className="text-muted-foreground font-normal">(for live stats &amp; chat)</span>
                </Label>
                <Input
                  id={`channel-id-${stream.id}`}
                  placeholder="UCxxxxxxxxxxxxxxxxxxxxxxxx"
                  value={stream.youtubeChannelId}
                  onChange={(e) => onUpdate(stream.id, { youtubeChannelId: e.target.value })}
                  data-testid={`input-channel-id-${stream.id}`}
                />
                <p className="text-xs text-muted-foreground">
                  Find it at <code className="bg-muted px-1 rounded">youtube.com/@channel → About → Share → Copy channel ID</code>.
                  Enables live subscriber count, viewer count, and chat.
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="space-y-2">
                  <Label className="text-sm">Layout</Label>
                  <Select
                    value={stream.ratio}
                    onValueChange={(v) => onUpdate(stream.id, { ratio: v as "mobile" | "desktop" })}
                    disabled={isActive}
                  >
                    <SelectTrigger data-testid={`select-ratio-${stream.id}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="mobile">
                        <span className="flex items-center gap-2"><Smartphone className="w-3 h-3" /> Mobile <span className="text-muted-foreground text-xs">480×854</span></span>
                      </SelectItem>
                      <SelectItem value="desktop">
                        <span className="flex items-center gap-2"><Monitor className="w-3 h-3" /> Desktop <span className="text-muted-foreground text-xs">854×480</span></span>
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label className="text-sm">Quality</Label>
                  <Select
                    value={stream.quality}
                    onValueChange={(v) => onUpdate(stream.id, { quality: v as any })}
                    disabled={isActive}
                  >
                    <SelectTrigger data-testid={`select-quality-${stream.id}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="best">Best</SelectItem>
                      <SelectItem value="720p">720p</SelectItem>
                      <SelectItem value="480p">480p</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label className="text-sm">FPS</Label>
                  <Select
                    value={stream.fps}
                    onValueChange={(v) => onUpdate(stream.id, { fps: v as any })}
                    disabled={isActive}
                  >
                    <SelectTrigger data-testid={`select-fps-${stream.id}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="20">20 FPS</SelectItem>
                      <SelectItem value="25">25 FPS</SelectItem>
                      <SelectItem value="30">30 FPS</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label className="text-sm">Auto-Restart</Label>
                  <div className="flex items-center gap-2 h-9">
                    <Switch
                      checked={stream.autoRestart}
                      onCheckedChange={(v) => onUpdate(stream.id, { autoRestart: v })}
                      data-testid={`switch-autorestart-${stream.id}`}
                    />
                    <span className="text-xs text-muted-foreground">{stream.autoRestart ? "On" : "Off"}</span>
                  </div>
                </div>
              </div>

            </CollapsibleContent>
          </Collapsible>

          {/* Stream lock banner */}
          {isActive && locked && pendingAction === null && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-400 text-xs font-semibold">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              Stream locked — stop/restart blocked. Click the lock icon to unlock.
            </div>
          )}

          {/* Confirmation prompt when locked and action pending */}
          {isActive && locked && pendingAction !== null && (
            <div className="flex flex-col gap-2 px-3 py-3 rounded-lg border border-red-500/40 bg-red-500/8 text-sm">
              <div className="flex items-center gap-2 text-red-400 font-semibold">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                {pendingAction === "stop" ? "Stop the live stream?" : "Restart the live stream?"}
              </div>
              <p className="text-xs text-muted-foreground">
                {pendingAction === "stop"
                  ? "This will end the RTMP output. Viewers will lose the stream."
                  : "This will briefly interrupt the RTMP output to reconnect."}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    if (pendingAction === "stop") onStop(stream.id);
                    else onRestart(stream.id);
                    setPendingAction(null);
                  }}
                >
                  {pendingAction === "stop" ? "Yes, stop it" : "Yes, restart"}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setPendingAction(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {!isActive ? (
              <Button
                onClick={() => onStart(stream.id)}
                disabled={!canStart(stream) || isStarting}
                data-testid={`button-start-${stream.id}`}
              >
                {isStarting ? (
                  <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Starting…</>
                ) : (
                  <><Play className="w-4 h-4 mr-2" />Start</>
                )}
              </Button>
            ) : (
              <>
                <Button
                  variant="destructive"
                  onClick={() => {
                    if (locked) { setPendingAction("stop"); return; }
                    onStop(stream.id);
                  }}
                  data-testid={`button-stop-${stream.id}`}
                >
                  {locked ? <Lock className="w-4 h-4 mr-2" /> : <Square className="w-4 h-4 mr-2" />}
                  Stop
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    if (locked) { setPendingAction("restart"); return; }
                    onRestart(stream.id);
                  }}
                  data-testid={`button-restart-${stream.id}`}
                >
                  {locked ? <Lock className="w-4 h-4 mr-2" /> : <RotateCcw className="w-4 h-4 mr-2" />}
                  Restart
                </Button>
              </>
            )}
            <Button
              variant="secondary"
              onClick={() => onToggleMute(stream.id)}
              data-testid={`button-mute-${stream.id}`}
            >
              {stream.muted ? (
                <><VolumeX className="w-4 h-4 mr-2" /> Muted</>
              ) : (
                <><Volume2 className="w-4 h-4 mr-2" /> Audio On</>
              )}
            </Button>
          </div>

          {sourceType === "tiktok" && (
            <LivePreview streamId={stream.id} tiktokUsername={stream.tiktokUsername} ratio={stream.ratio} />
          )}

          {sourceType === "youtube" && stream.youtubeSourceUrl && (
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-between text-muted-foreground"
              onClick={() => onOpenMonitor?.(stream.youtubeSourceUrl, `Stream ${index + 1}`)}
              data-testid={`button-youtube-monitor-${stream.id}`}
            >
              <span className="flex items-center gap-2">
                <Tv className="w-4 h-4" />
                YouTube Monitor
                <span className="w-2 h-2 rounded-full inline-block bg-red-500" />
              </span>
              <Youtube className="w-4 h-4 text-red-500" />
            </Button>
          )}

          <Collapsible open={logsOpen} onOpenChange={setLogsOpen}>
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" className="w-full justify-between text-muted-foreground" data-testid={`button-toggle-logs-${stream.id}`}>
                <span className="flex items-center gap-2">
                  <Terminal className="w-4 h-4" />
                  Logs
                  {logs.length > 0 && (
                    <Badge variant="secondary" className="text-xs">{logs.length}</Badge>
                  )}
                </span>
                {logsOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-2">
              <ScrollArea className="h-48 rounded-md bg-background border p-3 font-mono text-xs" data-testid={`log-area-${stream.id}`}>
                {logs.length === 0 ? (
                  <p className="text-muted-foreground">No logs yet. Start the stream to see output.</p>
                ) : (
                  logs.map((line, i) => (
                    <div key={i} className={`py-0.5 leading-relaxed ${line.includes("ERROR") || line.includes("error") ? "text-red-400" : line.includes("WARN") || line.includes("warning") ? "text-amber-400" : "text-muted-foreground"}`}>
                      {line}
                    </div>
                  ))
                )}
                <div ref={logEndRef} />
              </ScrollArea>
            </CollapsibleContent>
          </Collapsible>
        </CardContent>
      </Card>
    </>
  );
}
