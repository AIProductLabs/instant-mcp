#!/usr/bin/env bash
# Records the README's terminal recording of the National Weather Service
# example: docs/demo/nws.cast (the recording), nws.gif (the image the README
# shows) and nws.txt (the same session as text).
#
# It runs the published package (npx instant-mcp@latest), the live NWS API and
# a real Claude Code session, so the output changes with the weather. See
# README.md in this directory for what it needs and what it changes.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# The path is printed in the recording, so it is short and names no person.
DEMO_DIR="${DEMO_DIR:-/tmp/instant-mcp-demo/weather}"
COLS=100
ROWS=34

for tool in node npx curl claude asciinema agg; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "record.sh: \"$tool\" is not on PATH. See docs/demo/README.md." >&2
    exit 1
  fi
done

remove_server() {
  (cd "$DEMO_DIR" && npx instant-mcp uninstall claude-code --name weather) >/dev/null 2>&1 || true
}

rm -rf "$DEMO_DIR"
mkdir -p "$DEMO_DIR"
cd "$DEMO_DIR"

# The configuration from the README's quick start.
cat >instant-mcp.yaml <<'EOF'
version: 1

api:
  openapi: ./openapi.json
  baseUrl: https://api.weather.gov

operations:
  point: # GET /points/{latitude},{longitude}
  gridpoint_forecast: # GET /gridpoints/{wfo}/{x},{y}/forecast
  alerts_active_area: # GET /alerts/active/area/{area}
EOF

# Download the published package before recording, so that npm's "will be
# installed" notice and the download time are not in the recording. The
# session's plain "npx instant-mcp" then runs this version from npm's cache.
VERSION="$(npx -y instant-mcp@latest --version)"
npx -y "instant-mcp@$VERSION" --version >/dev/null
echo "Recording instant-mcp $VERSION in $DEMO_DIR"

remove_server
trap remove_server EXIT

# asciinema 2 and 3 name the size option differently.
if asciinema rec --help 2>&1 | grep -q -- '--window-size'; then
  SIZE=(--window-size "${COLS}x${ROWS}")
else
  SIZE=(--cols "$COLS" --rows "$ROWS")
fi

# npm's progress spinner is off: it would flash for a frame as each npx exits.
env -u NO_COLOR TERM=xterm-256color NPM_CONFIG_PROGRESS=false \
  asciinema rec --overwrite "${SIZE[@]}" --command "bash '$HERE/session.sh'" "$HERE/nws.cast"

# Waiting (for the API, and for the agent to answer) is cut to 2.5 seconds.
agg --idle-time-limit 2.5 --last-frame-duration 6 --font-size 14 --theme asciinema \
  "$HERE/nws.cast" "$HERE/nws.gif"

node "$HERE/transcript.mjs" "$HERE/nws.cast" >"$HERE/nws.txt"

echo "Wrote nws.cast, nws.gif ($(wc -c <"$HERE/nws.gif") bytes) and nws.txt in $HERE"
echo "Copy nws.txt into the README's text version of the recording."
