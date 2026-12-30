# 0028 · Images of messages are kept in PostgreSQL and fetched by the runtime

**Status:** accepted · 2026-12-30 · asked for by the owner · builds on [0005](0005-in-vm-runtime-dials-out.md), [0021](0021-model-choice.md)

**Context.** People want to show an agent a screenshot or a design. The installation has one store, PostgreSQL, and no object store. Messages and events are read on every page load and replayed over streams, so megabytes may not be in them. The machine is untrusted and has two channels to the platform. An uploaded file is untrusted too: a browser may one day be asked to open it.

**Decision.**

- **Two tables, one small interface.** `attachments` holds what is known about an image, `attachment_contents` its bytes, both with row-level security. The bytes are only touched through `AttachmentStore` (`put`, `read` with an optional range, `copy`) in `packages/db`. An object store can replace the PostgreSQL one there, without a change in the routes, the contracts or the runtime. No image exceeds 10 MB, which the table checks too; the settings allow 5 MB unless somebody changes them.
- **An upload comes first, then the message names it.** The bytes are the body of a request of their own. The message, its event and the snapshot carry a reference: ID, name, type, size and dimensions. An upload belongs to the person who made it until it is sent, then to the message, and is deleted with it. One that is never sent is deleted after a day.
- **The bytes decide what a file is.** PNG, JPEG, WebP and GIF are recognised by their first bytes, which also give the dimensions. The claimed type and the name decide nothing. SVG is refused, because it is a document that can hold scripts. Nothing is decoded or converted, so no image library runs on untrusted data in the api.
- **The runtime asks for the images of its turn** over the connection it has, in parts of 512 KiB. The api answers only for the turn that this machine was given and for the images of its message. There is no address that somebody could pass on. The files are in a directory of the turn, readable by the user of the session only, and gone when the turn ends.
- **The adapter knows how its CLI takes them.** Claude Code gets them inside the message, Codex as paths. Harness and models say whether they take images; the composer explains it and the api refuses the message with `images_not_supported`.

**Alternatives.** *Bytes in the message or event*: every reload and every reconnect would carry them. *A signed address for the machine*: simple, but it works for whoever has it. *Sending the bytes in `turn.start`*: up to 200 MB in one frame, sent again after every lost connection. *An object store now*: a second system to run, back up and delete from, for an installation on one machine. *Large objects of PostgreSQL*: they have no row-level security.

**Consequences.** Backups grow with the images, and deleting a conversation has to delete them, which the foreign keys do. An installation with many images will want the object store; the interface is the place for it.

A machine that replaces another gets the conversation as text. It says that a message had images and what they were called, not what was on them.
