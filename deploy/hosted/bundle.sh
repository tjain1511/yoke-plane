#!/bin/sh
# Packs one commit of this repository for deploy/hosted/install.sh. Only committed files are in it.
#
#   deploy/hosted/bundle.sh [<git ref>] [<file>]     default: HEAD, yoke-hosted-<commit>.tar.gz
set -eu
root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
commit=$(git -C "$root" rev-parse --verify --quiet "${1:-HEAD}^{commit}") || {
  echo "bundle.sh: no commit ${1:-HEAD}" >&2
  exit 1
}
short=$(printf '%.12s' "$commit")
file=${2:-yoke-hosted-$short.tar.gz}

# Such files are ignored by git. This is for the day somebody forces one in.
if git -C "$root" ls-tree -r --name-only "$commit" | grep -E '(^|/)\.env' | grep -vE '\.example$' >&2; then
  echo 'bundle.sh: refusing to pack the files above' >&2
  exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git -C "$root" archive --format=tar.gz --prefix=yoke-plane/ --add-virtual-file="yoke-plane/REVISION:$short" \
  -o "$work/bundle" "$commit"
mv "$work/bundle" "$file"
echo "$file"
