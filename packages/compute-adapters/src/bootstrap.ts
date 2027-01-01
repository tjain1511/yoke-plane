import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { LATEST_VERSION } from '@yoke/contracts';
import type { BootstrapReport, RuntimeBootstrap } from './adapter.ts';
import { desktopEnv, PREPARE_DESKTOP } from './desktop-install.ts';
import { ComputeNotAllowedError, ComputeTimeoutError } from './errors.ts';
import {
  ANTIGRAVITY_DOWNLOADS,
  ANTIGRAVITY_MANIFESTS,
  ANTIGRAVITY_RELEASES,
  HARNESS_PACKAGES,
  type MachineSettings,
} from './machine-settings.ts';

/** `fetch` gives up on a response after five minutes without headers, so stay below that. */
const BOOTSTRAP_TIMEOUT_MS = 270_000;
const PROBE_TIMEOUT_MS = 30_000;

/** A shell command and its variables. Values never become part of the command, which is recorded. */
export interface Script {
  command: string;
  env: Record<string, string>;
}

export interface RuntimeBundle {
  content: Uint8Array<ArrayBuffer>;
  sha256: string;
}

export const sha256 = (content: string | Uint8Array): string =>
  createHash('sha256').update(content).digest('hex');

/** Reads the bundle once. A failure is not remembered. */
export function runtimeBundleLoader(path: string | undefined): () => Promise<RuntimeBundle> {
  let bundle: Promise<RuntimeBundle> | undefined;
  return () => {
    if (path === undefined) throw new ComputeNotAllowedError('no runtime bundle is configured');
    bundle ??= readFile(path).then((file) => {
      const content = new Uint8Array(file);
      return { content, sha256: sha256(content) };
    });
    bundle.catch(() => (bundle = undefined));
    return bundle;
  };
}

/** How a command ended. The exit code is missing when nobody knows, as after a timeout. */
export interface Outcome {
  exitCode: number | null | undefined;
  stdout: string;
  stderr: string;
  reason?: string | null | undefined;
}

/** A way to run commands as root on one machine. */
export interface MachineShell {
  run(script: Script, timeoutMs: number): Promise<Outcome>;
  /** Replaces the file. Safe to repeat. */
  upload(path: string, content: Uint8Array<ArrayBuffer>): Promise<void>;
}

/** Runs a script and returns what it printed. */
export async function execute(shell: MachineShell, script: Script, timeoutMs: number): Promise<string> {
  const { exitCode, stdout, stderr, reason } = await shell.run(script, timeoutMs);
  if (exitCode === 0) return stdout;
  if (exitCode === null || exitCode === undefined) {
    throw new ComputeTimeoutError(`a command in the machine did not finish: ${reason ?? 'still running'}`);
  }
  const token = script.env['TOKEN'];
  const error = token ? stderr.replaceAll(token, '[redacted]') : stderr;
  throw new Error(`a command in the machine failed with ${String(exitCode)}: ${error.trim().slice(-500)}`);
}

/** The bootstrap of `ComputeAdapter`, given a shell. */
export async function installRuntime(
  shell: MachineShell,
  bundle: RuntimeBundle,
  config: MachineSettings,
  boot: RuntimeBootstrap,
): Promise<BootstrapReport> {
  const probe = (await execute(shell, probeScript(bundle, boot.token), PROBE_TIMEOUT_MS)).trim();
  if (probe === 'running') return { started: false, timings: {} };
  const timings: Record<string, number> = {};
  if (probe !== 'installed') {
    const since = performance.now();
    await shell.upload(uploadPath(bundle), bundle.content);
    timings['upload'] = Math.round(performance.now() - since);
  }
  const output = await execute(shell, startScript(bundle, config, boot), BOOTSTRAP_TIMEOUT_MS);
  return {
    started: output.trimEnd().endsWith('started'),
    timings: { ...timings, ...readTimings(output) },
  };
}

/** Where the bundle is uploaded. The script checks it and moves it out of this shared directory. */
const uploadPath = (bundle: RuntimeBundle): string => `/tmp/yoke-runtime-${bundle.sha256}.mjs`;

// The state file holds: boot ID, process ID, its start time, hash of the token. Linux reuses process
// IDs, but not together with a start time in the same boot.
const COMMON = `
set -eu
umask 022
state=/var/lib/yoke/runtime
start_time() { sed 's/^.*) //' "/proc/$1/stat" 2>/dev/null | cut -d' ' -f20; }
process_state() { sed 's/^.*) //' "/proc/$1/stat" 2>/dev/null | cut -d' ' -f1; }
alive() {
  [ -r "$state" ] || return 1
  read -r boot pid started token_hash < "$state" || return 1
  [ "$boot" = "$(cat /proc/sys/kernel/random/boot_id)" ] || return 1
  [ -n "$started" ] && [ "$(start_time "$pid")" = "$started" ] || return 1
  [ "$(process_state "$pid")" != Z ]
}
`;

const PROBE = `${COMMON}
if alive && [ "$token_hash" = "$TOKEN_HASH" ]; then echo running
elif [ -f "/opt/yoke/runtime/$BUNDLE_SHA.mjs" ]; then echo installed
else echo missing
fi
`;

/**
 * Installs the npm packages in `$HARNESSES`, each once per requested version: a machine that is started again
 * keeps the release that `latest` gave it. Needs `now`, `report`, `fail`, and Node.js on the `PATH`.
 */
export const INSTALL_PACKAGES = `
install_packages() {
  for harness in $HARNESSES; do
    installed="$HARNESS_STATE/harness-$(echo "$harness" | tr '/' '_')"
    [ -e "$installed" ] && continue
    since=$(now)
    package=\${harness%@*}
    npm install --global --prefix "$HARNESS_PREFIX" --no-fund --no-audit --loglevel=error "$harness" >/dev/null ||
      fail "could not install $harness"
    # Only for the report, so not knowing it is no reason to stop.
    release=$(node -p 'require(process.argv[1]).version' "$HARNESS_PREFIX/lib/node_modules/$package/package.json" 2>/dev/null) ||
      release=\${harness##*@}
    touch "$installed"
    report "harness:$package@$release" "$since"
  done
}
`;

/**
 * Puts the Antigravity CLI of one version into `$AGY_BIN`. Needs `now`, `report` and `fail`. A version that
 * the platform does not know is taken only while Google's own manifest names it, with the checksum there.
 * For `latest` that is whatever version the manifest names.
 */
export const INSTALL_ANTIGRAVITY = `
install_antigravity() {
  installed="$AGY_STATE/harness-antigravity@$AGY_VERSION"
  if [ -e "$installed" ]; then return 0; fi
  since=$(now)
  if ldd --version 2>&1 | grep -qi musl; then fail 'Antigravity needs a Linux with glibc, and this image has musl'; fi
  case $(uname -m) in
    x86_64) platform=linux_amd64 folder=linux-x64/cli_linux_x64 sum=$AGY_SHA_X64 ;;
    aarch64) platform=linux_arm64 folder=linux-arm/cli_linux_arm64 sum=$AGY_SHA_ARM64 ;;
    *) fail "no Antigravity for $(uname -m)" ;;
  esac
  rm -rf "$AGY_WORK"/.agy.*
  work=$(mktemp -d "$AGY_WORK/.agy.XXXXXX")
  fetch() {
    if command -v curl >/dev/null; then curl -fsSL --retry 3 --max-time 150 -o "$2" "$1"
    else wget -q -T 150 -O "$2" "$1"
    fi || fail "could not download $1"
  }
  url="$AGY_DOWNLOADS/$AGY_VERSION-$AGY_BUILD/$folder.tar.gz"
  release=$AGY_VERSION
  if [ -z "$AGY_BUILD" ]; then
    fetch "$AGY_MANIFESTS/$platform.json" "$work/manifest"
    value() { sed -n 's/.*"'"$1"'"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' "$work/manifest"; }
    release=$(value version)
    [ -n "$release" ] || fail "Antigravity $AGY_VERSION cannot be installed: Google's manifest names no version"
    [ "$AGY_VERSION" = ${LATEST_VERSION} ] || [ "$AGY_VERSION" = "$release" ] ||
      fail "Antigravity $AGY_VERSION cannot be installed: the platform does not know it, and Google serves $release"
    url=$(value url) sum=$(value sha512)
    case $url in "$AGY_DOWNLOADS/"*) ;; *) fail 'the Antigravity download has an unexpected address' ;; esac
  fi
  fetch "$url" "$work/agy.tar.gz"
  echo "$sum  $work/agy.tar.gz" | sha512sum -c - >/dev/null || fail 'the Antigravity download has the wrong checksum'
  tar -xzf "$work/agy.tar.gz" -C "$work" antigravity
  mkdir -p "$AGY_BIN"
  chmod 0755 "$work/antigravity"
  if [ "$(id -u)" = 0 ]; then chown 0:0 "$work/antigravity"; fi
  mv "$work/antigravity" "$AGY_BIN/agy"
  rm -rf "$work"
  touch "$installed"
  report "harness:antigravity@$release" "$since"
}
`;

const START = `${COMMON}
${INSTALL_PACKAGES}
${INSTALL_ANTIGRAVITY}
${PREPARE_DESKTOP}
now() { date +%s%3N; }
report() { echo "timing $1 $(($(now) - $2))"; }
fail() { echo "$1" >&2; exit 1; }

mkdir -p /opt/yoke/runtime /var/lib/yoke
# Two workers may do this at the same time. The runtime must not inherit the lock.
exec 9>/var/lib/yoke/lock
flock 9
if alive && [ "$token_hash" = "$TOKEN_HASH" ]; then echo running; exit 0; fi

runtime="/opt/yoke/runtime/$BUNDLE_SHA.mjs"
if [ ! -f "$runtime" ]; then
  echo "$BUNDLE_SHA  $BUNDLE_UPLOAD" | sha256sum -c - >/dev/null || fail 'the uploaded runtime is damaged'
  install -m 0644 "$BUNDLE_UPLOAD" "$runtime.new"
  mv "$runtime.new" "$runtime"
fi
rm -f "$BUNDLE_UPLOAD"

node_home="/opt/yoke/node-$NODE_VERSION"
if [ ! -x "$node_home/bin/node" ]; then
  since=$(now)
  case $(uname -m) in
    x86_64) arch=x64 sum=$NODE_SHA_X64 ;;
    aarch64) arch=arm64 sum=$NODE_SHA_ARM64 ;;
    *) fail "no Node.js for $(uname -m)" ;;
  esac
  url="$NODE_URL/v$NODE_VERSION/node-v$NODE_VERSION-linux-$arch.tar.gz"
  # Next to its destination, so that the rename below is one step: /tmp is often another file system.
  rm -rf /opt/yoke/.node.*
  work=$(mktemp -d /opt/yoke/.node.XXXXXX)
  if command -v curl >/dev/null; then curl -fsSL --retry 3 --max-time 120 -o "$work/node.tar.gz" "$url"
  else wget -q -T 120 -O "$work/node.tar.gz" "$url"
  fi || fail "could not download $url"
  echo "$sum  $work/node.tar.gz" | sha256sum -c - >/dev/null || fail 'the Node.js download has the wrong checksum'
  mkdir "$work/node"
  tar -xzf "$work/node.tar.gz" -C "$work/node" --strip-components=1
  chmod 0755 "$work/node"
  chown -R 0:0 "$work/node"
  rm -rf "$node_home"
  mv "$work/node" "$node_home"
  rm -rf "$work"
  report node "$since"
fi
PATH="/opt/yoke/harness/bin:$node_home/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

install_packages
if [ -n "$AGY_VERSION" ]; then install_antigravity; fi

# For the repositories of sessions. Without it the machine still works: only a clone says that git is missing.
if ! command -v git >/dev/null; then
  since=$(now)
  if command -v apt-get >/dev/null; then
    export DEBIAN_FRONTEND=noninteractive
    { timeout 60 apt-get update && timeout 90 apt-get -o DPkg::Lock::Timeout=30 install -y --no-install-recommends git ca-certificates; } >/dev/null 2>&1 || true
  elif command -v dnf >/dev/null; then timeout 120 dnf install -y git >/dev/null 2>&1 || true
  elif command -v apk >/dev/null; then timeout 120 apk add --no-cache git >/dev/null 2>&1 || true
  fi
  report git "$since"
fi

# Otherwise a picture of the desktop after a quiet moment takes several round trips, because TCP starts slowly
# again. Some machines do not let even root change it.
echo 0 2>/dev/null >/proc/sys/net/ipv4/tcp_slow_start_after_idle || true

since=$(now)
id yoke >/dev/null 2>&1 || useradd --create-home --shell /bin/sh yoke
home=$(getent passwd yoke | cut -d: -f6)
workdir="$home/work"
install -d -o yoke -g yoke -m 0750 "$workdir"
prepare_desktop

if alive; then
  # Its own session, so this also ends the harness processes it started.
  kill -TERM "-$pid" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do alive || break; sleep 0.5; done
  kill -KILL "-$pid" 2>/dev/null || true
fi

log=/var/log/yoke-runtime.log
(
  # Nothing of this shell's environment is meant for the runtime, except what is set below.
  url=$CONTROL_PLANE_URL token=$TOKEN version=$RUNTIME_VERSION path=$PATH
  desktop_mode=$desktop desktop_dir=$DESKTOP_DIR
  for name in $(env | sed -n 's/^\\([A-Za-z_][A-Za-z0-9_]*\\)=.*/\\1/p'); do unset "$name" 2>/dev/null || true; done
  export PATH="$path" HOME="$home" USER=yoke LOGNAME=yoke LANG=C.UTF-8 NODE_ENV=production
  export YOKE_CONTROL_PLANE_URL="$url" YOKE_RUNTIME_TOKEN="$token" YOKE_RUNTIME_VERSION="$version"
  export YOKE_WORKDIR="$workdir" YOKE_DESKTOP="$desktop_mode" YOKE_DESKTOP_DIR="$desktop_dir"
  cd "$workdir"
  # Some shells export these when they change the directory.
  unset PWD OLDPWD
  exec setsid setpriv --reuid=yoke --regid=yoke --init-groups "$node_home/bin/node" "$runtime" \\
    </dev/null >>"$log" 2>&1 9>&-
) &
pid=$!
echo "$(cat /proc/sys/kernel/random/boot_id) $pid $(start_time "$pid") $TOKEN_HASH" > "$state.new"
mv "$state.new" "$state"
sleep 1
alive || { tail -n 5 "$log" >&2; fail 'the runtime ended at once'; }
report start "$since"
echo started
`;

/** Prints `running`, `installed` or `missing`. */
const probeScript = (bundle: RuntimeBundle, token: string): Script => ({
  command: PROBE,
  env: { TOKEN_HASH: sha256(token), BUNDLE_SHA: bundle.sha256 },
});

/** Installs what is missing and starts the runtime as the user `yoke`. Safe to repeat. */
const startScript = (bundle: RuntimeBundle, config: MachineSettings, boot: RuntimeBootstrap): Script => ({
  command: START,
  env: {
    TOKEN: boot.token,
    TOKEN_HASH: sha256(boot.token),
    CONTROL_PLANE_URL: boot.controlPlaneUrl,
    RUNTIME_VERSION: boot.runtimeVersion,
    BUNDLE_SHA: bundle.sha256,
    BUNDLE_UPLOAD: uploadPath(bundle),
    NODE_VERSION: config.node.version,
    NODE_URL: config.node.downloadUrl,
    NODE_SHA_X64: config.node.sha256.x64,
    NODE_SHA_ARM64: config.node.sha256.arm64,
    ...packagesEnv(config.harnesses),
    ...desktopEnv(config),
    ...antigravityEnv(config.harnesses.find(({ kind }) => kind === 'antigravity')?.version),
  },
});

/** The variables of `INSTALL_PACKAGES`. Antigravity is not a package. */
export function packagesEnv(harnesses: MachineSettings['harnesses']): Record<string, string> {
  return {
    HARNESSES: harnesses
      .flatMap(({ kind, version }) =>
        kind === 'antigravity' ? [] : [`${HARNESS_PACKAGES[kind]}@${version}`],
      )
      .join(' '),
    HARNESS_PREFIX: '/opt/yoke/harness',
    HARNESS_STATE: '/var/lib/yoke',
  };
}

/** The variables of `INSTALL_ANTIGRAVITY`. Without a version nothing is installed. */
export function antigravityEnv(version: string | undefined): Record<string, string> {
  const release = version === undefined ? undefined : ANTIGRAVITY_RELEASES[version];
  return {
    AGY_VERSION: version ?? '',
    AGY_BUILD: release?.build ?? '',
    AGY_SHA_X64: release?.sha512.x64 ?? '',
    AGY_SHA_ARM64: release?.sha512.arm64 ?? '',
    AGY_DOWNLOADS: ANTIGRAVITY_DOWNLOADS,
    AGY_MANIFESTS: ANTIGRAVITY_MANIFESTS,
    AGY_BIN: '/opt/yoke/harness/bin',
    AGY_STATE: '/var/lib/yoke',
    AGY_WORK: '/opt/yoke',
  };
}

/** Reads the `timing <step> <ms>` lines. */
function readTimings(stdout: string): Record<string, number> {
  const lines = stdout.matchAll(/^timing (\S+) (\d+)$/gm);
  return Object.fromEntries(Array.from(lines, ([, step = '', ms]) => [step, Number(ms)]));
}
