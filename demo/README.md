# Product demo

Run `./demo/run.sh` from the repository root with Podman and Compose. It builds the renderer and starts the synthetic web app without publishing ports. Playwright captures the Sessions list at 1.5× resolution. Remotion renders a silent four-second zoom at 1080p and 30 fps. The script copies the following files out and stops its Compose project.

- `demo/public/sessions.png` is the source still.
- `demo/dist/sessions.mp4` is the H.264 preview.

Both are ignored and replaced on each run. The first build needs network access. The script reuses the development product image when present. After product dependency changes, rebuild it with `podman compose --profile demo build web-demo`. The web app mounts the current source.

## Edit locally

After the first capture, open Remotion Studio with Node 22 and npm in this standalone directory.

```sh
cd demo
npm ci
npx playwright install chromium
npm run studio
```

Edit `src/index.jsx` and run `npm run render` to export the current composition. For local recapture, start `podman compose --profile demo up -d web-demo` at the repository root, then run `npm run demo` in this directory. Capture defaults to the synthetic app on localhost port 5174. Keep the Playwright image and npm version in sync, and update Remotion and its CLI together.
