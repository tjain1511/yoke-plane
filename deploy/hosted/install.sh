#!/bin/sh
# Installs or upgrades the hosted control plane on this machine: Ubuntu 26.04 LTS. Run it as root.
#
#   sudo YOKE_PUBLIC_HOST=<host name> sh install.sh [--rotate-admin-password] <bundle.tar.gz>
#
# The bundle comes from deploy/hosted/bundle.sh. The settings are listed in configure.sh; later runs
# need none, and keep the data and the secrets. YOKE_WAIT_SECONDS (300) limits the wait at the end, and
# YOKE_MACHINE_WAIT_SECONDS (90) the one for machines that are starting when an upgrade begins.
# YOKE_INSTALL_ONLY_FILES=1 stops before the containers, to try the rest where there is no systemd.
#
# Everything belongs to the user `yoke`, whose rootless Podman runs the containers:
#   /var/lib/yoke/src          the unpacked bundle
#   /var/lib/yoke/hosted.env   settings and secrets, mode 600
set -eu

user=yoke
home=/var/lib/yoke
env_file=$home/hosted.env

say() { echo "== $1"; }
fail() {
  echo "install.sh: $1" >&2
  exit 1
}

rotate=
if [ "${1:-}" = --rotate-admin-password ]; then
  rotate=$1
  shift
fi
[ $# -eq 1 ] || fail 'usage: install.sh [--rotate-admin-password] <bundle.tar.gz>'
bundle=$1
[ "$(id -u)" -eq 0 ] || fail 'run this as root'
[ -r "$bundle" ] || fail "cannot read $bundle"
revision=$(tar -xzOf "$bundle" yoke-plane/REVISION 2>/dev/null) || fail "$bundle was not made by bundle.sh"
if [ ! -e "$env_file" ] && [ -z "${YOKE_PUBLIC_HOST:-}" ]; then fail 'YOKE_PUBLIC_HOST is required'; fi

# Podman without root, a Compose provider, and what configure.sh and the check at the end need.
packages='podman podman-compose uidmap passt aardvark-dns catatonit dbus-user-session libpam-systemd apache2-utils openssl curl ca-certificates'
missing=
for package in $packages; do
  dpkg-query -W -f '${Status}' "$package" 2>/dev/null | grep -q 'ok installed' || missing="$missing $package"
done
if [ -n "$missing" ]; then
  say "installing$missing"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  # shellcheck disable=SC2086 # a list of names
  apt-get install -y -q --no-install-recommends $missing
fi

if ! id "$user" >/dev/null 2>&1; then
  say "creating the user $user"
  useradd --system --user-group --create-home --home-dir "$home" --shell /usr/sbin/nologin "$user"
fi
chmod 0700 "$home"
# System users get no subordinate IDs by themselves. Containers need them.
grep -q "^$user:" /etc/subuid 2>/dev/null || usermod --add-subuids 1000000-1065535 "$user"
grep -q "^$user:" /etc/subgid 2>/dev/null || usermod --add-subgids 1000000-1065535 "$user"

# Without a first change there is nothing to go back to, so what follows can be repeated after a failure.
say "unpacking $revision"
rm -rf "$home/src.new"
mkdir "$home/src.new"
tar -xzf "$bundle" -C "$home/src.new" --strip-components=1 --no-same-owner
chown -R "$user:$user" "$home/src.new"
rm -rf "$home/src"
mv "$home/src.new" "$home/src"
install -m 0755 "$home/src/deploy/hosted/yoke-hosted" /usr/local/sbin/yoke-hosted

say 'settings and secrets'
# The password is shown at the end, also when something fails before that: it is stored nowhere.
password=
show_password() {
  if [ -n "$password" ]; then
    echo "admin password, shown only now: $password"
    password=
  fi
}
trap show_password EXIT
password=$(
  cd "$home"
  # shellcheck disable=SC2086 # empty or one word
  runuser -u "$user" -- env -i PATH="$PATH" YOKE_IMAGE_TAG="$revision" \
    YOKE_PUBLIC_HOST="${YOKE_PUBLIC_HOST:-}" YOKE_PORTS_HOST="${YOKE_PORTS_HOST:-}" YOKE_ADMIN_EMAIL="${YOKE_ADMIN_EMAIL:-}" \
    YOKE_ORGANIZATION="${YOKE_ORGANIZATION:-}" YOKE_ENABLED_HARNESSES="${YOKE_ENABLED_HARNESSES:-}" \
    YOKE_ALLOW_STORED_SUBSCRIPTIONS="${YOKE_ALLOW_STORED_SUBSCRIPTIONS:-}" \
    YOKE_TLS="${YOKE_TLS:-}" YOKE_ACME_CA="${YOKE_ACME_CA:-}" \
    YOKE_MEMBER_EMAILS="${YOKE_MEMBER_EMAILS:-}" YOKE_GOOGLE_CLIENT_ID="${YOKE_GOOGLE_CLIENT_ID:-}" \
    YOKE_GOOGLE_DOMAINS="${YOKE_GOOGLE_DOMAINS:-}" \
    sh "$home/src/deploy/hosted/configure.sh" $rotate "$env_file"
)

if [ -n "${YOKE_INSTALL_ONLY_FILES:-}" ]; then
  say 'stopping before the containers, as asked'
  exit 0
fi

say 'preparing the machine for containers of a user'
echo 'net.ipv4.ip_unprivileged_port_start = 80' >/etc/sysctl.d/60-yoke-hosted.conf
sysctl -q -p /etc/sysctl.d/60-yoke-hosted.conf
# Keeps the user's services, and with them the containers, running without a login and after a reboot.
loginctl enable-linger "$user"
uid=$(id -u "$user")
systemctl start "user@$uid.service"
runuser -u "$user" -- env XDG_RUNTIME_DIR="/run/user/$uid" systemctl --user enable podman-restart.service

say 'building the images'
# One at a time, for the sake of memory. They share all but the last steps.
for service in proxy idp migrate web gateway sign-in worker api; do yoke-hosted build "$service"; done
say 'starting'
# Stopped first, so that no old service works on a database that is being migrated.
if [ -n "$(yoke-hosted ps -q)" ]; then
    sh "$home/src/deploy/hosted/wait-for-machines.sh" "${YOKE_MACHINE_WAIT_SECONDS:-90}"
    # An upgrade migrates the database, and a migration cannot be taken back.
    if yoke-hosted exec -T postgres pg_isready -q -U yoke >/dev/null 2>&1; then
        say 'backing up the database'
        backups=/var/backups/yoke
        backup="$backups/before-upgrade-$(date -u +%Y%m%dT%H%M%SZ).dump"
        mkdir -p "$backups"
        chmod 700 "$backups"
        (umask 077 && yoke-hosted exec -T postgres pg_dump -U yoke -Fc yoke >"$backup") ||
            fail "the database could not be backed up to $backup; nothing was changed"
        [ "$(head -c 5 "$backup")" = PGDMP ] ||
            fail "the backup $backup is not a database dump; nothing was changed"
        # The five newest stay.
        ls -1t "$backups"/before-upgrade-*.dump | tail -n +6 | xargs -r rm -f
    fi
    # First and alone: it hands its unfinished jobs back, for which it needs the database.
    yoke-hosted stop worker
    yoke-hosted down
fi
yoke-hosted up -d

host=$(sed -n 's/^YOKE_PUBLIC_HOST=//p' "$env_file")
trust=
if grep -q '^YOKE_TLS=internal$' "$env_file"; then trust=--insecure; fi
say "waiting for https://$host"
deadline=$(($(date +%s) + ${YOKE_WAIT_SECONDS:-300}))
until curl -fsS --max-time 10 $trust --resolve "$host:443:127.0.0.1" -o /dev/null "https://$host/api/readyz" 2>/dev/null; do
  if [ "$(date +%s)" -ge "$deadline" ]; then
    yoke-hosted ps || true
    yoke-hosted logs --tail 20 proxy api setup migrate || true
    fail "https://$host does not answer; see the logs above, and that ports 80 and 443 are open to the internet"
  fi
  sleep 3
done

# Silence would look the same as nothing to report, also to a search for secrets.
if [ -z "$(yoke-hosted logs --tail 5 api 2>/dev/null)" ]; then fail 'the services run, but their logs cannot be read'; fi

# Images of earlier revisions. Volumes are never touched.
yoke-hosted podman images --format '{{.Repository}}:{{.Tag}}' |
  grep '^localhost/yoke-hosted-' | grep -v ":$revision\$" |
  while read -r image; do yoke-hosted podman rmi "$image" >/dev/null || true; done
yoke-hosted podman image prune -f >/dev/null

yoke-hosted ps
say "ready: https://$host, sign in as $(sed -n 's/^YOKE_ADMIN_EMAIL=//p' "$env_file")"
