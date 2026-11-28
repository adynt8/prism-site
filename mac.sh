#!/bin/bash
# Pillar for Discord on a Mac.
#
#   curl -fsSL https://getpillar.dev/mac.sh | bash                 install
#   curl -fsSL https://getpillar.dev/mac.sh | bash -s status       what's installed
#   curl -fsSL https://getpillar.dev/mac.sh | bash -s uninstall    remove it
#
# Downloads the desktop loader from one fixed commit of
# github.com/adynt8/prism-loader, checks every file against the fingerprint
# below, and only then runs its install.sh. Made by tools/make-mac-installer.py.
#
# Everything is inside main(), so a download cut off partway runs nothing.
set -euo pipefail

main() {
  local commit="bb9643ce893b7cbc774c4811bd38cdf92d2e478f"
  local base="https://raw.githubusercontent.com/adynt8/prism-loader/$commit"
  local files=(
    "desktop/install.sh f2e26324c3390e701308754a7e41f9c8b997027a0910e9a97eaefde79867ee20"
    "desktop/main.js 6682b5acbec104fbf6ba2ddb8384e995d479d96b70336921f2444c27919e8460"
    "desktop/preload.js d8da54d54410a5ecbb54327dcb050f674d8e9be9e37da183d42e22fec85593db"
    "desktop/verify.js 3ff2642fec749d09715611061db70b9f3600fe606f11b3bba1d07628a9d987d1"
    "signing-keys.txt 0444e5245d56a82d36ac1e08b61d9f798c95930a409d0a379416b677673abab7"
  )
  local action="${1:-install}"
  case "$action" in
    install|uninstall|status) ;;
    *) echo "usage: ... | bash -s [install|uninstall|status]" >&2; exit 2 ;;
  esac

  # Not local: the clean-up runs after main() has returned.
  PILLAR_TMP="$(mktemp -d)"
  trap 'rm -rf "$PILLAR_TMP"' EXIT
  local tmp="$PILLAR_TMP"
  mkdir -p "$tmp/desktop"

  echo "Getting Pillar (loader ${commit:0:7})"
  local entry path want got
  for entry in "${files[@]}"; do
    path="${entry% *}"
    want="${entry##* }"
    curl -fsSL --proto '=https' "$base/$path" -o "$tmp/$path"
    if command -v shasum >/dev/null; then got="$(shasum -a 256 "$tmp/$path" | cut -d' ' -f1)"; else got="$(sha256sum "$tmp/$path" | cut -d' ' -f1)"; fi
    if [ "$got" != "$want" ]; then
      echo "$path didn't match its fingerprint, so nothing was installed." >&2
      exit 1
    fi
  done

  # Discord has to be closed while its loader file changes. Quit it politely,
  # and open it again afterwards.
  local reopen=()
  if [ "$action" != "status" ] && [ "$(uname -s)" = "Darwin" ]; then
    # Checked by process, not by asking macOS about each app by name: asking
    # about one that isn't installed can pop up a "Where is it?" dialog.
    local app
    for app in "Discord" "Discord PTB" "Discord Canary"; do
      if pgrep -xq "$app"; then
        echo "Quitting $app"
        osascript -e "tell application \"$app\" to quit" >/dev/null 2>&1 || true
        reopen+=("$app")
      fi
    done
    if [ ${#reopen[@]} -gt 0 ]; then
      local i
      for i in $(seq 1 30); do
        pgrep -xq "Discord" || pgrep -xq "Discord PTB" || pgrep -xq "Discord Canary" || break
        sleep 0.5
      done
    fi
  fi

  if [ ${#reopen[@]} -gt 0 ]; then
    PILLAR_REOPENS=1 bash "$tmp/desktop/install.sh" "$action"
  else
    bash "$tmp/desktop/install.sh" "$action"
  fi

  for app in ${reopen[@]+"${reopen[@]}"}; do
    echo "Opening $app"
    open -a "$app" || true
  done
}

main "$@"
