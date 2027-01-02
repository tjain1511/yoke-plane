# Product demo

Run `./demo/run.sh` from the repository root with Podman and Compose. It builds the renderer and starts the synthetic web app without publishing ports. Playwright captures two checkout conversations in a 1280×720 viewport at 3× pixel density. Remotion renders a silent 14-second sequence in full-screen 4K UHD at 60 fps. The script copies the following files out and stops its Compose project.

- `demo/public/fix.png` and `demo/public/review.png` are the source stills.
- `demo/dist/sessions.mp4` is the H.264 preview.

All three are ignored and replaced on each run. The first build needs network access. The script reuses the development product image when present. After product dependency changes, rebuild it with `podman compose --profile demo build web-demo`. The web app mounts the current source.

## Image quality

The capture step checks both PNGs are 3840×2160. The composition displays them edge to edge at native size to keep text aligned with the pixel grid. PNG intermediate frames and H.264 at CRF 12 limit compression artifacts. Review the MP4 at original size to check fine details. A full export contains 840 frames.

## Recording mode

The demo app at `/o/acme/sessions?video` loads a staged checkout incident. Codex with GPT-5.5 on AWS EC2 prevents duplicate orders. Claude Code with Opus on Daytona checks concurrent requests and repeat purchases. The conversations, results and machines are fixtures, with no live calls or charges. The app retains its Demo badge. Remotion animates the provider captions in the free space below the session list. Keep them aligned with `apps/web/src/demo/demo-video.ts`. The regular demo retains the browser test scenarios.

## Edit locally

After the first capture, open Remotion Studio with Node 22 and npm in this standalone directory.

```sh
cd demo
npm ci
npx playwright install chromium
npm run studio
```

Edit `src/index.jsx` and run `npm run render` to export the current composition. For local recapture, start `podman compose --profile demo up -d web-demo` at the repository root, then run `npm run demo` in this directory. Capture defaults to the synthetic app on localhost port 5174. Keep the Playwright image and npm version in sync, and update Remotion and its CLI together.
