# The panel of a session

Everything about a session that is not its conversation is in one panel on its right. This page says what is there, and where to find the rest. The code is in `apps/web/src/features/panel`.

## What it is

One button in the header, **Session panel**, opens and closes it. While it is closed nothing of it is on the page, and the conversation has the whole width. The button then has a dot when a tab has a mark, and its tooltip says which and why.

The four tabs are one line across the top of the panel, each with its name beside its icon and a line below the one that is open. All names fit at the width that the panel has at first, 36 rem. Where they do not, as at the smallest width of 24 rem and on a phone, only the open tab keeps its name. The others show their icons, and their names in a tooltip. The row never wraps or scrolls. The end of it has room for the actions of the current tab and **Hide the panel**. From 1024 pixels on the panel is beside the conversation. Below that it is a sheet as high as the screen with the same content, which always starts closed.

| Tab | What is there | Its mark |
| --- | --- | --- |
| **Overview** | Background while there is something in it, Agent, Repositories, Pull requests when there are any, Artifacts, and Details, in this order. An artifact opens in place of the list, with a way back | A dot: a clone or a private network failed, a connector needs a credential, or a connection does not work |
| **Files** | The tree and the viewers | None |
| **Changes** | What there is to commit, push and open; the changed files. Under **Commits** the commits and how far each branch is pushed; without the machine, the branches and the commits not pushed as of the last turn | A dot: work that is only on the machine |
| **Access** | Ports, and who has SSH access | How many ways into the machine are open. A port without its server is none |

Rules for what is added later:

- **One home for each thing.** What the header, the composer or the conversation shows all the time is not repeated here. Branches and commits are only in Changes, and pull requests and artifacts only in Overview. Beside the work that it belongs to, Changes has the mark of a pull request.
- **Agent always has the same rows,** in the same order: harness and account, Connectors, Skills, Plugins, Connections, Private networks, Usage. One with nothing in it says **None**, and opens like the others to where something can be chosen. Connectors also lists the MCP servers that the plugins of the session need, locked while the plugin is there. Opening a row grants no access. Who cannot change the session does not see the empty ones, except Usage.
- **Connectors has two more lists** when there is something in them: **Added on this machine**, what somebody added to the harness in a terminal, and **From the repository**, what a file of the repository offers ([machine-servers.md](machine-servers.md)).
- **Repositories is always there,** with **Add repository** beside its title for whoever can add one. Without any it says **No repository**.
- **A row is one line:** what it is, what is in it, how many. It opens in place to everything there is about it. Rows are not cards, and there are no cards within a section.
- **A mark means that somebody may have to do something.** News does not get one.
- **What only helps support** goes into **Details**.
- **It never opens by itself.** The person opens it, or follows something into it: a link to a file, a card of an output, work that was not pushed.
- **One notice for each tab.** When the machine does not run, one line at the top says why and what helps. Below it is what is kept, and what is off says only "Available when the machine runs".
- **It lies one step above the page** (`bg-panel`). What is there to be read, a file or a diff, has the colour of the page again.

The address has what is shown (`?view=`), so a link leads to the same. Without it the panel is as the person left it, open or closed, with the tab they had last. At first it is closed. The browser keeps that per person, with one width for all tabs, so that going from one to another never moves the conversation. **Use the whole page** gives a file or a diff all the room, and keeps it until **Show the conversation beside it**. A preview has **Full screen** in its place.

With the keyboard, the arrow keys move between the tabs, Enter opens one, and the edge of the panel is a separator that the arrow keys move.

## What is somewhere else

| Item | Where | Why not in the panel |
| --- | --- | --- |
| State of the agent and of the machine | Header; its tooltip has it in words | It is in sight all the time |
| Limits of the account | Gauge in the composer | They matter where a message is written |
| Time until the machine pauses or expires | Details, and a warning above the conversation in the last 48 hours | The warning comes when it matters |
| Cards of subagents and commands that ended | Conversation | Background has only what runs now |
| Images that were sent | Conversation | They went in and did not come out |
| Usage of one answer | Below the answer | The panel has the sum |
| Open in editor | Header | It is there wherever there can be an editor |
| Keys for SSH | **Settings → SSH keys** | They belong to the person |

Some things show only when they say something: who opened a port, when it was somebody else; the room taken by artifacts, from 80% on; the age of the list of branches, while the machine cannot be asked. Ending a process that an earlier turn left running asks first. Addresses with `view=outputs` lead to the Overview.
