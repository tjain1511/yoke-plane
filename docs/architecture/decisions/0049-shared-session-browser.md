# 0049 · One visible browser for people and agents

**Status:** accepted · 2027-01-01, amended 2027-01-02 · extends [0040](0040-desktop-of-a-machine.md) · extended by [0052](0052-taking-the-browser-of-a-session.md)

The session owner wants to follow browser work in Desktop and take over a sign-in without moving cookies or switching browsers. A separately launched headless browser would have its own tabs and profile.

On an isolated machine with the desktop installer, expose `agent-browser` on the system path. The first command or browser link requests the existing Desktop through a private Unix socket. The runtime serializes startup, uses its clean shell environment, and owns one browser process with one profile in the home of the machine. The runtime picks a free loopback port for the browser's DevTools protocol, and the CLI attaches to it. The launcher for the tray and OAuth uses the same CLI. The installation pins the Linux controller archives by version and digest. Do not install a separate browser through the CLI.

The socket accepts no command, flag, URL or credential. Its only reply on success is an access port, or that a link was opened. One private controller directory per guest lets concurrent commands reuse the daemon. The daemon gets a minimal environment and a fixed empty configuration so project settings cannot redirect login links. Neither the browser endpoint nor the controller stream belongs in port discovery or forwarding. If the controller cannot be installed, the Browser button and links still open the browser, which the agent then cannot control.

A person and the agent have the same access to signed-in tabs. Anyone authorized to view the desktop may see their contents. The panel says so to whoever uses the desktop. `agent-browser` is a shell command, so the approval rule for commands of the harness covers it, and nothing else does: a mode that runs commands without asking also lets the agent act in signed-in tabs without asking, past the rules for connectors. Browser state stays within the guest and has no cross-machine restore. Desktop off disables this integration. Shared-host local testing keeps the browser-free image and uses stand-ins. The integration requires an isolated Linux guest with glibc.

## Amended 2027-01-02 · Chromium instead of Firefox

The first version started Firefox with `--remote-debugging-port` for people and agents alike. Firefox then tells every page that it is automated (`navigator.webdriver`) and shows a robot in its address bar for as long as it runs, also when nobody is attached. Sites refused the sign-ins of the people who own the accounts.

1. **Which browser.** Debian's `chromium` where the distribution has the package, Google Chrome on Ubuntu, which has Chromium only as a snap. Its package would add Google's source of packages to the machine; that is turned off. Chrome comes under Google's terms.
2. **The sandbox stays on.** The installer starts the browser once as the user of the session. Where the kernel does not allow its sandbox, the package is removed and Firefox takes its place, with the limits above. Nothing ever starts a browser with `--no-sandbox`.
3. **Attached only while the agent uses it.** The first command of the agent attaches. **Take control** and the end of a turn end the process of the CLI, so nothing of the agent is connected to the browser. While a person has control, the runtime repeats that each second, for a command that got its answer just before. The page, what was typed and the sign-in stay, because the browser is not started again. The next command attaches again. A command that somebody types in a terminal while no turn runs has no such end: there the tool lets go about 60 seconds after the last command has ended. That is long enough to read a snapshot and use its references, which are lost with the process. Within a turn there is no such limit, because an agent can think for minutes between two commands.
4. **No port where the agent may not use it.** With `access.agentBrowser` off the browser starts without the port. Firefox does too, and there a link of a program starts it again, because it takes none from outside. The setting comes with the handshake of the runtime and with each turn. A browser that runs is closed and started again without the port, with its tabs, but not while a person has control.
5. **Closed in good order.** The runtime asks Chromium to close when it stops. Tabs and cookies come back at the next start, without a question, also cookies that last until the browser is closed. After a crash, or where the whole machine is shut down at once, what changed in the last 30 seconds or so can be missing. A lock in the profile whose process has ended is removed.
6. **Machines that have our Firefox keep it**, with its profile, until they are replaced. There the CLI stays attached, because links are opened through it.

**What pages are told.** Chromium sets `navigator.webdriver` when it is started with `--enable-automation` or `--headless`, or with `--remote-debugging-port=0`. We use none of these: the window is real, and the port is a number. So a page reads `false`, for people and also while the agent is attached. This is what the browser does by itself with that flag. Nothing is added to change what a page can read: no extension, no script in pages, no other user agent, no patched browser, and captchas are left to people. Sites can still see that an agent is at work, by its speed and its clicks for example, and may refuse it or ask for a person, also after a person has signed in.

`e2e/desktop-browser.sh` checks this with the real browsers and the real CLI.

**Not chosen**

- Firefox with its remote control turned on and off while it runs, through a configuration script. It works, but rests on internals of Firefox, and a page that was loaded while the agent had it goes on saying that it is automated.
- Starting the browser again when control changes hands. It loses what a person or the agent was in the middle of.
- Leaving the CLI attached, but idle, while a person has control.
