# 0021 · Models are listed by the adapter, chosen per session and fixed per turn

**Status:** accepted · 2026-12-29 · builds on [0008](0008-harness-auth-modes.md)

**Context.** People want to switch the model and its reasoning effort inside a conversation, as Claude Code and Codex let them. The platform has no API key with which it could ask a vendor for its models, and which models an account may use is only known to the vendor. The CLIs behave differently when a conversation is resumed: Claude Code goes on with the last model but not with its effort, Codex keeps both.

**Decision.**

- Each harness adapter has a catalogue: ID, label, description, efforts, and the version of the CLI it was read from. It is data in the source, checked without network against the CLI in the runtime image. Antigravity's was read from its CLI by hand, because that is not in the image ([0033](0033-models-of-antigravity.md)).
- A model that is not in the catalogue can be named, unless `model.allowCustom` forbids it. The harness decides whether it exists.
- A session stores what the person chose. `null` means "what the settings say", and stays so when the settings change. A turn stores what it was queued with, so a change never touches a turn that runs or waits.
- The adapters send the model with every turn, also when it is the default, so that the CLI's own memory never decides. Antigravity's CLI has no such memory, so nothing is sent for its default.
- Settings are per harness: `model.<harness>.default`, `.effort` and `.allowed`. The list of allowed models is stronger than the default. A choice that a setting forbids is refused with 422; one that was stored before falls back to the default when the next turn is queued, and the transcript says so.

**Alternatives.** _Asking the CLI at run time:_ it needs a machine, and the choice is made before there is one. _Only free text:_ nobody knows the names. _One setting for all harnesses:_ no model exists in two of them. _Refusing a turn whose stored model became forbidden:_ automation would stop because an administrator changed a list.

**Consequences.** The catalogue has to be read again when a CLI is upgraded; until then new models work by name. Aliases such as `opus` move with the CLI, so a turn also records `reported_model`, the name that the harness says it used. Claude Code may use other models for its own subtasks, which the list of allowed models does not cover.
