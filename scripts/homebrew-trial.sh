#!/usr/bin/env bash
# Rehearse a release on this Mac: install the archive through Homebrew from a
# throwaway local tap, with the formula exactly as the release will render it
# except for its URL.
#
#   - creates the local tap gstangl/nudgetrial and installs without linking, so
#     `groundworks-nudge` on your PATH keeps its current meaning; only for
#     brew test, which insists on it, the command is linked for a moment
#   - runs brew test and brew audit --strict
#   - runs the installed `setup` in a temporary HOME on side port 4826: your
#     bridge, Chrome, Skills and ~/.local/bin are not touched
#   - always removes the test bridge, the package, the tap and the folders
#
# Usage, from the repository root:
#   bash scripts/homebrew-trial.sh <archive printed by package-release.mjs>
set -euo pipefail
export HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_ANALYTICS=1 HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_ENV_HINTS=1

archive="${1:?usage: bash scripts/homebrew-trial.sh <archive>}"
archive="$(cd "$(dirname "$archive")" && pwd -P)/$(basename "$archive")"
version="$(basename "$archive" .tgz)"; version="${version#groundworks-nudge-}"
sha="$(shasum -a 256 "$archive" | cut -d' ' -f1)"
root="$(git rev-parse --show-toplevel)"
tap=gstangl/nudgetrial
port=4826
prefix="$(brew --prefix)"
tapdir="$(brew --repository)/Library/Taps/gstangl/homebrew-nudgetrial"
[ ! -e "$tapdir" ] || { echo "$tap already exists; remove it first" >&2; exit 2; }
[ ! -e "$prefix/Cellar/groundworks-nudge" ] || { echo "groundworks-nudge is installed through Homebrew; the trial would replace it" >&2; exit 2; }
! lsof -nP -iTCP:$port -sTCP:LISTEN >/dev/null || { echo "port $port is in use" >&2; exit 2; }

home="$(cd "$(mktemp -d /tmp/gw-nudge-brew-XXXX)" && pwd -P)"
# brew audit is a developer command: restore the developer-mode setting afterwards.
developer_before="$(brew developer 2>/dev/null | head -1)"
cleanup() {
  for pid in $(lsof -tnP -iTCP:$port -sTCP:LISTEN 2>/dev/null); do
    case "$(ps -p "$pid" -o command=)" in *"$home/"*) kill "$pid";; esac
  done
  case "$developer_before" in *disabled*) brew developer off >/dev/null 2>&1 || true;; esac
  brew uninstall --formula --force "$tap/groundworks-nudge" >/dev/null 2>&1 || true
  rm -rf "$tapdir" "$home"
  echo "cleaned up: tap $([ -e "$tapdir" ] && echo left || echo gone), package $([ -e "$prefix/Cellar/groundworks-nudge" ] && echo left || echo gone)"
}
trap cleanup EXIT

mkdir -p "$tapdir/Formula"
formula="$tapdir/Formula/groundworks-nudge.rb"
groundworks homebrew render --project "$root" --release "$version" --sha256 "$sha" \
  | sed "s#^  url \".*\"#  url \"file://$archive\"#" > "$formula"
cat "$formula"

echo "== brew install"
brew install --formula --skip-link "$tap/groundworks-nudge"
bin="$prefix/opt/groundworks-nudge/bin/groundworks-nudge"
test "$("$bin" --version)" = "$version"

echo "== brew test"
brew link "$tap/groundworks-nudge" >/dev/null
brew test "$tap/groundworks-nudge"
brew unlink "$tap/groundworks-nudge" >/dev/null

echo "== setup in a temporary HOME"
run() { env HOME="$home" NUDGE_PORT=$port NUDGE_NO_RELOAD=1 NUDGE_STORE= "$@"; }
run "$bin" setup
test "$(readlink "$home/.local/bin/groundworks-nudge")" = "$bin"
run "$home/.local/bin/groundworks-nudge" status | grep -q '"app": *"groundworks-nudge"'
ps -p "$(lsof -tnP -iTCP:$port -sTCP:LISTEN)" -o command= | grep -F "$home/.local/share/groundworks-nudge/bridge/bridge.mjs"
cat "$home/.local/share/groundworks-nudge/bridge/native-host-wrapper.sh"

echo "== brew audit"
brew audit --formula --strict "$tap/groundworks-nudge"
echo "HOMEBREW TRIAL PASSED"
