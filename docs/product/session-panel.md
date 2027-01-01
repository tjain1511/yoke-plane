# The panel of a session

Everything about a session that is not its conversation is in one panel on its right. This page says what is there, and where the rest went when two panels became one. The code is in `apps/web/src/features/panel`.

## What it is

One button in the header, **Session panel**, opens and closes it. While it is closed nothing of it is on the page, and the conversation has the whole width. The button then has a dot when a tab has a mark, and its tooltip says which and why.

The four tabs are one line across the top of the panel, each with its name beside its icon and a line below the one that is open. All names fit at the width that the panel has at first, 36 rem. Where they do not, as at the smallest width of 24 rem and on a phone, only the open tab keeps its name. The others show their icons, and their names in a tooltip. The row never wraps or scrolls. The end of it has room for the actions of the current tab and **Hide the panel**. From 1024 pixels on the panel is beside the conversation. Below that it is a sheet as high as the screen with the same content, which always starts closed.

| Tab | What is there | Its mark |
| --- | --- | --- |
| **Overview** | Background while there is something in it, Agent, Repositories, Pull requests when there are any, Artifacts, and Details, in this order. An artifact opens in place of the list, with a way back | A dot: a clone or a private network failed, a connector needs a credential, or a connection does not work |
| **Files** | The tree and the viewers | None |
| **Changes** | What there is to commit, push and open; the changed files. Under **Commits** the commits and how far each branch is pushed; without the machine, the branches and the commits not pushed as of the last turn | A dot: work that is only on the machine |
| **Access** | Ports, and who has SSH access | How many ways into the machine are open |

Rules for what is added later:

- **One home for each thing.** What the header, the composer or the conversation shows all the time is not repeated here. Branches and commits are only in Changes, and pull requests and artifacts only in Overview. Beside the work that it belongs to, Changes has the mark of a pull request.
- **Agent always has the same rows,** in the same order: harness and account, Connectors, Skills, Plugins, Connections, Private networks, Usage. One with nothing in it says **None**, and opens like the others to where something can be chosen. Opening a row grants no access. Who cannot change the session does not see the empty ones, except Usage.
- **Repositories is always there,** with **Add repository** beside its title for whoever can add one. Without any it says **No repository**.
- **A row is one line:** what it is, what is in it, how many. It opens in place to everything there is about it. Rows are not cards, and there are no cards within a section.
- **A mark means that somebody may have to do something.** News does not get one.
- **What only helps support** goes into **Details**.
- **It never opens by itself.** The person opens it, or follows something into it: a link to a file, a card of an output, work that was not pushed.
- **One notice for each tab.** When the machine does not run, one line at the top says why and what helps. Below it is what is kept, and what is off says only "Available when the machine runs".
- **It lies one step above the page** (`bg-panel`). What is there to be read, a file or a diff, has the colour of the page again.

The address has what is shown (`?view=`), so a link leads to the same. Without it the panel is as the person left it, open or closed, with the tab they had last. At first it is closed. The browser keeps that per person, with one width for all tabs, so that going from one to another never moves the conversation. **Use the whole page** gives a file or a diff all the room, and keeps it until **Show the conversation beside it**. A preview has **Full screen** in its place.

With the keyboard, the arrow keys move between the tabs, Enter opens one, and the edge of the panel is a separator that the arrow keys move.

## Where everything went

Before, there were a column "Session details" and, beside it, a panel "Workspace". Together they showed the following.

| Item | Also shown in | Now | Why |
| --- | --- | --- | --- |
| State of the agent, state of the machine | Header, sidebar, conversation | Removed | The header has both in one mark, and its tooltip in words |
| Harness and account | Composer, for a new session | Overview, one row | Needed to know whose plan is used |
| Provider, number of the machine, project | – | Details | Hardly ever needed after the start |
| Pauses in, Expires in | Warning above the conversation in the last 48 hours | Details | The warning comes when it matters |
| Limits of the account | Gauge in the composer | Removed | The same numbers, two clicks away from where they matter |
| Settings that apply, and who set them | – | Details | For questions like "why did it pause" |
| Repositories: name, branch, clone | – | Overview, below Agent | It is what the session is about |
| Section without a repository | – | Overview → Repositories → Add repository | The first repository and later ones start in the same place |
| "Git reaches these repositories only" | – | Details | A fact about rights, not about the work |
| Activity: subagents and background tasks | Cards in the conversation, line above the composer | Overview → Background, first | They are work that somebody may want to follow or end while the conversation goes on. Only what runs now, and gone when nothing does; what has ended is in the conversation |
| One agent or command by itself | Its card in the conversation | In place of the Overview, with a way back and an address of its own | An agent: all that it did. A command: its output, which can be followed, copied and downloaded |
| What an earlier turn left running | – | Overview → Background, as **Left running** | Nobody else knows of it. Ending it asks first |
| Summary of the changes, commit, push, pull request | Workspace had the same files | Changes, above the files | One place to look and to act |
| How much is not committed or not pushed | – | Overview, a small mark by the branch that leads to Changes | It is what gets lost with the machine |
| Pull requests, artifacts | Outputs | Overview. Five artifacts at first, then **Show all** | What came out is seen without another tab. Addresses with `view=outputs` still lead there |
| Branches, commits not pushed | Outputs | Changes → Commits, also when the machine sleeps or is gone | They belong to the commits |
| Changed files | Workspace → Changes | Changes, once | While the machine sleeps, the list of the last turn is there instead |
| History | – | Changes → Commits | The same work, seen another way |
| Connectors, skills, plugins, connections: every one that exists, with a box | Settings | Agent has one expandable row for each choice | The lists pushed everything else out of sight |
| Private networks | – | A row in Agent, open by itself after a failure | |
| Ports, as cards with explanations | Outputs, conversation | Access, two lines each | The explanations are tooltips |
| "Opened by" on a port | – | Only when it was somebody else | |
| Open in editor | Header | Removed | The header has it wherever there can be an editor |
| SSH command, SSH access, End access | – | Access | |
| End of the fingerprint of a key | Settings → SSH keys | Removed | The key has a name |
| Usage: a table | Each answer has its own | One row, tokens and cost. Open, it has the table | |
| Images of the conversation | Conversation | Removed | They went in and did not come out |
| Room taken by artifacts | – | Only from 80% on | Says nothing before |
| "Branches as of …" | – | Only while the machine cannot be asked | Otherwise it is now |
| ID of the session, created, last active | – | Details | For support; the ID can be copied |
