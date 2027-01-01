# Previews

What an agent made can be looked at beside the conversation, in **Files** (what is on the machine now, so the machine has to run) and under **Overview → Artifacts** (what was kept, also after the session).

| File | Shown as |
| --- | --- |
| HTML | The page, with its scripts, styles, pictures and fonts from the same folder. It runs apart from the product and cannot reach it |
| SVG | A picture; in a tab of its own a document |
| PNG, JPEG, GIF, WebP, AVIF, PDF | By the browser |
| MP4, WebM, MOV, MP3, WAV, OGG, M4A | A player that loads what it plays. Which of them play depends on the browser |
| CSV, TSV | A table with the first 500 rows |
| JSON, YAML | A tree to open and close. In Files the text comes first |
| Jupyter notebook | Its cells and what they said when they ran. Nothing runs |
| Text with colours of a terminal | The colours, from the end |
| Markdown | As a document |
| Everything else, also Word, Excel and PowerPoint | Its type and size, and a download |

- **Preview / Source** changes between the two for everything that is text.
- **Full screen** shows the preview as large as the window. Escape closes it.
- **Open in a new tab** leads to the page or file alone. For tables, trees, notebooks and logs it is the workspace, over the whole page.
- A page may copy text when somebody clicks in it. The product then says so.
- An address of a preview works for the person who opened it, for 15 minutes, and ends when they sign out. It is not a link to share. There are no public links.

What a page may load from the internet is a setting, **What a shown page may load** (`workspace.previewNetwork`), which an organization can lock.

Without an address for pages (`YOKE_PORTS_URL`) HTML is shown without the files next to it.

Decision: [0048](../architecture/decisions/0048-previews-and-vendor-artifacts.md).
