# Feature map

What a person can do, how to do it in the offline stack, and what must be seen. Use it to check a change by hand or with `scripts/verify.sh <step>`, which drives that step in Chromium and keeps the pictures.

Start with `podman compose up -d --build` and open http://127.0.0.1:5173, or use the script, which has a stack of its own. People: `admin@example.test`, `member@example.test`, `viewer@example.test`, password `password`. Paths are below `/o/acme`. The scripted harness does what the message says ([its words](../../packages/harness-adapters/README.md#fake-harness)).

| Feature | Path | Do | Must be seen | Step, or scenario |
| --- | --- | --- | --- | --- |
| Sign in | `/` | Sign in through the form | The sessions of Acme. After a failure, a page that says so | `first-seconds`, `sign-in-error` |
| New session | `/new` | Type a message, press Enter | The machine starts, then the answer `Echo: …` | `chat` |
| Model, effort, mode | `/sessions/<id>` | Choose them in the composer, send `/model` and `/mode` | The next turn names them | `chat`; `models` |
| Approval | `/sessions/<id>` | `/tool github create_issue {"title":"x"}`, then **Allow** | A question, then a completed call; after **Deny**, a refusal | `chat`; `approvals` |
| Stop and failure | `/sessions/<id>` | `/slow 30` and stop; `/fail boom` | The turn ends at once; the error offers another try | `chat` |
| Reload | `/sessions/<id>` | Reload the page | The same conversation, and it goes on | `chat`; `reload` |
| Images | `/sessions/<id>` | Attach two, remove one, send | The image in the message, also after a reload | `chat`; `images` |
| Background work | `/sessions/<id>` | `/background {"command":"sleep 30"}` | It runs in the panel, can be stopped, and messages go on | `chat`; `activities` |
| Compacting | `/sessions/<id>` | `/compact` from the list of commands, `/compact <what to keep>`, `/autocompact` | A line with the sizes and the summary, and the next turn still knows what was said | `chat`; `compaction` |
| Clearing | `/sessions/<id>` | `/remember a=b`, clear, `/recall a` | `UNKNOWN`, and the files are still there | `wake`; `clear` |
| Terminal | `/sessions/<id>`, panel **Access** | Open a terminal, type, reload | The shell and its lines are there again. An admin who is not the owner has none | `chat`; `terminal` |
| Ports and SSH | the same | Start a server, open its port; stop it; connect with a key | The page in a tab of its own, until the port is closed; "Not listening", and after 30 seconds no row. A public one comes back private | `chat`; `ports` |
| Desktop | `/sessions/<id>/desktop` | Open it, send `/show #ff0000` | A red window, and a picture of it in the chat | `desktop` |
| Pause and wake | `/sessions/<id>` | Wait for the pause, then open a terminal | "Waking up", then a shell with the files from before | `wake`; `idle` |
| Files and changes | panel **Files**, **Changes** | `/write a.md hello`, open it | The file, its preview, the change and its commit | `repositories`; `workspace` |
| Repositories | `/settings/git`, `/new` | Connect an account, choose a repository and a branch | The change committed, pushed and open as a pull request | `repositories` |
| Move | `/sessions/<id>` | Move to another provider | A new machine, and the conversation goes on | `repositories`; `move` |
| End, archive, delete | `/sessions` | End, reopen, archive; **Select** and delete | The list and the sidebar follow; what was deleted is gone for everybody, and a line says so until its machine is gone | `chat`; `end`, `delete`, `sessions-delete` |
| Connectors | `/settings/connectors` | Add one, a credential, a rule; call its tool; rename it | The call works as the person; a refused tool says why; the new name is everywhere, and the short one stays | `connectors`; `connectors-rename` |
| Skills | `/settings/skills` | Write one, choose it for a session, `/skill <name>` | Its instructions, and a note in the chat | `skills` |
| Plugins | `/settings/plugins` | Add one, and look at its servers | What it runs is shown before; its servers are locked; "not ready" until somebody signs in | `chat`; `plugins` |
| Connections | `/settings/secrets` | Add a value, offer it to sessions, `/env <NAME>`; look in a terminal | `set`, and `unset` once it is taken away, in a new shell too. Never the value | `secrets`; `connections` |
| Compute providers | `/settings/providers` | Add a profile with a note, disable it | It can be chosen with its note, then not any more | `repositories`; `providers` demo pages, integration tests |
| Cost and limits | `/settings/usage` | Price a model, set a budget | Turns have a cost; the budget warns, then refuses | `costs`; `governance/usage` |
| Rules and members | `/settings/rules`, `/settings/members` | Change a setting after its preview, roll it back; invite | A member sees the value and cannot change it; the history has both | `governance` |
| Audit | `/audit` | Open it as admin, then as viewer | Who did what; the viewer has no such page | `chat`; `access` |
| Tokens and webhooks | `/settings/automation` | Create one of each | The secret once; a signed call starts a session | `automation` |

Add a row with a new feature, and its step or scenario to `scripts/ci/map.json`.
