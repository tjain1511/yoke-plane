# 0049 · One visible browser for people and agents

**Status** Accepted, 2027-01-01. Extends [0040](0040-desktop-of-a-machine.md).

The session owner wants to follow browser work in Desktop and take over a sign-in without moving cookies or switching browsers. A separately launched headless browser would have its own tabs and profile.

On an isolated machine with the desktop installer, expose `agent-browser` on the system path. The first command or browser link requests the existing Desktop through a private Unix socket. The runtime serializes startup, uses its clean shell environment, and owns one Firefox process. Firefox chooses an ephemeral loopback WebDriver BiDi port. The CLI attaches to that endpoint using [Firefox attachment](https://agent-browser.dev/cdp-mode). The launcher for the tray and OAuth uses the same CLI. The installation pins the Linux controller archives by version and digest. Do not install a separate Chromium through the CLI.

The socket accepts no command, flag, URL or credential. Its only reply on success is an access port. One private controller directory per guest lets concurrent commands reuse the daemon. The daemon gets a minimal environment and a fixed empty configuration so project settings cannot redirect login links. Neither the Firefox endpoint nor the controller stream belongs in port discovery or forwarding. If the controller cannot be installed, the Browser button and links still open Firefox, which the agent then cannot control.

A person and the agent have the same access to signed-in tabs. Anyone authorized to view the desktop may see their contents. The panel says so to whoever uses the desktop. `agent-browser` is a shell command, so the approval rule for commands of the harness covers it, and nothing else does: a mode that runs commands without asking also lets the agent act in signed-in tabs without asking, past the rules for connectors. Browser state stays within the guest and has no cross-machine restore. Desktop off disables this integration. Shared-host local testing keeps the browser-free image and uses stand-ins. The integration requires an isolated Linux guest with a supported Firefox and glibc.
