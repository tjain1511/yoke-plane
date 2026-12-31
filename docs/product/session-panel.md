# The panel of a session

Everything about a session that is not its conversation is in one panel on its right. This page says what is there, and where the rest went when two panels became one. The code is in `apps/web/src/features/panel`.

## What it is

From 1024 pixels on, a column of five tabs stands at the right edge, each a picture with its name. It never moves. Clicking a tab opens it to the left of the column; clicking the open one closes it, as does **Hide the panel**. Below 1024 pixels one button in the header opens the same tabs in a sheet as high as the screen, which always starts closed.

| Tab | What is there | Its mark |
| --- | --- | --- |
| **Overview** | Repositories with their branch and what is only on the machine; the agent with its account, connectors, skills, plugins, connections, networks and usage; **Add…**; **Details** | A dot: a clone or a private network failed, or a connector needs a credential |
| **Files** | The tree and the viewers | None |
| **Changes** | What there is to commit, push and open; the changed files or the commits | A dot: work that is only on the machine |
| **Outputs** | Artifacts, pull requests, branches | None |
| **Access** | Ports, and who has SSH access | How many ways into the machine are open |

Rules for what is added later:

- **One home for each thing.** What the header, the composer or the conversation shows all the time is not repeated here.
- **Nothing is there for being empty.** A kind of thing that the session does not have is only in **Add…**.
- **A row is one line:** what it is, what is in it, how many. It opens in place to everything there is about it. Rows are not cards, and there are no cards within a section.
- **A mark means that somebody may have to do something.** News does not get one.
- **What only helps support** goes into **Details**.

The address has what is shown (`?view=`), so a link leads to the same. Without it the panel has the tab that the person had last, open or closed as they left it; it opens by itself from 1280 pixels on. The browser keeps that per person, with two widths: one for lists (Overview, Outputs, Access) and one for reading (Files, Changes, an open artifact). What is read can also have the whole page.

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
| Repositories: name, branch, clone | – | Overview, first | It is what the session is about |
| Section without a repository | – | Add… | Was empty |
| "Git reaches these repositories only" | – | Details | A fact about rights, not about the work |
| Activity: subagents and background tasks | Cards in the conversation, indicator above the composer | Removed | The indicator is there while anything runs and has the same list; the cards stay |
| Summary of the changes, commit, push, pull request | Workspace had the same files | Changes, above the files | One place to look and to act |
| Not committed, not pushed | Outputs listed the commits too | Overview, one line that leads to Changes | It is what gets lost with the machine |
| Changed files | Workspace → Changes | Changes, once | While the machine sleeps, the list of the last turn is there instead |
| History | – | Changes → Commits | The same work, seen another way |
| Connectors, skills, plugins, connections: every one that exists, with a box | Settings | One row for each kind that the session has. Open, it has the boxes | The lists pushed everything else out of sight |
| Private networks | – | A row, open by itself after a failure | |
| Ports, as cards with explanations | Outputs, conversation | Access, two lines each | The explanations are tooltips |
| "Opened by" on a port | – | Only when it was somebody else | |
| Open in editor | Header | Removed | The header has it wherever there can be an editor |
| SSH command, SSH access, End access | – | Access | |
| End of the fingerprint of a key | Settings → SSH keys | Removed | The key has a name |
| Usage: a table | Each answer has its own | One row, tokens and cost. Open, it has the table | |
| Images of the conversation | Conversation | Removed from Outputs | They went in and did not come out |
| Room taken by artifacts | – | Only from 80% on | Says nothing before |
| "Branches as of …" | – | Only while the machine cannot be asked | Otherwise it is now |
| ID of the session, created, last active | – | Details | For support; the ID can be copied |
