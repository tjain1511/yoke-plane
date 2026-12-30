# Brand files

`source/` holds the owner's files, unchanged except for their names. They are the only originals. Every other file is made from them by `scripts/brand/generate.sh`; do not edit those by hand. How the app uses them is in [docs/product/brand.md](../../docs/product/brand.md).

| Source | What it is for |
| --- | --- |
| `source/symbol.svg` | The symbol: two agents (a prompt `>` and a cursor `_`) yoked to one plane |
| `source/symbol-one-color.svg` | The symbol as one shape, with the signs cut out |
| `source/symbol-running.svg` | The symbol at work: a pulse in one stem, then in the other, and a blinking cursor |
| `source/logo.svg`, `source/logo-dark.svg` | Symbol and wordmark for light and dark pages. The same shapes in other colours. The letters are paths, so no font is needed |
| `source/logo.png` | The light logo, 2400 × 665 |
| `source/favicon.svg` | The symbol drawn for small sizes: thicker stems, a solid dot, no signs |
| `source/app-icon.svg`, `source/app-icon.png` | The dark symbol on a rounded square of ink |
| `source/social-banner@2x.png` | The picture for previews of links, 2560 × 1280 |

The SVG files here (`logo.svg`, `symbol.svg` and so on) are for documents: the sources without their metadata, `symbol-dark.svg` for dark pages, and `symbol-one-color.svg` in `currentColor`. The two extra app icons have no round corners, because iOS and Android cut their own; in the maskable one the symbol is 10% smaller, to stay inside the circle that Android may cut.

## Colours

| | Light pages | Dark pages |
| --- | --- | --- |
| Ink: stems, wordmark, app icon | `#14171F` | `#F7F8FA` |
| Orange: left tile | `#FF5A1F` | `#FF5A1F` |
| Blue: right tile | `#2459FF` | `#5B86FF` |
| Signs on the tiles | `#FFFFFF` | `#FFFFFF` |
| Pulses | `#FF8A5C`, `#7F9FFF` | `#FF5A1F`, `#5B86FF` |

The dark pulses are not in the source, which has a running symbol for light pages only: its pale pulses would not show on light stems, so they take the colours of the tiles. In the drawing for small sizes the pulse is wider and longer, or it would be a speck. The banner also has a yellow tile. It belongs to the banner and is not used elsewhere.

## Space and size

- **Clear space:** an eighth of the height of the logo on every side, which is the border in the owner's file.
- **Smallest size:** the logo 20 px high, the symbol 24 px. Below that, down to 16 px, use the drawing of the favicon.
