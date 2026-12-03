# Triago landing page

A standalone static site for the team presentation. It is not served by the app, uses no external hosts, fonts or scripts, and works when opened from disk.

## Open it

- Double-click `site/index.html`, or open it from the browser's File menu.
- Or serve the folder: `cd site && python -m http.server 4177`, then visit http://localhost:4177/ (any free port; not 3000).

## Files

- `index.html`: the page. `css/base.css` and `css/components.css` are copies of the app's brand files (`src/public/css/`); `css/site.css` is page-specific. Re-copy the two if the brand changes.
- `js/site.js`: reveal on scroll, active nav link, demo rating buttons, video fallback. No dependencies.
- `img/`: brand SVGs copied from `src/public/brand/`, plus `poster.svg` for the video.
- `media/triago-demo.mp4`: the demo video, added by the video work. Until it exists the page shows a "video not in this folder yet" message.

## Present it

1. Open the page full screen (F11) in the system's light or dark mode; it follows `prefers-color-scheme`.
2. Walk down the sections with the header links: Problem, How it works, Features, Product, Impact, Demo, Team. Each section animates in once as it scrolls into view.
3. The hero loops by itself: a case is blocked at 3 of 4 details, the missing one is filled in, and it becomes ready for triage. Say that this is the whole idea.
4. In Product, the screens are redrawn with invented data. The rating buttons are clickable for show.
5. Impact is targets from the brief, not results. Say so out loud.
6. Play the video from the Demo section.

## Honesty notes

- Level 2 suggestions and ratings are marked "In progress". Remove the tags (search `In progress` in `index.html`) once they are merged and working.
- All names, numbers and cases in the Product section are made up.

## Motion and accessibility

Animations stop and all content shows when the system asks for reduced motion. The page has a skip link, landmarks, visible focus rings and 44px touch targets.
