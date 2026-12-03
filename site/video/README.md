# Triago promo video (source)

A 92.5-second demo video, drawn as a scene sequence on a 1280 x 720 canvas, with burned-in captions and a procedurally composed music bed (no voice-over). Every frame is a pure function of time (`TriagoVideo.render(ctx, t)` in `js/scene.js`: no randomness, no clock), so a frame can be rendered or sought exactly. The music is also deterministic.

Screens are real captures of the running app (`shots/`). The email thread is labelled illustrative, dashboard numbers are invented demo data and say so, and the one thing not built yet (measured time saved) is labelled "Coming". See `SCRIPT.md` for optional live-talking notes.

## Files
- `index.html`, `css/player.css`, `js/player.js`: self-playing page with Play/Pause, Replay, Mute/Unmute, a seek bar and "Record WebM". Browsers block sound until a click, so it starts muted: press Unmute. `index.html?t=12.5` shows one exact frame.
- `js/scene.js`: scenes, captions and timings. `js/music.js`: the music.
- `render.mjs`: renders the poster, exact frames, or the WebM (picture and music) with Edge headless and Node only.
- `capture.mjs`: logs in as the seed users on a local copy of the app, creates invented demo cases through the app, asks for suggestions on one, rates them, and saves screenshots in `shots/` (`l2-rated.png` is the real case page with the suggestion panel).
- `assets/wordmark.svg`: copy of `src/public/brand/wordmark.svg`.
- Output: `../media/triago-demo.webm`, `../media/poster.png`.

## Scenes
| # | Scene | Start | Length |
| - | --- | --- | --- |
| 1 | Title and logo build | 0:00 | 6 s |
| 2 | The problem: a week of emails (illustrative) | 0:06 | 15 s |
| 3 | Level 1 intake: blocked, then through | 0:21 | 12.5 s |
| 4 | Level 2 triage | 0:33.5 | 12 s |
| 5 | How suggestions are made (explainer diagram) | 0:45.5 | 17 s |
| 6 | Suggestion panel and ratings, real case page | 1:02.5 | 9 s |
| 7 | Admin dashboard (demo data) | 1:11.5 | 11 s |
| 8 | Close: working today, coming, tagline | 1:22.5 | 10 s |

Total 92.5 s. Change `SCENES`, `DURATION` and `CAPTIONS` at the top of `js/scene.js` (and `max` in `index.html`).

## Music
Composed in code with WebAudio (`js/music.js`): C major / A minor, 96 BPM, one chord per bar. A soft pad, a plucked arpeggio with a dotted delay, a bass, and a light kick and hat pulse. It follows the storyboard: soft intro (title), sparse and minor (problem), pulse and arpeggio (intake, triage), brighter (explainer and panel), fullest (dashboard), then a resolved ending with a fade-in over 2.5 s and a fade-out over the last 3 s. It is rendered once with an `OfflineAudioContext` (seeded noise, so identical each time), passed through a compressor and a limiter, and normalised to about -19 dBFS RMS with a -1 dBFS peak ceiling. To change it, edit `PROG`, `SECTION` and the instruments in `js/music.js`, then re-record.

## Preview
Serve `site/video` with any static server (images load by relative path), for example `npx http-server site/video`.

## Re-render
Needs Node 22+ and Microsoft Edge (set `EDGE` for another Chromium). No ffmpeg, nothing to install.

```
node site/video/render.mjs poster         # site/media/poster.png (frame at 4.6 s)
node site/video/render.mjs frames 5 31 70 # exact frames to site/video/frames/ (not committed)
node site/video/render.mjs record         # site/media/triago-demo.webm, real time, about 2 minutes
```

To refresh the screenshots: start the app on a free port against a scratch database (migrate, `npm run seed`, and load the corpus with `npx tsx src/db/seeds/rag.ts`), then
`BASE=http://localhost:3122 node --env-file=.env site/video/capture.mjs`. Restart the app between capture runs (the login rate limit trips otherwise). To reset demo data, do not run `TRUNCATE cases CASCADE` (it also empties the `documents` corpus): truncate `feedback, suggestions, attachments, screening_results` and `DELETE FROM cases`.

## MP4
ffmpeg was not installed, so no MP4 is produced. With ffmpeg (for example `winget install Gyan.FFmpeg`):
`ffmpeg -i site/media/triago-demo.webm -c:v libx264 -c:a aac -pix_fmt yuv420p -crf 23 -movflags +faststart site/media/triago-demo.mp4`

## Known limits
The WebM comes from MediaRecorder, so it has no seek index: it plays fine, but dragging the bar may snap to the start in some players. Converting with ffmpeg fixes that.
