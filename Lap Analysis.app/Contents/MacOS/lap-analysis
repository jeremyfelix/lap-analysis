#!/bin/bash
# Opens the bundled page in its own window. Works with the bash 3.2 that macOS ships.
here=$(cd "$(dirname "$0")" && pwd -P) || exit 1
page="$here/../Resources/lap-analysis.html"
page="$(cd "$(dirname "$page")" && pwd -P)/lap-analysis.html"

# percent-encode a path for a file:// URL, byte by byte
encode() {
  local LC_ALL=C s="$1" out="" c i n
  i=0
  while [ "$i" -lt "${#s}" ]; do
    c=${s:$i:1}
    case "$c" in
      [a-zA-Z0-9._~/-]) out="$out$c" ;;
      *) n=$(printf '%d' "'$c"); out="$out$(printf '%%%02X' "$((n & 255))")" ;;
    esac
    i=$((i + 1))
  done
  printf '%s' "$out"
}
url="file://$(encode "$page")"

# The default profile is named so storage is the same at every launch.
for name in "Google Chrome" "Microsoft Edge" "Brave Browser"; do
  for dir in "${LAP_APPS_DIR:-/Applications}" "$HOME/Applications"; do
    if [ -d "$dir/$name.app" ]; then
      exec open -n -a "$dir/$name.app" --args --profile-directory=Default --app="$url"
    fi
  done
done
exec open "$page"
