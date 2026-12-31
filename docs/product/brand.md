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

## Depth and motion

The page **Gallery → Elevation and motion** (`/gallery/motion`) shows every token below, and what uses it, in both themes. The values are in `packages/ui/src/styles/tokens.css`. `motion.test.ts` refuses a shadow, a duration or a curve of its own in a component or a stylesheet, and `tokens.test.ts` checks the contrasts.

**Surfaces**, the lowest first. On light, the page is almost white, the sidebar a shade darker, and what lies on top is white with a shadow. On dark, each is a step lighter, with a hairline of light at its upper edge, because a shadow is hardly seen there.

| Token | For |
| --- | --- |
| `panel` | What stands beside the page: the sidebar |
| `background` | The page |
| `card` | What belongs together on a page |
| `raised` | What a hand uses: the message box, a button with an outline |
| `popover` | What lies over the page for a moment |
| `thumb` | The chosen one of a few on a track of `muted`: a tab, a segment |

**Heights.** Each theme has shadows of its own for them.

| Height | Class | For |
| --- | --- | --- |
| 0 | none | Rows, tables, panels. A line is enough |
| 1 | `shadow-xs` | Cards, buttons, the chosen tab |
| 2 | `shadow-sm` | The message box, a card under a pointer (`lift`) |
| 3 | `shadow-md` | Menus, popovers, tooltips, "Jump to latest" |
| 4 | `shadow-lg` | Dialogs, sheets, messages at the edge |

A bar over something that scrolls has no shadow until something is under it: `ScrollEdge`.

**Text** has a look by what it is for: `TYPE.page`, `dialog`, `section`, `label`, `body` and `meta`. Numbers that change have `tabular-nums` (`LiveValue`). A page has one filled button, for what people came to do; the others have an outline, and those in a row none.

**Motion.**

| What | Duration and curve | How |
| --- | --- | --- |
| A hover, a press, a menu | `fast`, 100 ms, `enter` | The components have it |
| Whatever leaves | `fast` or `normal`, `exit` | The components have it |
| A page, a message, a dialog, a new row | `normal`, 160 ms, `enter` | `pages`, `arrive` with `useArrivals`; from page to page a fade with View Transitions, where the browser has them |
| What takes another place: a chosen tab, the rows of a list after one left | `normal`, `standard` | `SlidingMark` (in `Tabs` and `Segments`), `useGlide` |
| A sheet or a drawer; a check in a box | `slow`, 240 ms, or `normal`; `spring` | `Sheet` and `Dialog`, which also follow a finger |
| A state that has just changed | a trace of the accent, 1.2 s, which nobody waits for | `useChange` with the class `highlight` |

Do:

- Answer at once. A press shows in the same frame, a wait has the shared picture, and a button can say how it went (`outcome` with `useOutcome`).
- Show the outcome before the server has answered where there is no doubt about it, as when renaming, pinning and archiving. When it fails, put back what was there and say so, with a way to try again. Offer **Undo** where it can be undone.
- Say a change where the thing is. A message at the edge is for what happened out of sight.
- Move `transform` and `opacity`. Two exceptions change the layout, because everything below has to move along: the height of a disclosure and the width of the sidebar.

Do not:

- wait for an animation, or let one move what somebody is about to click;
- raise something only to decorate it, or put a card with a shadow into a card;
- animate a whole list when it appears, or a value when a page opens;
- show anything only on hover: a finger has none.

**What goes on moves, and nothing else.** A line of the conversation such as "The machine is starting…" moves only while the session is in that very step. As soon as something settles it, it stands still and says what came of it, such as "The machine did not start in time". That follows from the later events and from the state of the session, never from the kind of the line, so it is the same after a reload.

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
