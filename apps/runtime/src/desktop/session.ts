/** What people find on the desktop: a bar with a terminal, a browser, the open windows and the time. */

const escape = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const TERMINAL =
  "xterm -xrm 'XTerm*selectToClipboard: true' -fa 'DejaVu Sans Mono' -fs 11 -bg '#16181d' -fg '#e6e8ec' -geometry 100x28";

/**
 * The tray and OAuth links attach to the same Firefox as the agent. Without the controller, which may not
 * have been installed, people still get Firefox, and only the agent cannot use it.
 */
export const MANAGED_BROWSER_SCRIPT = `#!/bin/sh
if [ "$#" -eq 0 ]; then
  command -v firefox >/dev/null 2>&1 ||
    ${TERMINAL} -geometry 70x5 -title Browser -e sh -c 'echo "The browser is being installed. It opens when it is ready."; sleep 6' &
  agent-browser open-link >/dev/null 2>&1 && exit 0
  if command -v firefox >/dev/null 2>&1; then exec firefox; fi
  exec ${TERMINAL} -geometry 70x5 -title Browser -e sh -c 'echo "Could not start the session browser. Try again."; sleep 6'
fi
[ "$#" -eq 1 ] || exit 1
case "$1" in http://*|https://*) ;; *) exit 1 ;; esac
# What prints a sign-in link and waits for its callback goes on meanwhile.
{
  agent-browser open-link "$1"
  # Nothing was opened: the controller is not there.
  case $? in 69|127) firefox "$1" ;; esac
} </dev/null >/dev/null 2>&1 &
echo 'Opening the page in the browser of this session. Look at Desktop.' >&2
`;

/** Starts whatever browser there is. One that is still being installed says so instead. */
export const BROWSER_SCRIPT = `#!/bin/sh
if [ "$#" -gt 0 ]; then
  case "$1" in http://*|https://*) ;; *) exit 1 ;; esac
  [ "$#" -eq 1 ] || exit 1
fi
for name in firefox chromium chromium-browser google-chrome; do
  command -v "$name" >/dev/null 2>&1 || continue
  if [ "$#" -eq 0 ]; then exec "$name"; fi
  # Let the caller listen for its callback while the browser stays open.
  "$name" "$1" </dev/null >/dev/null 2>&1 &
  exit 0
done
[ "$#" -eq 0 ] || exit 1
exec ${TERMINAL} -geometry 60x5 -title Browser -e sh -c 'echo "The browser is not installed yet. Try again in a minute."; sleep 6'
`;

/** The configuration of the window manager. `browser`: the path of the script above, or null for none. */
export function windowManagerConfig(browser: string | null): string {
  const programs = [
    { label: 'Terminal', command: TERMINAL },
    ...(browser === null ? [] : [{ label: 'Browser', command: browser }]),
  ];
  const each = (line: (label: string, command: string) => string) =>
    programs.map(({ label, command }) => line(label, escape(command))).join('\n    ');
  return `<?xml version="1.0"?>
<JWM>
  <RootMenu onroot="123">
    ${each((label, command) => `<Program label="${label}">${command}</Program>`)}
  </RootMenu>
  <Tray x="0" y="-1" height="30" autohide="off">
    ${each((label, command) => `<TrayButton label="${label}">exec:${command}</TrayButton>`)}
    <TaskList maxwidth="240"/>
    <Clock format="%H:%M"/>
  </Tray>
  <WindowStyle>
    <Font>DejaVu Sans-10</Font>
    <Width>3</Width>
    <Height>24</Height>
    <Foreground>#aab0bc</Foreground>
    <Background>#2a2e37</Background>
    <Outline>#2a2e37</Outline>
    <Active>
      <Foreground>#ffffff</Foreground>
      <Background>#3d4452</Background>
      <Outline>#3d4452</Outline>
    </Active>
  </WindowStyle>
  <TrayStyle>
    <Font>DejaVu Sans-10</Font>
    <Foreground>#e6e8ec</Foreground>
    <Background>#20232a</Background>
    <Outline>#20232a</Outline>
  </TrayStyle>
  <TaskListStyle>
    <Font>DejaVu Sans-10</Font>
    <Foreground>#aab0bc</Foreground>
    <Background>#20232a</Background>
    <Active>
      <Foreground>#ffffff</Foreground>
      <Background>#3d4452</Background>
    </Active>
  </TaskListStyle>
  <MenuStyle>
    <Font>DejaVu Sans-10</Font>
    <Foreground>#e6e8ec</Foreground>
    <Background>#20232a</Background>
    <Outline>#3d4452</Outline>
    <Active>
      <Foreground>#ffffff</Foreground>
      <Background>#3d4452</Background>
    </Active>
  </MenuStyle>
  <Desktops width="1" height="1">
    <Background type="solid">#30353f</Background>
  </Desktops>
  <FocusModel>click</FocusModel>
  <MoveMode>opaque</MoveMode>
  <ResizeMode>opaque</ResizeMode>
  <Key mask="A" key="Tab">nextstacked</Key>
  <Key mask="A" key="F4">close</Key>
</JWM>
`;
}
