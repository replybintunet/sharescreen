---
name: Break video decoder and stream volume
description: How break video is composited without stream interruption and how volume/mute works
---

## Break video — secondary decoder, ZERO main-FFmpeg restart

**Rule**: NEVER use `hardKillAndRestart` for break video. The main FFmpeg must stream to YouTube/Facebook uninterrupted at all times.

**How it works**:
- `startBreakDecoder(streamId, videoUrl, panX, panY)` spawns a lightweight secondary FFmpeg:
  `-re -stream_loop -1 -i <url> -vf <scale+crop+rgba> -f rawvideo -r 5 pipe:1`
- Decoder stdout frames → `proc.uiRenderer.setExternalFrame(frame)` → pipe:4
- `OverlayRenderer.startWritingTo` already checks `this.externalFrame`: if set, it forwards that buffer directly instead of rendering canvas
- Break ends → `stopBreakDecoder(streamId)` kills decoder + `setExternalFrame(null)` → canvas overlays resume
- Pan X/Y changes restart the decoder only (not main FFmpeg)
- `updateStreamOverlays` triggers decoder start on: break just activated + url set, url changed, or pan changed

**Pan filter in decoder**:
```
scale='if(gt(iw/ih,W/H),trunc(oh*(iw/ih)/2)*2,W)':'if(gt(iw/ih,W/H),H,trunc(ow*(ih/iw)/2)*2)',
crop=W:H:max(0\,(iw-W)*panX):max(0\,(ih-H)*panY),format=rgba
```
Scale to fill (larger dimension fills target), then crop with pan offset. Backslash-escape commas inside `max(0\,...)` for FFmpeg filter syntax.

**Memory safety**:
- `accumulated` buffer capped: discard frames if buffer > 3 frames ahead
- Decoder uses `-re` for real-time rate, preventing far-ahead buffering
- Decoder auto-restarts on exit while break is still active with same URL

## Volume / mute — also ZERO restart

- `toggleMute`: `proc.volumePipe.setGain(gain)` — VolumeControlPipe on pipe:6
- `liveAudioMuted` / `globalStreamVolume`: `updateAllVolumeGains()` → `setGain()` on all streams

## File cleanup

- `purgeUploadsDir()` + `clearYtDownloadCache()` called in `stopStream` when `activeStreams.size === 0`
- `bintunet-routes.ts` also purges uploads dir on server startup
- `clearYtDownloadCache()` exported from `youtube-source.ts`

## Pan X/Y visibility in control room

- In `control-room.tsx` inline `BreakPanel`, Pan X/Y shows when `bs.breakVideoUrl` is truthy (NOT gated by `breakVideoMode`)
- Default `breakVideoMode` is `"live-bg"` — old bug had gated sliders on `"fullscreen"` only
