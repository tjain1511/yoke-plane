# Navigation

The web app is laid out like the chat products that people use already, so that nobody has to learn it. The idea is taken, not the look: colours, type and symbols are the product's own ([brand.md](brand.md)). The code is in `apps/web/src/features/shell`, on top of `AppShell` in `packages/ui`.

## The sidebar

From top to bottom:

- **New chat** (Alt+Shift+N, ⌥⇧N on a Mac) and **Search** (Ctrl+K, ⌘K).
- **Sessions**: the person's own open sessions by their last activity. Pinned ones first, then by day: Today, Yesterday, Previous 7 days, Older. The small button beside the heading groups by project instead, the project with the newest activity first. More load as the list scrolls.
- **All sessions**, the page with the filters for archived and, for admins, everybody's sessions. **Settings**.
- The person and the organization, with a menu: switch the organization, theme, audit log for admins (which is in the settings too), sign out, and the component gallery during development.

A session has one mark on its right: its machine as a small computer, which also shows what the agent does there.

| Mark | Meaning |
| --- | --- |
| Raises a hand | A tool call waits for approval |
| Frowns, with an exclamation mark | The last turn failed, or the machine did |
| Types, with eyes in the colours of the brand | The agent is working |
| Has a clock | A message is queued |
| Has a wrench | The agent has answered, and background tasks still run |
| Opens its eyes | The machine starts or wakes up |
| Smiles | The machine runs, and nothing goes on |
| Closes its eyes | The machine is being paused or shut down |
| Sleeps | The machine is paused |
| Dark screen | The machine is shut down, or there is none |

The first that holds counts, from the top; only a queued message gives way to a machine that is on its way. A dot on the mark is an answer that the person has not seen; never for the open session. All sessions and the bar of a session show the same status with its word, such as "Working" or "Paused". The tooltip has the whole of it, such as "Machine running · agent is idle", and why something failed. In All sessions a warning sign follows the status when the machine will be destroyed within 48 hours.

The menu of a session, which appears on hover and on focus and is always there on a touch screen, is the same in the sidebar, in All sessions (also with a right click or a long press) and in the bar of a session: open, open in a new tab, copy the link, pin, mark as read, rename, stop the agent, wake or pause the machine, clear the conversation, move to another provider, archive or reopen, end, and delete. It has only what the person may do and what the session allows now. The list shows a pin, a name and an archived session at once. When the server refuses it, the session is as it was, and a message says why. Archiving, moving, ending and deleting ask first; pinning, renaming and archiving can be undone from the message that follows. **Select** in All sessions does the same to several at once: pin, archive or reopen, end, and delete, with one question and a line that says which were refused and why. **Select all on every page** takes the whole list of the filter. Pins and what is unread belong to the person ([how the API keeps them](../architecture/api.md#pins-and-what-is-unread)). The sidebar shows up to 100 pinned sessions.

**Delete session** is for good: the conversation and its files go, and the machine with everything on it. The owner can do it, and admins with every session. The session is gone from all lists at once. All sessions says how many machines are still being removed, and warns when a provider takes more than ten minutes. What was used still counts in Usage ([decision 0056](../architecture/decisions/0056-deleting-sessions.md)).

Ctrl+B (⌘B) or the button beside the logo folds the sidebar to a rail with the icons of New chat, Search, Settings and the person. While a message is being written, the same keys make text bold; see [Writing a message](#writing-a-message). That and the grouping are kept in the browser, per person. Below 768 pixels the sidebar is a drawer, opened from the one bar at the top; see [On a phone](#on-a-phone). The drawer closes when a page opens.

The list asks for changes every 15 seconds. What happens in the open session refreshes it at once. There is no event stream per session.

## Writing a message

The box is the same for a new chat and in a session. It shows Markdown while it is typed: `code`, code blocks, **bold** and _italic_ get their look, and all characters stay, because the agent gets the text exactly as it was typed. The whole box is in a font of one width. In any other, the caret would not stand where the text seems to be.

| Key | Does |
| --- | --- |
| Enter | Sends. Within a code block, a new line |
| Shift+Enter | A new line |
| Ctrl+Enter (⌘Enter) | Sends, also from within a code block |
| Three backticks, then Enter | Starts a code block, which ends with three more on a line of their own |
| Tab, Shift+Tab | Within a code block, move the selected lines. Elsewhere, and after Escape, move the focus |
| A backtick over a selection | Makes it code |
| Ctrl+B, Ctrl+I (⌘B, ⌘I) | Make the selection bold or italic, or undo that. In an empty box Ctrl+B is for the sidebar |

Sent messages show the same Markdown as answers, with the line breaks that were typed. HTML is shown as text, and links lead to the web or to mail only. Every message can be copied as it was written, with the button that appears beside it, or below an answer; on a touch screen it is always there. The line with the model and the tokens opens the tokens by kind, under a pointer, with the focus or after a tap. What the harness did not report is called that.

## Clearing the conversation

**Clear conversation**, in the menu of a session or as `/clear` in the message box, makes the agent forget what was said. The machine, its files and everything chosen for the session stay. The conversation gets the line "Conversation cleared", and what is above it is folded behind **Show earlier messages**. It asks first, because the agent cannot be made to remember again. While the agent works, the question offers to stop it and then clear. No message is deleted, and there is no way to delete single ones ([why](../architecture/decisions/0050-machines-without-messages.md#deleting-messages-not-built)).

## Compacting the conversation

A model can only have so much of a conversation in mind. When that is full, the agent goes on with a summary of the older part, by itself. `/compact` in the message box asks for it before that, for example between two tasks. Messages, files and the machine stay as they are.

- **What to keep:** `/compact keep the API notes` tells the agent what the summary must have. Codex decides that itself, so there only `/compact` alone works, and anything after it is refused with the reason.
- **What you see:** the line "Conversation compacted" where it happened, with "on request" or "automatic, the context was full". Claude Code and Codex say how many tokens it was before and after. Claude Code and Antigravity give the summary, which opens with a click. That of Codex is encrypted for its vendor.
- **When:** it takes a turn of its own and counts like one. While the agent works it waits, and cannot be sent into the running turn. Before the first message on a machine there is nothing to compact, and the answer says so.

To let the agent forget everything instead, [clear the conversation](#clearing-the-conversation).

## The panel of a session

Everything about a session apart from its conversation is in one panel on its right, with the tabs **Overview**, **Files**, **Changes** and **Access**. A button in the header opens and closes it, and has a dot when something in it needs somebody. While it is closed nothing of it is on the page. [What is where, and why](session-panel.md).

## The machine of a session

- **Waking:** a paused machine does not need a message. **Wake machine** is in the menu behind the status in the header, on the last line of the conversation about the machine, and in the panel. A click on **Terminal** or **Desktop** wakes it too, shows the progress where the terminal will be, and opens when it is ready. Cancelling closes only that: the machine still starts, and pauses again when nobody uses it.
- **Starting a new one:** when the machine is gone the button says **Start machine** and asks first, because the files of the old one are gone.
- **Pause now**, behind the status as well, pauses the machine before its time. It is not there while the agent works, nor with a provider that cannot pause.
- **Terminal** in the header opens a shell in the directory of the session, below the conversation. Several are tabs. They are there again after a reload.
- **Open in editor** in the header starts VS Code on the person's computer, connected to that directory. The plain `ssh` command is under **Access** in the panel.
- **Ports:** a server that starts on the machine is a line in the conversation with **Open**, and an entry under **Access** with its address, a QR code, and whether it is private or public. When the server stops, the entry says "Not listening" and leaves after half a minute, unless the server is back. One that was opened with **Add a port** stays until somebody closes it.
- **SSH access**, also under **Access**, lists who can get in with SSH now: with a one-time name or a key, since when, until when, and how many connections are open. **End access** cuts them. A key can log in again until its owner removes it.
- **Settings → SSH keys** has the keys of the person, for programs that are set up once. Where an admin turned off one-time names (**Rules and limits**, "One-time SSH names"), a key is needed for **Open in editor** too, which then stays one click.

## The settings

Every page is in one of five groups: **You**, **Agents**, **Compute**, **Automation** and **Organization**. Which page is where, and what they have in common, is in [settings-layout.md](settings-layout.md).

- **Where there is room** (from 1216 pixels, or 1024 with the sidebar folded) the groups stand to the left of the page and stay in sight.
- **In a narrower window** the first page of the settings is the list of the groups, and each page has a way back: in the bar at the top of a phone, above the title otherwise. A page that a list opened leads back to the list.
- **Find a setting** above the groups looks through the names of the pages, what is in them, and the single rules under **Rules and limits**. Enter opens the first. A rule leads to its line in the long page.
- After a click the title of the new page has the focus, so a screen reader says where one is and Tab goes on from there.

## Search

Finds the person's own sessions by a part of their title, also archived ones, and leads to every page: a new chat, all sessions, the audit log, each page of the settings, and other organizations. Without words it starts with the most recent sessions. Arrow keys move, Enter opens, Escape goes back to where the person was. It does not look into the conversations.

## On a phone

Every page works from 360 pixels on, without scrolling sideways. A chat and the page for a new one fill the window and never scroll as a whole: only the list of sessions, the conversation and the panel do.

- There is one bar at the top. On most pages it has the button for the drawer, the organization and New chat. In a session it is the header of the session: the drawer, the name with the state of the machine below it, the terminal, the desktop, the panel, and the menu, which also renames there.
- Dialogs come from the bottom edge and are as wide as the screen. A finger can pull them down to close them, and the drawer to the left. Questions that need an answer stay. Their buttons stay in sight while a long form scrolls. Search fills the screen. The panel of a session is a sheet as high as the screen.
- A table turns into a list: each row a block with the names of the columns beside the values. This follows the width that the table has, not the window, so it also happens beside a wide sidebar.
- The terminal covers the conversation. A row of keys above it has those that the keyboard of a phone lacks: Ctrl for the next key, Esc, Tab, Ctrl+C and the arrows. A keyboard and a mouse get neither. The desktop covers the conversation as well, and has the same row, with more of the keys that programs with windows use. Above the picture a line says that the agent shares the desktop and its browser, with every account that the person signs in to there. Who only watches does not get it.
- The desktop has one short bar: who has control, Take control or Hand back, a picture for the message, full screen, and one menu with everything else. What the agent asks for is a line below the bar.
- The composer ends above the keyboard and the home bar of the phone.

Under a finger everything is at least 44 pixels in each direction, on a large tablet too: that depends on the pointer, not on the width. How to keep it so is in the [conventions](../development/conventions.md#ui).

## With the keyboard

The sidebar is a navigation landmark after the link to skip it. The sessions are one stop for Tab, at the open one or where the person was last; the arrow keys, Home and End move between them, and Tab goes to the menu of the session and then on to what is below the list. So the settings are never behind hundreds of sessions. The shortcuts do nothing in the terminal and on the desktop, which need every key, and while a dialog is open.
