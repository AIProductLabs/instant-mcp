#!/usr/bin/env bash
# The terminal session that record.sh records. Each command is printed as if
# typed, then run for real: everything after a prompt is the command's own
# output. Run it through record.sh, which prepares the directory it expects.
set -u

TYPE_DELAY="${TYPE_DELAY:-0.035}"
PAUSE="${PAUSE:-1.6}"

run() {
  local command="$1" i
  printf '\033[1;32m$\033[0m '
  sleep 0.6
  for ((i = 0; i < ${#command}; i++)); do
    printf '%s' "${command:i:1}"
    sleep "$TYPE_DELAY"
  done
  sleep 0.4
  printf '\n'
  eval "$command"
  sleep "$PAUSE"
  printf '\n'
}

run 'curl -sO https://api.weather.gov/openapi.json'
run 'cat instant-mcp.yaml'
run 'npx instant-mcp validate --config instant-mcp.yaml'
run 'npx instant-mcp install claude-code --config instant-mcp.yaml --name weather'
run 'claude -p "What is the forecast for tonight at 39.7456,-97.0892, and are any weather alerts active in Kansas? Answer in a few lines and say which weather tools you used." --allowedTools mcp__weather'
sleep 3
