#!/bin/sh
# Billable. One session at a real provider, through an installation on the internet (docs/development/hosted.md):
# connects the provider, two turns or more with a real harness, a terminal, the end, and the machine gone.
#
#   YOKE_HOSTED_URL=https://<host> YOKE_HOSTED_PASSWORD_FILE=<file> e2e/hosted-live.sh daytona|aws-ec2|railway [claude-code|codex|antigravity]
#
#   YOKE_LIVE_ENV_FILE  default .env.live, with YOKE_LIVE_BUDGET_USD and the credentials
#   YOKE_HOSTED_USER    default admin@example.test
#   YOKE_HOSTED_ORG     default main
#   HOSTED_IDLE=0,100   also waits until the machine is paused, or destroyed where there is no pause, and
#                       then so many seconds before the next message; once for each number
#   HOSTED_CONNECTOR_URL  a public MCP server without sign-in that the agent then has to call
#   HOSTED_PORT=1       also reads pages from a port of the machine
#   HOSTED_UPGRADE=1    also waits until you upgraded the installation, then goes on with the session
#   HOSTED_CHECK=features  instead: permission modes, models, tokens and limits, and a public repository
#   HOSTED_CHECK=private-repository  instead: a private repository with GITHUB_ACCESS_TOKEN of the file, a
#                       fine-grained token. Only reads at GitHub. HOSTED_REPOSITORY=<owner>/<name>, with a
#                       README.md, and HOSTED_REPOSITORY_REF, a branch of it; any HOSTED_IDLE also waits for
#                       the pause. For a moment it changes who may own repositories in the organization
#   HOSTED_CHECK=machine-servers  instead, with claude-code: an MCP server added in a terminal, and the one
#                       that a public repository names, used by the real model (three turns). Makes the
#                       profile HOSTED_PROFILE and deletes it
#   HOSTED_CHECK=latency  instead: how far away machines are, without a turn. HOSTED_REGIONS=<region>,<region>: one
#                       profile and one session in each, both removed after it. HOSTED_ACCOUNT names a harness
#                       account that is there. Without HOSTED_REGIONS it only lists the profiles and regions
#   HOSTED_CHECK=harness-connector  instead, with claude-code: a connector that the harness connects to, by
#                       its name HOSTED_CONNECTOR, with the sign-in that the person has stored. Calls its tool
#                       HOSTED_TOOL once, which has to change nothing, and tells nothing of the answer (one
#                       turn). Makes the profile HOSTED_PROFILE and deletes it
#   HOSTED_CHECK=own-profile  instead: makes the profile HOSTED_PROFILE and a harness account of the same name,
#                       for `experience`. With HOSTED_DROP=1 it ends the sessions of that profile, waits until
#                       their machines are destroyed, deletes both and looks that they are gone
#   HOSTED_CHECK=experience  instead: what a person sees, in a real browser: pictures for the model, the effort,
#                       the sidebar, the details and changes of a session, the brand and a budget. Uses a
#                       profile (HOSTED_PROFILE, default `features <provider> <harness>`) and an account
#                       (HOSTED_ACCOUNT, its label) that are there, and passes on no credential but the
#                       password, except to the steps `profile-…`. Needs the image of e2e/gallery. Pictures go to HOSTED_PICTURES
#   HOSTED_STEPS=chat,terminal,activity  with `experience`: other steps instead, in this order, in one
#                       session: `chat` (one turn), `terminal`, `limits`, `activity` (three turns), and without
#                       it `risk` (one turn, a session that lives for a quarter of an hour) and `sign-in`
#                       (Antigravity, as far as Google's address). See e2e/gallery/hosted-work.mjs. `theme`
#                       and `programs` look at the terminal, `lights` at the words of a status (one turn).
#                       `terminal-tabs`, `ports-auto`, `ports-private` and `ssh-endpoint` use the ways to the
#                       machine (one turn to begin with; the last needs port 2222 of the installation).
#                       `desktop-open` opens the desktop of a new session (three turns) and `desktop-cutoff`,
#                       after it in the same session, takes the access away. `desktop-form` lets a
#                       person finish a form that the agent began (two turns), and `desktop-kept`, after it in
#                       the same session, looks for its cookies after a pause. See e2e/gallery/hosted-desktop.mjs.
#                       `skill`, `skill-pause` and `connector` (two turns each, the last with
#                       HOSTED_CONNECTOR_URL) are the same for every harness, each in its own session.
#                       `plugin` (five turns) adds two public plugin repositories and a small one of its
#                       own, uses all their parts in one session, and switches them off. `plugin-remote` (two
#                       turns, with HOSTED_CONNECTOR_URL) has a plugin with that address and adds a connector
#                       for it on the page. See hosted-plugins.mjs
#                       With antigravity: `antigravity-models` (three turns), `-images` (one), `-approval`
#                       (three), `-connector` (one, with HOSTED_CONNECTOR_URL), `-limits`, `-subagent` (one),
#                       `-stop` (three), each with `antigravity` in front, and one turn to begin with
#                       With HOSTED_CONNECTIONS=aws=<name>,vault=<name>,vpn=<name>, connections that the other side
#                       trusts already: `conn-aws-role` (two turns), `conn-vault` (one, and one more with
#                       HOSTED_VAULT_FIELD, a field of what the connection reads), `conn-leak` (one),
#                       `conn-vpn` (four, with HOSTED_VPN_PAGE, an http address that only the network leads
#                       to, and a provider whose machines can join), and one turn to begin with
#                       `files-view` (two turns), `history-view` and `outputs-view` (one between them) look
#                       at two public repositories, in this order: the last one ends the session.
#                       `outputs-asked` (one turn), alone: where the agent saves a file by itself
#                       `previews-view` (one turn), alone: a page, a film, a table and a tree in Files and
#                       in Outputs, also after the end; it ends the session and deletes the outputs
#                       `background` (two turns), alone: a subagent, a long command and a process that is
#                       left behind, in the panel and stopped there. `background-messages` (nine turns),
#                       alone: what a person does beside both of them: messages, “Send now”, Stop, a question
#                       of the agent, bringing one into the conversation and “Stop all”.
#                       `background-stop` (two turns), alone, for Antigravity: writing to the subagent, and Stop
#                       that ends everything
#                       With any harness, each in sessions of its own: `clear` (three turns), `connector-rules`
#                       (seven, with HOSTED_CONNECTOR_URL=https://learn.microsoft.com/api/mcp),
#                       `connection-refused` (two; AWS is shown made-up keys), `repository-settings` (two),
#                       `panel-tour` (one) and `sessions-list` (one). `machine-again`, after another step:
#                       its machine is destroyed, and the page starts a new one. `list-actions` (one turn):
#                       a machine paused, woken and started from all sessions and from the sidebar, and
#                       `wake-race`, after it, opens the terminal and the desktop in the moment of waking.
#                       `time-limit` (one turn), alone: a command in the background when the machine ends
#                       `claude-tools` (one turn), alone: which tools Claude Code offers in a session
#                       With a git account of the person that is connected already: `repo-connect` (no
#                       turn), `repo-cwd` (two turns in a public repository), `repo-multi` (two, in
#                       two public ones), `repo-scope` (one: git may not sign in for a repository that nobody
#                       chose), `repo-picker` (no turn), `repo-add-later` (three: one more is added
#                       and removed on the page). All of them only read at GitHub. HOSTED_REPOSITORY and
#                       HOSTED_SECOND_REPOSITORY name other public ones. `sweep` (one), after `repo-cwd`:
#                       much of the page of a session, once. `gh-read` (two sessions, one turn each): what
#                       `gh` answers to somebody who may only read
#                       `profile-make` makes HOSTED_PROFILE at Daytona on the settings pages, and
#                       `profile-drop` deletes it. `profile-latest` (one turn) has a profile of its own with
#                       the newest harness, and `profile-delete`, after it, tries to delete that and another.
#                       A run has either these steps or others. Only these get DAYTONA_API_KEY and
#                       DAYTONA_REGION of the file
#   HOSTED_MOVE_TO=aws-ec2  with `features`: also moves the session to that provider and back
#   YOKE_IMAGE_TAG      tag of the development image that runs the test, default dev
#
# The person must own the organization, and the installation must allow stored subscriptions. Profiles stay
# behind there with their credentials; disable them, or rotate the keys, when they are not wanted any more.
# Values are passed by name. None is written to a file or shown in a command line.
set -eu
provider=${1:?daytona, aws-ec2 or railway}
harness=${2:-claude-code}
: "${YOKE_HOSTED_URL:?}" "${YOKE_HOSTED_PASSWORD_FILE:?}"
cd "$(dirname "$0")/.."
env_file=${YOKE_LIVE_ENV_FILE:-.env.live}
value() { sed -n "s/^$1=//p" "$env_file"; }
[ -n "$(value YOKE_LIVE_BUDGET_USD)" ] || { echo "refusing to run: no YOKE_LIVE_BUDGET_USD in $env_file" >&2; exit 2; }

if [ "${HOSTED_CHECK:-}" = experience ]; then
  : "${HOSTED_ACCOUNT:?}" "${HOSTED_PICTURES:?}"
  mkdir -p "$HOSTED_PICTURES"
  set --
  case ${HOSTED_STEPS:-} in
    profile-*)
      [ "$provider" = daytona ] || { echo "the steps for profiles are for daytona" >&2; exit 2; }
      for name in DAYTONA_API_KEY DAYTONA_REGION; do
        export "$name=$(value "$name")"
        set -- "$@" -e "$name"
      done
      ;;
  esac
  # Chromium loses its first requests while the network of a new container settles.
  podman run --rm -i --init "$@" -e "WEB_URL=$YOKE_HOSTED_URL" -e "HOSTED_USER=${YOKE_HOSTED_USER:-admin@example.test}" \
    -e "HOSTED_ORG=${YOKE_HOSTED_ORG:-main}" -e "HOSTED_HARNESS=$harness" -e "HOSTED_ACCOUNT=$HOSTED_ACCOUNT" \
    -e "HOSTED_PROFILE=${HOSTED_PROFILE:-features $provider $harness}" \
    -e "HOSTED_CONNECTOR_URL=${HOSTED_CONNECTOR_URL:-}" \
    -e "HOSTED_STEPS=${HOSTED_STEPS:-}" -e "HOSTED_CONNECTIONS=${HOSTED_CONNECTIONS:-}" \
    -e "HOSTED_VAULT_FIELD=${HOSTED_VAULT_FIELD:-}" -e "HOSTED_VPN_PAGE=${HOSTED_VPN_PAGE:-}" \
    -e "HOSTED_REPOSITORY=${HOSTED_REPOSITORY:-}" \
    -e "HOSTED_SECOND_REPOSITORY=${HOSTED_SECOND_REPOSITORY:-}" \
    -v "$PWD/e2e/gallery/hosted-live.mjs:/visual/hosted-live.mjs:ro" \
    -v "$PWD/e2e/gallery/hosted-work.mjs:/visual/hosted-work.mjs:ro" \
    -v "$PWD/e2e/gallery/hosted-remote.mjs:/visual/hosted-remote.mjs:ro" \
    -v "$PWD/e2e/gallery/hosted-antigravity.mjs:/visual/hosted-antigravity.mjs:ro" \
    -v "$PWD/e2e/gallery/hosted-background.mjs:/visual/hosted-background.mjs:ro" \
    -v "$PWD/e2e/gallery/hosted-desktop.mjs:/visual/hosted-desktop.mjs:ro" \
    -v "$PWD/e2e/gallery/hosted-skills.mjs:/visual/hosted-skills.mjs:ro" \
    -v "$PWD/e2e/gallery/hosted-plugins.mjs:/visual/hosted-plugins.mjs:ro" \
    -v "$PWD/e2e/gallery/hosted-repositories.mjs:/visual/hosted-repositories.mjs:ro" \
    -v "$PWD/e2e/gallery/hosted-profiles.mjs:/visual/hosted-profiles.mjs:ro" \
    -v "$PWD/e2e/gallery/hosted-sweep.mjs:/visual/hosted-sweep.mjs:ro" \
    -v "$PWD/e2e/gallery/hosted-connections.mjs:/visual/hosted-connections.mjs:ro" \
    -v "$PWD/e2e/gallery/hosted-workspace.mjs:/visual/hosted-workspace.mjs:ro" \
    -v "$PWD/e2e/gallery/hosted-promises.mjs:/visual/hosted-promises.mjs:ro" \
    -v "$PWD/e2e/gallery/hosted-previews.mjs:/visual/hosted-previews.mjs:ro" \
    -v "$PWD/e2e/gallery/real-browser.mjs:/visual/real-browser.mjs:ro" \
    -v "$PWD/e2e/gallery/session-panel.mjs:/visual/session-panel.mjs:ro" \
    -v "$PWD/e2e/gallery/settled.mjs:/visual/settled.mjs:ro" \
    "localhost/yoke-plane-visual:${YOKE_IMAGE_TAG:-dev}" \
    sh -c 'sleep 10; node hosted-live.mjs; code=$?; tar -cC /tmp/walk-through .; exit $code' \
    <"$YOKE_HOSTED_PASSWORD_FILE" >"$HOSTED_PICTURES/pictures.tar" && code=0 || code=$?
  tar -xf "$HOSTED_PICTURES/pictures.tar" -C "$HOSTED_PICTURES"
  rm "$HOSTED_PICTURES/pictures.tar"
  exit "$code"
fi

case ${HOSTED_CHECK:-cloud} in
  cloud | features | machine-servers | harness-connector | latency | own-profile) github= ;;
  private-repository)
    : "${HOSTED_REPOSITORY:?}" "${HOSTED_REPOSITORY_REF:?}"
    github=GITHUB_ACCESS_TOKEN
    ;;
  *) echo "unknown check: $HOSTED_CHECK" >&2; exit 2 ;;
esac
names=$github
for used in "$provider" ${HOSTED_MOVE_TO:-}; do
  case $used in
    daytona) names="$names DAYTONA_API_KEY DAYTONA_REGION" ;;
    aws-ec2) names="$names AWS_REGION" ;;
    railway) names="$names RAILWAY_TOKEN RAILWAY_PROJECT_ID RAILWAY_ENVIRONMENT" ;;
    *) echo "unknown provider: $used" >&2; exit 2 ;;
  esac
done
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
set --
if [ "$provider" = aws-ec2 ] || [ "${HOSTED_MOVE_TO:-}" = aws-ec2 ]; then
  credentials=$(aws configure export-credentials --profile "$(value AWS_PROFILE)" --format env)
  eval "$credentials"
  unset credentials
  set -- -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_SESSION_TOKEN
fi
if [ "$harness" = codex ]; then
  # Filled with the `harness-login` service of deploy/compose/harness-live.yaml. Never written to here.
  set -- "$@" -v yoke-plane_harness-home:/creds:ro
else
  names="$names CLAUDE_CODE_OAUTH_TOKEN"
fi
if [ -n "${HOSTED_REGIONS+set}" ]; then set -- "$@" -e HOSTED_REGIONS; fi
for name in $names; do
  export "$name=$(value "$name")"
  set -- "$@" -e "$name"
done
HOSTED_PASSWORD=$(cat "$YOKE_HOSTED_PASSWORD_FILE")
export HOSTED_PASSWORD

exec podman run --rm --init "$@" -e HOSTED_PASSWORD \
  -e "HOSTED_USER=${YOKE_HOSTED_USER:-admin@example.test}" -e "E2E_ORGANIZATION=${YOKE_HOSTED_ORG:-main}" \
  -e "E2E_WEB_URL=$YOKE_HOSTED_URL" -e "HOSTED_PROVIDER=$provider" -e "HOSTED_HARNESS=$harness" \
  -e "HOSTED_IDLE=${HOSTED_IDLE:-}" -e "HOSTED_CONNECTOR_URL=${HOSTED_CONNECTOR_URL:-}" \
  -e "HOSTED_PORT=${HOSTED_PORT:-0}" -e "HOSTED_UPGRADE=${HOSTED_UPGRADE:-0}" \
  -e "HOSTED_ACCOUNT=${HOSTED_ACCOUNT:-}" -e "HOSTED_DROP=${HOSTED_DROP:-}" \
  -e "HOSTED_MOVE_TO=${HOSTED_MOVE_TO:-}" -e "HOSTED_PROFILE=${HOSTED_PROFILE:-machine-servers check}" \
  -e "HOSTED_REPOSITORY=${HOSTED_REPOSITORY:-}" -e "HOSTED_REPOSITORY_REF=${HOSTED_REPOSITORY_REF:-}" \
  -e "HOSTED_CONNECTOR=${HOSTED_CONNECTOR:-}" -e "HOSTED_TOOL=${HOSTED_TOOL:-}" \
  -v "$PWD/e2e/src:/workspace/e2e/src:ro" -v "$PWD/e2e/vitest.hosted.config.ts:/workspace/e2e/vitest.hosted.config.ts:ro" \
  -v "$PWD/packages/contracts/src:/workspace/packages/contracts/src:ro" \
  -w /workspace/e2e "localhost/yoke-plane-product:${YOKE_IMAGE_TAG:-dev}" \
  vitest run --config vitest.hosted.config.ts "src/hosted/${HOSTED_CHECK:-cloud}.live.ts"
