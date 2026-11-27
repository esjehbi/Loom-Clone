# Canopy

A self-hosted screen recorder and video-messaging app: record your screen, camera, or both, and share the result with a link. Single-user, no dependencies, no build step.

## Run it

```bash
node server.js
```

Open <http://localhost:3000>, choose a password, and record. Requires Node 18+.

`ffmpeg` is optional but recommended: when it is on your PATH, recordings are remuxed after upload so they seek instantly and report an exact duration.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Interface to bind |
| `DATA_DIR` | `./data` | Where videos, thumbnails and `db.json` live |
| `MAX_UPLOAD_BYTES` | 8 GB | Largest accepted video |

Back up `DATA_DIR` to back up everything.

## Features

**Recording**
- Screen + camera bubble, screen only, or camera only
- Draggable camera bubble in three sizes
- Microphone and system/tab audio mixed together, with a live level meter and mid-recording mute
- Camera, microphone and quality (720p / 1080p) pickers
- Countdown, pause/resume, restart, cancel
- Floating always-on-top controls (Chrome/Edge, Document Picture-in-Picture)
- Optional live transcript (browser speech recognition, Chrome/Edge)
- If an upload fails, retry it or save the file locally — the recording is never lost

**Library**
- Thumbnails, durations, view and comment counts
- Folders, archive, search, rename, delete
- Upload existing WebM / MP4 / MOV files

**Sharing and watching**
- Share link and embed code for every video
- Privacy per video: anyone with the link, password protected, or only you
- Toggle comments and downloads; add a call-to-action button
- Timestamped comments with replies, and emoji reactions pinned to the timeline
- Player with speed control, captions, picture-in-picture, full screen and keyboard shortcuts (`Space`/`K`, `←`/`→`, `F`, `M`, `C`)
- Non-destructive trim of the start and end
- Editable title and description, clickable transcript
- Insights: views, views by day, comments, reactions

## Sharing outside your own machine

Browsers only allow screen and camera capture on `localhost` or HTTPS. To record from, or share to, other devices, put Canopy behind an HTTPS reverse proxy (Caddy, nginx, Cloudflare Tunnel, Tailscale Funnel…) that forwards to `PORT` and sets `X-Forwarded-Proto`.

## Re-branding

Every colour is a CSS variable at the top of `public/css/app.css`.

## Known limits

- Trimming is applied by the player; downloads are the original, untrimmed file.
- Live transcript relies on the browser's speech service, which sends microphone audio to the browser vendor. It is off by default.
- Screen capture is not available in mobile browsers; camera-only recording is.
