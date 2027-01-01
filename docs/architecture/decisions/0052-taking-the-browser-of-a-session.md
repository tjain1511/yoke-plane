# 0052 · A person takes the browser of a session and hands it back

**Status:** accepted · 2027-01-01 · extends [0049](0049-shared-session-browser.md) and [0040](0040-desktop-of-a-machine.md)

An agent and a person share one browser. Two things were missing: the agent could not say that it needs somebody for a sign-in, and a person who typed there raced the agent's next command.

1. **Take control, hand back.** Somebody who uses the desktop takes the browser with one button. The agent's `agent-browser` commands wait meanwhile, for up to 90 seconds each, because harnesses give up on commands after about two minutes. Then the command ends with code 75 and says to run it again later. Handing back lets a waiting command go on. Meanwhile nothing of the agent is attached to the browser ([0049](0049-shared-session-browser.md), amended). A command that waits for the installation or the start of the browser ends the same way, because on a small machine the installation can take minutes.
2. **The agent asks.** `agent-browser ask-person "what is needed"` shows a request in the conversation with **Open desktop**, and waits the same way. The same words again go on waiting and are not shown twice. **Done** or **Hand back** answers it. The request ends with its turn.
3. **Links wait for nobody.** What opens a link for a program (`open-link`) works also while a person has the browser: mostly it is that person's sign-in. The conversation says which site was opened.
4. **It is a courtesy and no lock.** Agent and person are the same user of the machine, so a program could reach the browser around the command. What keeps people apart stays where it was: who may use, watch or open a desktop is decided by the control plane and the VNC server. Only a connection that may use the desktop can take the browser, which both the api and the machine check.
5. **Tied to the connection.** The machine forgets that a person has the browser when their desktop connection ends. Nobody can block an agent by closing a laptop.
6. **The setting `access.agentBrowser`**, on by default and lockable, decides whether agents may use the browser. It goes with the handshake of the runtime and with each turn. People keep their browser, then without a port to attach to. Commands of `agent-browser` are commands of the shell, so tool rules and approvals treat them as such; there are no rules per site.

The machine reports `{ held, driving, asked, opened }` in `machine.report`, as it does with ports. The api keeps the last one in `session_vms.browser` and writes the event `browser.changed`. Of a link only the host is kept, because sign-in links hold secrets. The words of the agent pass the redactor.

This changes one sentence of 0049: the socket takes one line of JSON that names the kind of request (`use`, `open`, `ask`) with a text. It still takes no command and no flag. The link in `open` names its site. It is given to the browser only if it is an `http` or `https` address.

**Not chosen**

- Pausing the whole agent. It can go on with work that needs no browser.
- Detecting that a person types. Moving the mouse over the picture would stop the agent.
- Programs named `chromium` or `google-chrome` that open the browser of the session. Tools which look for those want a Chrome that they can control.
- Turning off the separation of sites in the browser. It saves about 150 MB with three pages open, and the browser is signed in to things.
