# Conventions

## Branches

- `develop` is the integration branch. `master` is not committed to.
- One branch per task: `feat/<task-id>-<slug>`, `fix/…`, `refactor/…`, `docs/…`, `test/…`, `build/…`.
- Merge into `develop` with `--no-ff` after the checks that the change needs pass ([Checks in GitHub Actions](testing.md#checks-in-github-actions)), so each task is one visible merge. Delete the branch after merging.
- Parallel agents work in separate git worktrees and never on the same branch.

## Commits

- Conventional Commits: `type(scope): imperative subject`. Types: `feat`, `fix`, `refactor`, `test`, `docs`, `build`, `chore`, `perf`. Scope is the package or app (`api`, `worker`, `db`, `ui`, `contracts`, …).
- One logical change per commit, including its tests and docs. No drive-by formatting.
- The body says why when the subject cannot. Cite the task ID and requirement numbers where useful (`M1-14`, `R2`).
- Agent commits use `--author="Claude <noreply@anthropic.com>"`. Do not change git configuration.
- A merge into `develop` ends with a trailer that says how it was verified: the tier that ran on the commit that is merged, the number of the GitHub Actions run, and what was done by hand, if anything. Without a run, it says that. No hosts, people or resource IDs.

  ```
  Verified: full, run 1234567890
  Verified: affected, run 1234567890; by hand: scripts/live.sh daytona
  Verified: none, documents only
  ```

  `git log --first-parent --format='%h %s%n  %(trailers:key=Verified)' develop` lists them.
- Never commit `.env*` (except `*.example`), credentials, tokens, login files or raw logs. Check `git status` before each commit.

## TypeScript

- `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`. No `any`; `unknown` at boundaries, narrowed by a zod schema.
- ESM imports with explicit file extensions where the toolchain requires them. No default exports except where a framework demands one.
- Parse, don't validate: data crossing a process boundary is parsed by a schema from `packages/contracts` into a typed value once.
- Errors: domain functions return a result (`{ ok: true, value } | { ok: false, error }`) for expected failures; throw only for bugs and infrastructure faults. HTTP handlers map domain errors to the error envelope by `code`.
- Time: inject a `Clock`. No `Date.now()` in domain or controller logic.
- IDs: UUIDv7 from one helper.
- No ambient singletons. Dependencies are passed in (a small composition root per app).

## Naming

- Files `kebab-case.ts`; types and components `PascalCase`; functions and variables `camelCase`; database identifiers `snake_case`; settings keys `area.name`.
- Events and job kinds are `noun.verb` in the past tense for facts (`turn.completed`) and imperative for commands (`turn.dispatch`).
- Packages are `@yoke/<name>`.

## Module boundaries

- `packages/domain` has no IO and no dependency except `contracts`.
- Repositories are the only code that writes SQL. Every repository function takes a tenant context.
- Apps wire things together and hold transport code (HTTP routes, WebSocket handling, loops). Business rules belong in `domain`.
- Harness quirks live in the harness adapter; provider quirks in the compute adapter. If a caller needs an `if (kind === …)`, the interface is missing a capability.

## Database changes

- A new migration file per change; never edit an applied one.
- A table with `organization_id` must enable and force row-level security and add the tenant policy in the same migration.
- Add the index with the query that needs it.
- Expand first, contract a release later.

## API changes

- Change the schema in `packages/contracts`, the handler and the client in one commit.
- Additive within `v1`. New event types must be ignorable by old clients.
- Every unsafe route states whether it requires an idempotency key.

## UI

- Components live in `packages/ui`; pages and features in `apps/web/src/features/<feature>`.
- Colours, spacing, radii and type come from theme tokens. No raw hex values or pixel constants in feature code.
- Every data view handles loading, empty, error and success. Every interactive element is reachable and operable by keyboard with a visible focus ring, and has an accessible name.
- **Motion** says where something came from or that it changed, and nothing else moves. It comes from the tokens in `packages/ui/src/styles`; a test refuses durations, curves and shadows of their own. Which one to use when, and how high things lie, is in [brand.md](../product/brand.md#depth-and-motion).
  - `--duration-fast` (100 ms) for what answers a hand and for everything that leaves; `transition-colors` alone has it. `--duration-normal` (160 ms) for what appears. `--duration-slow` (240 ms) for what crosses the screen. `ease-enter` to come, `ease-exit` to go, `ease-standard` from one place to another, `ease-spring` for a sheet.
  - Dialogs, sheets, menus, tooltips and messages at the edge bring theirs. A dialog may just be taken off the page, as in `{editing && <EditDialog />}`: a picture of it plays the exit, while the focus and the page go on at once. What holds a secret has `data-secret` (`SecretInput` and `SecretTextarea` bring it), and its dialog leaves no picture.
  - Around the pages of a layout goes `pages`, and each new one rises into its place. In a list, what is added later gets `arrive`, and the list `useArrivals`; what was there at first stays still. `useGlide` lets the other rows glide to their places when one comes or leaves, and fades out the one that left.
  - `--loop-ambient` (2.4 s) is one round of a small picture, and of the light over its words, while something goes on, and nobody waits for its end. Only `glyphs.css`, `status-text.css`, `feedback.css` (the line at the top of the window) and the shapes of `Skeleton` use it.
  - What is happening in a session has a `StatusGlyph` beside its text: `starting` (a machine is on its way), `queued` (a message waits for its turn), `tool` (a tool is called), `working` (the agent works), `cloning` (a repository, or something else that is large, arrives on the machine). Any other wait has `BusyMark`, three small tiles that hop. A loop moves `transform` and `opacity` only, and on a whole `svg` or element, never on a part inside an `svg`: the browser then paints it once and moves it without the page. No `will-change`, no script. It stands still under `prefers-reduced-motion`, and its still picture must say the same.
  - **A session shows one status**, drawn as its machine: `sessionStatus` in `packages/ui` makes it from what the agent does (`SessionState`) and what the machine does (`MachineStatus`), and `SessionStatusBadge` (with its word) or `SessionStatusGlyph` (without) shows it in lists, in the sidebar and in the bar of a session. The first that holds counts: needs approval; failed (the last turn, or the machine); working; queued or background tasks; the machine. Two exceptions: a queued message on a machine that is on its way reads "Starting" or "Waking up", because that is what it waits for, and "Working" and "Background tasks" need a machine that runs. `detail` has both in full, for the tooltip and for screen readers, and is the only place that says "idle". The panel of a session does not repeat it.
  - `WorkAtRisk` stands right after the status, for a machine that is destroyed within `WORK_AT_RISK_WARNING_MS` (48 hours) and still has its files. The chat has the same rule for its banner.
  - The machine is the small computer of `starting`: `awake` smiles and blinks, `asleep` has closed eyes and a "z", `stopping` has heavy lids, `off` has a dark screen, `broken` a frown and an exclamation mark. With its agent: `busy` types, and its eyes are the two tiles of the brand; `asking` raises a hand, `waiting` has a clock and `tending` a wrench. `off` and `broken` do not move. Each is told apart without colour and without motion. What stays for hours in every row of a list takes two rounds of `--loop-ambient`, and neighbours in a list are not in step.
  - The words beside a `StatusGlyph` in the conversation are a `StatusText`: a soft light goes over them. Only the state has it ("Working", "Running"), not a title or what an agent does now, and it goes when the state is over or waits for a person. The words are in the page once, as plain text; the light is a copy that the styles draw. It is a string that may wrap, but not one that is cut with an ellipsis.
  - Never wait for an animation before doing what a person asked for, and never let one move what they are about to click.
  - With `prefers-reduced-motion` everything ends at once and the symbol stands still. Do not animate with JavaScript, which would not know.
- **Loading** has the shapes of what will come, at the same height, so that nothing jumps. A `Skeleton` shows only after 120 ms, so a quick answer has none. `BrandSpinner` is for a page of which nothing is known yet. The other waits have one component each, all in `packages/ui`, and `loading.test.tsx` refuses any other way to draw them (`animate-spin`, `animate-pulse`, a loader icon, a bare "Loading…"):
  - `LoadingLine`: a step with a name, such as "Asking the machine". `glyph` gives it the picture of a `StatusGlyph`, `detail` a place for how far it is.
  - `LoadingRows`: the shapes of a list, with a `label` that is read out. `Skeleton` for any other shape.
  - `Button loading`: what a button does. The words stay.
  - `ProgressLine`: a thin line at the upper edge of the window after 300 ms, for a page, its data or a change that is on its way. The shell has the only one.
  - `BusyMark`: the mark alone, beside words of your own. `Spinner`: the mark with a name for screen readers, where there is no room for words.
- **A form** says what is wrong with a field while somebody types in it (`mode: 'onChange'`), below the field. Not an email address, which is wrong until its last letters: that one is checked when the form is sent. Never when a field is left, because the message would move the button that the person is about to click.
- **A symbol without words** is a button with a name (`IconButton`) and a `Tooltip` that explains it. When it does nothing else, the tooltip gets `openOnPress`, so that a finger can open it too (`WorkAtRisk` is an example).
- **For a finger:** the components of `packages/ui` are at least 44 pixels high where the pointer is coarse (`pointer-coarse:`), whatever a `className` says for a mouse, and text fields have 16 pixels of type, below which Safari zooms in. Something that has to look smaller gets `touch-target relative`: it keeps its look, and 44 pixels around its middle answer. A button in a sentence gets `touch-target-text relative`, which is a little lower, so that it does not cover one in the next line. A finger pulls a dialog or a drawer back to the edge it came from; what needs that movement itself has `data-no-drag`.
- **For a narrow page:** the shell changes at `md`, dialogs at `sm`. A caller sets the width of a dialog with `sm:max-w-*`. A `TableCell` gets the `label` of its column, which shows once the table becomes a list. A cell without one, normally the first, is the heading of its row. Whatever touches the edge of the screen adds `safe-top`, `safe-bottom`, `safe-left` or `safe-right`, as in `pt-safe-top`.
- **A page of the settings** is made of `PageHeader`, `Section`, `Panel`, `List` with `ListRow`, `FormSection`, `SaveBar`, `Facts` and `DangerZone` from `packages/ui`, and of nothing drawn for that page alone. A `Panel` never holds another box. A form is the same code in a page and in a dialog: `FormSection` and `SaveBar` know where they are. A new page needs one entry in `settings-pages.ts`, which gives it its place, its symbol and the words that the search finds it by. The rules are in [settings-layout.md](../product/settings-layout.md).
- Server state through TanStack Query; no fetching in components directly.

## Documentation

- Architecture documents describe what is built. When code and document disagree, fix one of them in the same change.
- A decision that is expensive to reverse gets a record in `docs/architecture/decisions/`.
- Update `docs/progress/tasks.md` and `current-state.md` in the merge that completes a task.

## Review checklist

1. Does it meet the task's acceptance criteria, and is each one tested?
2. Tenant context on every query; policy on every new tenant table?
3. Intent written before external calls; job idempotent?
4. Any secret able to reach a log, event, response or disk?
5. State changes through domain transition functions?
6. Contracts, docs and tracker updated?
7. Check gate green in a container?
8. Does the diff have a trigger of the [reliability checklist](testing.md#reliability-checklist)?
