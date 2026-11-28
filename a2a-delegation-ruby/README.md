# Ruby A2A delegation

A caller agent uses Keycard to exchange a user's token for one scoped to a target agent. The target verifies the delegated token and reports its subject (`sub`), actor (`act`), and audience (`aud`). Neither agent uses a language model.

## Run locally

Use Ruby 3.2 or later, Bundler, Bash, `curl`, and `jq`. Follow [SPEC.md](./SPEC.md) to provision both agents in one Keycard zone. Copy `.env.example` to `.env` and fill in the zone and caller credential.

```sh
bundle install
set -a
source .env
set +a
bundle exec rackup --host 0.0.0.0 --port "${TARGET_PORT:-9101}" target.ru
```

In another terminal in the same directory:

```sh
set -a
source .env
set +a
bundle exec rackup --host 0.0.0.0 --port "${CALLER_PORT:-9100}" caller.ru
```

No `Gemfile.lock` ships with the template, so `bundle install` resolves against your Ruby. Commit the lockfile your project generates.

With a user access token issued by your zone for the caller's Resource, set `USER_ACCESS_TOKEN` in your shell and send an A2A 1.0 message:

```sh
curl -fsS http://localhost:9100/a2a/jsonrpc \
  -H "Authorization: Bearer $USER_ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'A2A-Version: 1.0' \
  -d '{"jsonrpc":"2.0","id":"1","method":"SendMessage","params":{"message":{"messageId":"hello","role":"ROLE_USER","parts":[{"text":"who am I?"}]}}}' |
  jq -r '.result.message.parts[].text'
```

The returned JSON has `sub` equal to the user identifier, `act.sub` equal to the caller's **Application identifier** (not its credential ID), and `aud` containing only `http://localhost:9101`. Sending the original token directly to the target returns HTTP 401. Omit the bearer on either agent and it returns HTTP 401 with a `WWW-Authenticate: Bearer` challenge.

Stop both agents before running `bash scripts/ci-verify.sh`, which starts both and verifies their cards, resource metadata, and unauthenticated requests.

## Configuration

Configuration is read in `caller.ru` and `target.ru` from the process environment and passed to the Keycard gems explicitly. The gems read no environment variables of their own.

| Variable | Required by | Purpose and default |
| --- | --- | --- |
| `KEYCARD_URL` | Both | Zone OAuth issuer URL; no default. |
| `KEYCARD_CLIENT_ID` | Caller | Identifier of its Keycard password credential; no default. |
| `KEYCARD_CLIENT_SECRET` | Caller | Password of that credential; no default. |
| `CALLER_BASE_URL` | Caller | Public caller base URL and registered caller Resource identifier; defaults to `http://localhost:<CALLER_PORT>`. |
| `TARGET_BASE_URL` | Both | Target discovery URL and registered target Resource identifier; defaults to `http://localhost:<TARGET_PORT>`. |
| `CALLER_PORT` | Optional | Caller listen port used for default `CALLER_BASE_URL` and `scripts/ci-verify.sh`; defaults to `9100`. |
| `TARGET_PORT` | Optional | Target listen port used for default `TARGET_BASE_URL` and `scripts/ci-verify.sh`; defaults to `9101`. |

Set the base URLs without trailing slashes and use exactly those identifiers when registering the Resources. Pass the matching `--port` to `rackup` when overriding `CALLER_PORT` or `TARGET_PORT`. The target does not need the caller's credential.
