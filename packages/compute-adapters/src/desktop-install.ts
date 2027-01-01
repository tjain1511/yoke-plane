import type { MachineSettings } from './machine-settings.ts';

/**
 * How a machine gets its desktop (ADR 0040). The runtime has no rights to install anything, so the bootstrap
 * leaves a program of root behind that waits until the runtime asks. It takes nothing from who asks: what
 * is installed is fixed here. Until then a machine has no more than this script.
 */

/** Where the runtime asks (`request`, a FIFO) and reads how far it is (`state`). */
const DIRECTORY = '/run/yoke-desktop';

/** For the screen. The versions are those of the distribution, whose index is signed. */
const SCREEN_PACKAGES = 'tigervnc-standalone-server tigervnc-common jwm xterm fonts-dejavu-core';

/**
 * Arguments: the directory, `on_demand` or `always`, and the version, the address and the checksums of
 * Firefox and then of Chrome. `state` is one line: `waiting`, `installing`, `ready`, or `failed` with a
 * `DesktopProblem`. `browser` says `ready` with the kind of the browser and its program.
 */
export const DESKTOP_INSTALLER = `#!/bin/sh
set -u
umask 022
dir=$1 mode=$2 version=$3 url=$4 sum_x64=$5 sum_arm64=$6
chrome_version=$7 chrome_url=$8 chrome_x64=$9
shift 9
chrome_arm64=$1
home=\${YOKE_DESKTOP_HOME:-/opt/yoke/desktop}
links=\${YOKE_DESKTOP_LINKS:-/usr/local/bin}
settings=\${YOKE_DESKTOP_SETTINGS:-/etc}
now() { date +%s%3N; }
say() { echo "$*" >"$dir/state.new"; mv "$dir/state.new" "$dir/state"; }
timing() { echo "timing $1 $(($(now) - $2))"; }
have() { command -v "$1" >/dev/null 2>&1; }
has_screen() { have Xvnc && have jwm && have xterm; }
download() {
  if have curl; then curl -fsSL --retry 3 --max-time 240 -o "$1" "$2"
  else wget -q -T 60 -O "$1" "$2"
  fi
}
controller() (
  set -e
  case $(uname -m) in
    x86_64) cpu=x64 digest=1ef2edd9df1c5522ccc9b2d68ce3469e17815205025ca41929aee6291a74f7a6 ;;
    aarch64) cpu=arm64 digest=1d3443581d2c1e6d8e25841235c8c32c22e4a6beb14be83df0400f4148e100a0 ;;
    *) exit 1 ;;
  esac
  target="$home/agent-browser"
  if [ -x "$target" ] && [ "$(cat "$home/controller.version" 2>/dev/null)" = "$digest" ]; then exit 0; fi
  stage=$(mktemp -d "$home/.controller.XXXXXX") || exit 1
  trap 'rm -rf "$stage"' EXIT
  package="cli-linux-$cpu-gnu"
  source="https://registry.npmjs.org/@agent-browser/$package/-/$package-0.45.1.tgz"
  download "$stage/cli.tgz" "$source" || exit 1
  echo "$digest  $stage/cli.tgz" | sha256sum -c - >/dev/null || exit 1
  tar -xzOf "$stage/cli.tgz" package/bin/agent-browser >"$stage/cli" || exit 1
  chmod 0755 "$stage/cli" || exit 1
  mv "$stage/cli" "$target" || exit 1
  echo "$digest" >"$home/controller.version"
)
get_packages() {
  timeout 300 apt-get -o DPkg::Lock::Timeout=60 install -y --no-install-recommends "$@"
}

# Only one of them: the bootstrap may run again while the machine lives.
exec 8>"$dir/lock"
flock -n 8 || exit 0

screen() {
  if has_screen; then return 0; fi
  if [ "$(df -Pk / | awk 'NR == 2 {print $4}')" -lt 900000 ]; then problem=no_space; return 1; fi
  export DEBIAN_FRONTEND=noninteractive
  since=$(now)
  problem=install_failed
  timeout 90 apt-get update || return 1
  get_packages ${SCREEN_PACKAGES} || return 1
  has_screen || return 1
  timing screen "$since"
}

# Starts it once as the user of the session, with its sandbox, which not every kernel allows.
works() {
  trial=$(mktemp -d)
  as=
  if [ "$(id -u)" = 0 ]; then chown yoke "$trial"; as='runuser -u yoke --'; fi
  page=$(cd "$trial" && timeout 60 $as env -i PATH="$PATH" HOME="$trial" "$1" --headless \
    --user-data-dir="$trial/profile" --incognito --no-first-run --disable-dev-shm-usage --dump-dom \
    'data:text/html,<p>it-works</p>' 2>"$trial/log")
  case "$page" in
    *it-works*) rm -rf "$trial"; return 0 ;;
  esac
  echo "$1 does not start with its sandbox:"
  tail -n 5 "$trial/log"
  rm -rf "$trial"
  return 1
}

# Ubuntu has Chromium only as a snap, which containers cannot run, so Google's package takes its place there.
chromium_family() {
  for directory in chromium opt/chrome; do
    mkdir -p "$settings/$directory/policies/recommended"
    # The tabs and the sign-ins of before come back, and nothing runs on without a window.
    echo '{"RestoreOnStartup": 1, "BackgroundModeEnabled": false, "MetricsReportingEnabled": false}' \
      >"$settings/$directory/policies/recommended/yoke.json"
  done
  for name in chromium google-chrome-stable; do
    if have "$name" && works "$name"; then program=$(command -v "$name"); return 0; fi
  done
  if [ "$(df -Pk / | awk 'NR == 2 {print $4}')" -lt 900000 ]; then return 1; fi
  since=$(now)
  # For the controller too.
  get_packages ca-certificates $(have curl || have wget || echo curl) || return 1
  if apt-cache show chromium 2>/dev/null | grep -q '^Version:' \
    && ! apt-cache show chromium | grep -qi snap; then
    name=chromium
    get_packages chromium || return 1
  else
    name=google-chrome-stable
    chrome || return 1
  fi
  if works "$name"; then program=$(command -v "$name"); timing browser "$since"; return 0; fi
  # Never without the sandbox: a page that breaks out would have all that the session has.
  apt-get purge -y "$name"
  return 1
}

chrome() {
  case $(uname -m) in
    x86_64) arch=amd64 sum=$chrome_x64 ;;
    aarch64) arch=arm64 sum=$chrome_arm64 ;;
    *) return 1 ;;
  esac
  mkdir -p "$home" "$settings/default"
  # Its package would otherwise add a source of packages to the machine.
  echo 'repo_add_once="false"' >"$settings/default/google-chrome"
  rm -rf "$home"/.chrome.*
  work=$(mktemp -d "$home/.chrome.XXXXXX")
  file="$chrome_url/google-chrome-stable_\${chrome_version}_$arch.deb"
  why=
  if ! download "$work/chrome.deb" "$file"; then why="could not download $file"
  elif ! echo "$sum  $work/chrome.deb" | sha256sum -c - >/dev/null; then
    why='the Chrome download has the wrong checksum'
  elif ! get_packages "$work/chrome.deb"; then why='could not install Chrome'
  fi
  rm -rf "$work"
  [ -z "$why" ] || { echo "$why"; return 1; }
}

browser() {
  # A machine that has our Firefox keeps it, with the sign-ins in its profile.
  kind=chromium
  if [ ! -x "$home/firefox/firefox" ] && chromium_family; then return 0; fi
  kind=firefox program=firefox
  mozilla
}

# The same everywhere, for where the others do not work.
mozilla() {
  if have firefox && firefox --version 2>/dev/null | grep -Eq "Firefox (1[5-9][0-9]|[2-9][0-9]{2})"; then return 0; fi
  if ldd --version 2>&1 | grep -qi musl; then return 1; fi
  case $(uname -m) in
    x86_64) arch=x86_64 sum=$sum_x64 ;;
    aarch64) arch=aarch64 sum=$sum_arm64 ;;
    *) return 1 ;;
  esac
  since=$(now)
  # Distributions that moved to 64 bits of time renamed them.
  new=
  if apt-cache show libgtk-3-0t64 >/dev/null 2>&1; then new=t64; fi
  get_packages "libgtk-3-0$new" "libasound2$new" libdbus-1-3 libx11-xcb1 libxtst6 xz-utils ca-certificates \
    $(have curl || have wget || echo curl) || return 1
  rm -rf "$home"/.firefox.*
  mkdir -p "$home"
  work=$(mktemp -d "$home/.firefox.XXXXXX")
  file="$url/$version/linux-$arch/en-US/firefox-$version.tar.xz"
  download "$work/firefox.tar.xz" "$file" || { rm -rf "$work"; echo "could not download $file"; return 1; }
  if ! echo "$sum  $work/firefox.tar.xz" | sha256sum -c - >/dev/null; then
    rm -rf "$work"
    echo 'the Firefox download has the wrong checksum'
    return 1
  fi
  tar -xJf "$work/firefox.tar.xz" -C "$work" || { rm -rf "$work"; return 1; }
  mkdir -p "$work/firefox/distribution"
  # A newer one comes with a newer platform, and nobody has to click anything away.
  cat >"$work/firefox/distribution/policies.json" <<'POLICIES'
{"policies": {
  "DisableAppUpdate": true, "DisableTelemetry": true, "DisableFirefoxStudies": true,
  "DontCheckDefaultBrowser": true, "OverrideFirstRunPage": "", "OverridePostUpdatePage": "",
  "SkipTermsOfUse": true, "NoDefaultBookmarks": true, "Homepage": {"StartPage": "previous-session"},
  "UserMessaging": {"ExtensionRecommendations": false, "FeatureRecommendations": false, "SkipOnboarding": true}
}}
POLICIES
  if [ "$(id -u)" = 0 ]; then chown -R 0:0 "$work/firefox"; fi
  chmod 0755 "$work/firefox"
  rm -rf "$home/firefox"
  mv "$work/firefox" "$home/firefox"
  rm -rf "$work"
  ln -sf "$home/firefox/firefox" "$links/firefox"
  timing browser "$since"
}

while :; do
  if [ "$mode" != always ]; then read -r _ <"$dir/request" || true; fi
  mode=on_demand
  if ! has_screen; then say installing; fi
  problem=
  if screen; then
    # The desktop opens now. The browser follows a little later.
    echo installing >"$dir/browser"
    say ready
    if browser && controller; then echo "ready $kind $program" >"$dir/browser"; exit 0; fi
    echo failed >"$dir/browser"
    echo 'there is no browser; the next one who opens the desktop tries again'
  else
    say failed "$problem"
  fi
done
`;

/** What opens a link for programs, where the image has nothing of that name. People and the agent have them. */
const LINK_OPENERS = 'xdg-open sensible-browser x-www-browser www-browser';

/**
 * `agent-browser` on the machine: the CLI, attached to the browser that people see. The runtime starts that
 * with a clean environment, and says when a person has it. Two commands are ours: `ask-person` asks for one,
 * and `open-link` is for links of other programs, which wait for nobody (ADR 0052). 69 says that nothing was
 * opened, so that people can get the browser without it. Who waits hears why: some agents look at a command
 * before it ends, and take one that says nothing for a broken one.
 */
export const AGENT_BROWSER_COMMAND = `#!/bin/sh
set -eu
kind=use text=
case "\${1:-}" in
  ask-person) kind=ask; shift; text="$*"
    if [ -z "$text" ]; then echo 'Say what the person should do: agent-browser ask-person "Sign in to ..."' >&2; exit 2; fi ;;
  open-link) kind=open; text="\${2:-}"
    if [ -n "$text" ]; then set -- tab new "$text"; else set -- tab; fi ;;
esac
answer=$(/opt/yoke/desktop/node -e '
  const [, kind, text] = process.argv;
  const socket = require("node:net").connect("/run/yoke-desktop/user/browser.sock");
  socket.setTimeout(720000, () => socket.destroy(new Error("timeout")));
  socket.on("error", () => process.exit(1));
  const waiting = {
    use: "Waiting for the browser. It may still be installing, which takes some minutes the first time, or a person may be using it.",
    ask: "Waiting for the person.",
  }[kind];
  if (waiting) setTimeout(() => console.error(waiting + " This command is not stuck: let it run."), 2000).unref();
  socket.write(JSON.stringify({ kind, text: text.slice(0, 65536) }) + "\\n");
  socket.pipe(process.stdout);
' "$kind" "$text") || answer=
case "$answer" in
  opened) exit 0 ;;
  done) echo "The person is done. Take a new snapshot before you go on."; exit 0 ;;
  held)
    if [ "$kind" = ask ]; then echo "The person is not done yet. Run the same command again to go on waiting." >&2
    else echo "A person is using the browser. Run the same command again later." >&2; fi
    exit 75 ;;
  starting) echo "The browser is still being prepared. Run the same command again to go on waiting." >&2; exit 75 ;;
  off) echo "The settings of this organization do not let agents use the browser." >&2; exit 1 ;;
  ""|*[!0-9]*) echo "Session browser unavailable. Check /run/yoke-desktop/log and retry." >&2; exit 69 ;;
esac
sockets=/run/yoke-desktop/user/controller
mkdir -p "$sockets"
# The daemon lives beyond a turn. Give it neither turn credentials nor a repository's configuration.
# The browser comes from the packages of the machine, so nothing should tell the agent to install another.
exec env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$HOME" LANG=C.UTF-8 AGENT_BROWSER_SOCKET_DIR="$sockets" \\
  AGENT_BROWSER_NO_VERSION_CHECK=1 \\
  /opt/yoke/desktop/agent-browser --config /opt/yoke/desktop/browser.json --cdp "$answer" "$@"
`;

/**
 * Leaves the installer behind. Needs `fail` and the variables of `desktopEnv`, and the user `yoke`. Sets
 * `desktop` to what the runtime gets as `YOKE_DESKTOP`.
 */
export const PREPARE_DESKTOP = `
prepare_desktop() {
  desktop=$DESKTOP
  if [ "$desktop" = off ]; then return 0; fi
  mkdir -p /opt/yoke/desktop
  cat >/opt/yoke/desktop/install.sh.new <<'INSTALLER'
${DESKTOP_INSTALLER}INSTALLER
  mv /opt/yoke/desktop/install.sh.new /opt/yoke/desktop/install.sh
  install -d -m 0755 "$DESKTOP_DIR"
  install -d -o yoke -g yoke -m 0700 "$DESKTOP_DIR/user"
  mkdir -p "$COMMANDS"
  cat >/opt/yoke/desktop/command <<'COMMAND'
${AGENT_BROWSER_COMMAND}COMMAND
  ln -sf "$node_home/bin/node" /opt/yoke/desktop/node
  echo '{}' >/opt/yoke/desktop/browser.json
  chmod 0755 /opt/yoke/desktop/command
  if [ ! -p "$DESKTOP_DIR/request" ]; then rm -f "$DESKTOP_DIR/request"; mkfifo "$DESKTOP_DIR/request"; fi
  chown root:yoke "$DESKTOP_DIR/request"
  chmod 0620 "$DESKTOP_DIR/request"
  if command -v Xvnc >/dev/null && command -v jwm >/dev/null && command -v xterm >/dev/null; then
    echo ready >"$DESKTOP_DIR/state"
  elif ! command -v apt-get >/dev/null; then
    # Only an image that has everything can show a desktop here.
    echo failed unsupported_system >"$DESKTOP_DIR/state"
    return 0
  elif [ ! -e "$DESKTOP_DIR/state" ]; then echo waiting >"$DESKTOP_DIR/state"
  fi
  # Only now: it takes the place of one that the image has, which goes on working without a desktop.
  ln -sf /opt/yoke/desktop/command "$COMMANDS/agent-browser"
  # The runtime writes the script that they are.
  for name in ${LINK_OPENERS}; do
    command -v "$name" >/dev/null || ln -sf "$DESKTOP_DIR/user/open" "$COMMANDS/$name"
  done
  setsid env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C.UTF-8 \\
    sh /opt/yoke/desktop/install.sh "$DESKTOP_DIR" "$desktop" "$FIREFOX_VERSION" "$FIREFOX_URL" \\
    "$FIREFOX_SHA_X64" "$FIREFOX_SHA_ARM64" "$CHROME_VERSION" "$CHROME_URL" \\
    "$CHROME_SHA_X64" "$CHROME_SHA_ARM64" </dev/null >>"$DESKTOP_DIR/log" 2>&1 9>&- &
}
`;

export const desktopEnv = ({ desktop }: Pick<MachineSettings, 'desktop'>): Record<string, string> => ({
  DESKTOP: desktop,
  DESKTOP_DIR: DIRECTORY,
  COMMANDS: '/usr/local/bin',
  FIREFOX_VERSION: FIREFOX.version,
  FIREFOX_URL: FIREFOX.downloadUrl,
  FIREFOX_SHA_X64: FIREFOX.sha256.x64,
  FIREFOX_SHA_ARM64: FIREFOX.sha256.arm64,
  CHROME_VERSION: CHROME.version,
  CHROME_URL: CHROME.downloadUrl,
  CHROME_SHA_X64: CHROME.sha256.x64,
  CHROME_SHA_ARM64: CHROME.sha256.arm64,
});

/** From `SHA256SUMS` of the release. Mozilla keeps every release at its address. */
const FIREFOX = {
  version: '153.9.0esr',
  downloadUrl: 'https://archive.mozilla.org/pub/firefox/releases',
  sha256: {
    x64: '59d3245692ab4522bac50a8fe06d55e5783f95fe0bae9416bc93b113d3d8bc99',
    arm64: '87a3d06b0737258f1722ec0453897a5a375ecd69f76aa0cee119e49b400dfdc4',
  },
} as const;

/** From the signed index of Google's packages, which keeps earlier versions for a while. */
const CHROME = {
  version: '159.0.8154.112-1',
  downloadUrl: 'https://dl.google.com/linux/chrome/deb/pool/main/g/google-chrome-stable',
  sha256: {
    x64: '41145cd1d7b45a1e6138cb5dd57af3ceadd500693c011638c9befc8be8cede84',
    arm64: '532edb79c34742f2c1a474581ac519c0bcb9fa0a9428e69aa581334e52646d5b',
  },
} as const;
