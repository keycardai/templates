#!/usr/bin/env bash
set -euo pipefail

bundle exec ruby scripts/verify-task-owners.rb

export CALLER_PORT="${CALLER_PORT:-9100}"
export TARGET_PORT="${TARGET_PORT:-9101}"
export CALLER_BASE_URL="${CALLER_BASE_URL:-http://localhost:$CALLER_PORT}"
export TARGET_BASE_URL="${TARGET_BASE_URL:-http://localhost:$TARGET_PORT}"

pids=()
cleanup() {
  for pid in "${pids[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
  for pid in "${pids[@]}"; do
    wait "$pid" 2>/dev/null || true
  done
}
trap cleanup EXIT

bundle exec rackup --host 0.0.0.0 --port "$TARGET_PORT" target.ru &
pids+=("$!")
bundle exec rackup --host 0.0.0.0 --port "$CALLER_PORT" caller.ru &
pids+=("$!")

verify_agent() {
  local port="$1" resource="${2%/}" role="$3" pid="$4"
  local url="http://localhost:$port" headers

  for ((attempt = 1; attempt <= 20; attempt++)); do
    if curl -fsS --max-time 2 "$url/healthz" >/dev/null 2>&1; then break; fi
    kill -0 "$pid" 2>/dev/null || { echo "$role exited before becoming ready" >&2; exit 1; }
    sleep 1
  done

  curl -fsS --max-time 5 "$url/healthz" |
    jq -e --arg role "$role" '.status == "ok" and .role == $role' >/dev/null
  curl -fsS --max-time 5 "$url/.well-known/agent-card.json" |
    jq -e --arg endpoint "$resource/a2a/jsonrpc" '
      (.name | length > 0)
      and any(.supportedInterfaces[];
        .protocolBinding == "JSONRPC" and .protocolVersion == "1.0" and .url == $endpoint)
      and .securitySchemes.keycard.httpAuthSecurityScheme.scheme == "bearer"
      and any(.securityRequirements[].schemes; has("keycard"))
    ' >/dev/null
  curl -fsS --max-time 5 "$url/.well-known/oauth-protected-resource" |
    jq -e --arg resource "$resource" '.resource == $resource' >/dev/null
  curl -fsS --max-time 15 "$url/.well-known/oauth-authorization-server" |
    jq -e '.issuer | strings | length > 0' >/dev/null

  headers=$(curl -sS --max-time 5 -o /dev/null -D - -X POST "$url/a2a/jsonrpc" \
    -H 'Content-Type: application/json' -H 'A2A-Version: 1.0' \
    -d '{"jsonrpc":"2.0","id":"1","method":"SendMessage","params":{"message":{"messageId":"1","role":"ROLE_USER","parts":[{"text":"hello"}]}}}')
  [[ "$headers" == HTTP/*' 401 '* ]]
  printf '%s\n' "$headers" | grep -qi '^www-authenticate: bearer'
  echo "$role: health, A2A 1.0 card, resource metadata and bearer challenge passed"
}

verify_agent "$TARGET_PORT" "$TARGET_BASE_URL" target "${pids[0]}"
verify_agent "$CALLER_PORT" "$CALLER_BASE_URL" caller "${pids[1]}"
