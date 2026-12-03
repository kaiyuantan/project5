# Triago promo video (source)

An 84-second demo video, drawn as a scene sequence on a 1280 x 720 canvas. Every frame is a pure function of time (`TriagoVideo.render(ctx, t)` in `js/scene.js`: no randomness, no clock), so a frame can be rendered or sought exactly and the video can be re-recorded identically. Captions are burned in, so it works muted. There is no audio.

Real screens come from the running app (`shots/`, captured by `capture.mjs`). The suggestions scene is a labelled concept mock-up; the email thread is labelled illustrative; dashboard numbers are invented demo data and say so on screen. See `SCRIPT.md` for the voice-over.

## Files
- `index.html`, `css/player.css`, `js/player.js`: self-playing HTML presentation with Play/Pause, Replay, a seek bar, and "Record WebM" (plays once and downloads a WebM). `index.html?t=12.5` shows one exact frame.
- `js/scene.js`: the scenes, captions and timings.
- `render.mjs`: renders the poster, exact frames, or the WebM using Edge (headless) and Node only.
- `capture.mjs`: logs in as the three seed users on a local copy of the app, creates invented demo cases through the app, and saves the screenshots in `shots/`.
- `assets/wordmark.svg`: copy of `src/public/brand/wordmark.svg`.
- Output: `../media/triago-demo.webm`, `../media/poster.png`.

## Scenes and durations
| # | Scene | Start | Length |
| - | --- | --- | --- |
| 1 | Title and logo build | 0:00 | 6 s |
| 2 | The problem: a week of emails (illustrative) | 0:06 | 16 s |
| 3 | Level 1 intake: blocked, then through | 0:22 | 16 s |
| 4 | Level 2 triage: list, then case detail | 0:38 | 14 s |
| 5 | Suggestions with citations (concept, not built) | 0:52 | 12 s |
| 6 | Admin dashboard (demo data) | 1:04 | 12 s |
| 7 | Close: working today, coming, tagline | 1:16 | 8 s |

Total 84 s. Change timings in `SCENES`, `DURATION` and `CAPTIONS` at the top of `js/scene.js` (and `max` in `index.html`).

## Preview
Open `site/video/index.html` through any static server (images load by relative path), for example `npx http-server site/video` or the Browser pane. Opening it from `file://` can block the images in some browsers.

## Re-render
Needs Node 22+ and Microsoft Edge (set `EDGE` to another Chromium path if needed). No ffmpeg, nothing to install.

```
node site/video/render.mjs poster         # site/media/poster.png (frame at 4.6 s)
node site/video/render.mjs frames 5 31 70 # exact frames to site/video/frames/ (not committed)
node site/video/render.mjs record         # site/media/triago-demo.webm, real time, about 85 s
```

To refresh the screenshots: start the app on a free port against a scratch database (migrate and seed first), then
`BASE=http://localhost:3734 node --env-file=.env site/video/capture.mjs`. It needs the `SEED_*` logins in `.env` and writes only to `shots/`.

## MP4
ffmpeg was not installed, so no MP4 is produced. With ffmpeg (for example `winget install Gyan.FFmpeg`):
`ffmpeg -i site/media/triago-demo.webm -c:v libx264 -pix_fmt yuv420p -crf 23 -movflags +faststart site/media/triago-demo.mp4`

## Known limits
The WebM comes from MediaRecorder, so it has no seek index: it plays fine, but dragging the bar may snap to the start in some players. Converting with ffmpeg (above) fixes that.
