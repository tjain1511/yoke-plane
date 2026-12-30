# Brand

The logo is the owner's. Everything else is made from it. The originals, their colours, and the rules for space and size are in [assets/brand](../../assets/brand/README.md). The page **Gallery → Brand** of the development stack (http://127.0.0.1:5173/gallery/brand) shows every form in light and dark.

The product is written "Yoke Plane" in text. The wordmark is one lower-case word, as the owner drew it.

## In the app

| Component of `@yoke/ui` | Use |
| --- | --- |
| `BrandLogo` | Symbol and wordmark: the sidebar and the header of pages outside of an organization |
| `BrandMark` | The symbol. `variant="mono"` takes the colour of the text, for empty lists |
| `BrandSpinner` | The app is loading, and nothing is known of the page yet. A page that is known shows its shapes instead (`Skeleton`). Buttons and lines of text have the plain `BusyMark` |
| `BrandWorking` | Above the sign-in, where it goes on from the loading screen. `phase="starting"` lights the tiles in turn; no page uses it now |
| `StatusGlyph` | Beside text that says what is happening in a session. For `working` it is the symbol with a light that goes up each stem in turn; `queued`, `tool` and the small computer that stands for a machine (`starting`, `awake`, `asleep`, `stopping`, `off`, `broken`, and with its agent `busy`, `asking`, `waiting`, `tending`) are pictures of their own, see [conventions.md](../development/conventions.md#ui). `StatusText` is the text, with a light that goes over it |

The colours are custom properties that change with the theme, so no component chooses a file. `theme="dark"` keeps the colours of one theme on any page. Up to 20 px the components use the simpler drawing by themselves.

**The moving symbol** is the owner's running symbol: a pulse goes up one stem, then the other, in 2.4 seconds, and the cursor blinks. While a machine starts, the tiles are dark and light up when a pulse arrives. It is CSS on the inline drawing (`packages/ui/src/styles/brand.css`). It stands still for people who ask their system for less motion. All symbols on a page show the same moment of the loop. That is why the one in `index.html`, which shows before the app has loaded, can be replaced by `BrandSpinner` without a jump.

**The accent** is the blue of the logo: `--brand` with `-foreground`, `-strong`, `-muted` and `-subtle`, each with a value for light and for dark. It marks focus, links in answers, selected text and the icon of the current page. Buttons stay neutral. The orange is for the logo only: white text on it has a contrast of 3.1, and it looks like a warning. `tokens.test.ts` checks the contrasts.

## Outside of the app

- **Browser:** `favicon.svg` follows the system between light and dark; `favicon.ico`, the touch icon, the icons for installing and `manifest.json` are beside it in `apps/web/public`. Titles are `<page> · Yoke Plane`.
- **Previews of links** show the social banner. They need its whole address, which `deploy/containers/web.conf.template` fills in when it sends the page. The development server does not.
- **Sign-in page of Dex:** `deploy/dex/theme` has its logo, favicon and styles, for the local and the hosted stack. The templates are Dex's own, so its texts, the numbered tab order of its fields, the missing alternative text of the logo and the PNG favicon cannot be changed. The page follows the system between light and dark, not what somebody chose in the app.
- **Emails:** the product sends none.

## After a change

Put the new file into `assets/brand/source` under the same name, or change `brand.css`, then:

```sh
podman compose --profile visual build web-demo visual-app
scripts/brand/generate.sh
```

It writes the SVG and PNG files, `packages/ui/src/brand/artwork.tsx` and the loading screen in `apps/web/index.html`. A test of the gate fails when one of the SVG files, the artwork or `index.html` is out of date; it cannot tell for the PNG files. New colours also go into `tokens.css`, where a test compares them with the logo.
