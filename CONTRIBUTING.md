# Contributing

Each template is a runnable project in its own directory at the repo root.
Before adding one, make sure it meets the
[inclusion criteria](./CATALOG.md#inclusion-criteria) and use the
[template catalog](./CATALOG.md) to pick the closest example for your language
and Keycard flow.

See the [shared SDK test zone guide](./docs/shared-test-zone.md) for manual
testing, local template runs, and CI in another repository.

## Start a template

From the repo root, copy the starter and use your new template's name:

```sh
cp -R _skeleton mcp-server-typescript-example
```

Use `<kind>-<language>-<framework>` where applicable, for example
`mcp-server-typescript-express`. If the framework does not distinguish the
template, use a shorter descriptive name such as `mcp-server-go`. Names
starting with `_` are reserved for non-templates. Replace the starter's
placeholders, add the code and language manifest, and ignore local `.env`
and build artifacts. Add `template.json` and run `node scripts/catalog.mjs`
from the repo root to regenerate the README table and coverage matrix. Add a
[CODEOWNERS](./.github/CODEOWNERS) entry for the directory below the fallback.
Use `@keycardai/engineering` until the actual owner is known.

## Required files

- **`README.md`**: Give a one-line description, prerequisites, exact native
  install, build, and run commands, and an example request or tool call.
  Document every environment variable the code reads, including its purpose,
  whether it is required, and its default. Link to `SPEC.md` for provisioning.
- **`SPEC.md`**: This is the provisioning and verification contract. The eval
  build agent follows it literally when checking config and building the
  project, so keep paths, commands, environment variables, and expected
  results in sync with the code. Specify the Application, credential provider,
  and each required Resource (identifier or how to derive it, kind, transport,
  endpoint, and dependencies as applicable). Include the minimum Cedar policy
  as code if one is required, or say no custom policy is needed. Give the exact
  `.env` and `keycard.toml` values or their sources, a runnable smoke test
  with expected results, and explicit actions the agent must not take, such
  as inventing resource IDs or committing secrets.
- **`template.json`**: Set `name` to the directory name, `language` to the
  manifest's language, and `flows` to the flow IDs this template demonstrates,
  primary flow first. Use a neighboring template's metadata as a model. Include
  `framework`, the direct Keycard dependencies from the manifest in
  `sdk_packages` (without versions), and a one-line `description`.
- **`.env.example`**: Include the variables users need to configure with
  safe examples or empty secret values. Prefer working defaults for values
  like the port and document how to override them. Use placeholders only for
  values that depend on real provisioning or user credentials. Never commit a
  populated `.env`.
- **`keycard.toml`**: Use the strict Keycard CLI format shown below. Keep real
  credentials out of the file; `[credentials]` is for mappings only and may
  be empty. Put runtime config such as `KEYCARD_URL` and `PORT` in the
  environment, not TOML. Do not add `schema_version`, `[project]`, `[server]`,
  a URL under `[zone]`, or harness metadata. TOML does not expand environment
  variables.
- **`scripts/ci-verify.sh`**: Replace the failing starter stub with the
  live checks described below.
- **Language manifest and dependency files**: Add the manifest shown below.
  Commit the standard lockfile or dependency checksum file where the toolchain
  uses one, so someone copying the template gets the tested dependencies.
  Follow the repo's language conventions: the Ruby CI setup resolves gems
  without a committed `Gemfile.lock`, and Java ships the Gradle wrapper.
- **Eval hints, only where needed**: Keep exceptions in the [eval harness](#eval-hints),
  keyed by directory name, rather than putting them in template configuration.

```toml
[org]
id = "<org-id>"

[zone]
id = "<zone-id>"

[credentials]
```

## Template CI

The `discover` job in [Template CI](./.github/workflows/ci.yml) scans root
directories for manifests and builds the matrix for each `verify-<language>`
job. Automatic discovery ignores hidden directories, names starting with
`_`, `scripts`, and `eval`. It excludes directories with `package.json`
from the Python matrix. Use one language manifest per template so automatic
discovery and named dispatch agree.

| Job | Manifest | Install or build step | Verification entry point |
|---|---|---|---|
| `verify-typescript` | `package.json` | Node 20: `npm install`, `npm run build` | `npm run ci:verify`, wired to `scripts/ci-verify.sh` in `package.json` |
| `verify-python` | `pyproject.toml` | Python 3.12: `uv sync` | `bash scripts/ci-verify.sh` |
| `verify-go` | `go.mod` | Go 1.25: `go build ./...` | `bash scripts/ci-verify.sh` |
| `verify-ruby` | `Gemfile` | Ruby 3.4: Bundler via `ruby/setup-ruby` | `bash scripts/ci-verify.sh` |
| `verify-java` | `build.gradle.kts` | Temurin 21: `./gradlew build installDist` | `bash scripts/ci-verify.sh` |

For a normal PR, the job creates an ephemeral Keycard zone, passes
`KEYCARD_URL`, `KEYCARD_CLIENT_ID`, `KEYCARD_CLIENT_SECRET`, and `PORT`
to the script in the template directory, then deletes the zone. CI owns
the zone and its configuration. The script should:

1. Start the app using the CI-provided environment. Trap exit to stop any
   processes it starts and bound the wait for readiness.
2. Verify the Keycard behavior the template demonstrates. For an inbound MCP
   server, check health, the expected OAuth protected-resource and
   authorization-server metadata, and that a request with no token returns
   `401` with the expected `WWW-Authenticate` challenge. Use
   [Java's script](./mcp-server-java/scripts/ci-verify.sh) as an example.
   For another kind of template, check its own behavior, such as graph
   registration for a LangGraph agent or agent cards and auth for A2A.
3. Exit nonzero on any failed assertion and do not print credentials.
   The full authenticated user flow is also checked by eval where applicable.

Confirm the PR's discover job picked up the template and the corresponding
verify job is green. To run just that template on a pushed branch:

```sh
gh workflow run "Template CI" --ref <branch> -f template=<name>
```

## Template Eval

Eval coverage is required before merge. Check that no Template Eval run is
queued or in progress, then dispatch a named run on the PR branch:

```sh
gh run list --workflow "Template Eval" --limit 10
gh workflow run "Template Eval" --ref <branch> -f template=<name>
```

Never run two evals against the shared eval zone at once, including scheduled
runs and anyone running locally against that zone. Each matrix job now uses
its own resource identifiers and cleans up only what it created, but the
shared-zone eval coverage rule still applies across workflow runs.

Open the named template's **Run eval** step. A passing run shows
`=== Results ===` with every check marked `✓`, ends with `✓ PASS`,
and exits successfully. For MCP servers this means the harness provisioned
Keycard, the agent built the template from its SPEC and provisioned config,
browser OAuth completed, and the server passed its health, metadata, and
authenticated and unauthenticated request checks. Agent and A2A templates
run their own flow-specific checks. A successful build, a skipped job, or
CI alone is not a passing eval. Link the passing run in the PR.

### Eval hints

The harness routes by template shape: `langgraph.json` selects the
outbound LangGraph agent flow; an A2A SDK dependency in the manifest
selects the A2A flow; otherwise it uses the inbound MCP server flow.
Start with an existing flow and use the narrowest hint if needed:

| Hint | When to use it |
|---|---|
| `AGENT_NOTES` in [`eval/index.ts`](./eval/index.ts) | Tell the MCP build agent about deliberate differences between harness provisioning and the real setup in `SPEC.md`. These notes override the SPEC where they conflict. For example, a provisioned credential may only be injected at server startup, so the build agent should build but skip that smoke test. Do not use notes to mask a stale or incorrect SPEC. |
| `SERVER_OVERRIDES` in [`eval/index.ts`](./eval/index.ts) | Set just the MCP startup `command` (executable and argument list), `port`, or `healthPath` if the language default, port `8000`, or `/healthz` does not fit. The harness uses the selected port and path for readiness, and the port for the registered resource URL. The final MCP verification still checks `/healthz`. |
| [`eval/eval-skip.txt`](./eval/eval-skip.txt) | Omit a template from the automatic matrix only if the harness has no compatible flow yet. Add one directory name per line and a `#` comment explaining why. A named dispatch bypasses this list. A skip is not coverage: get a compatible eval flow and a passing run before merging a new template. |

See the [eval README](./eval/README.md) for local setup and runtime details.

## Dependency bumps

[`.github/dependabot.yml`](./.github/dependabot.yml) checks each configured
template for version updates at 06:00 UTC on weekdays. Dependabot schedules
version updates per entry, so the `keycard` and `third-party` groups share
that schedule. Each language has one entry that lists its templates under
`directories`, so a group spans templates and one Keycard SDK release opens
one PR per language. Two templates have their own entry:
`delegated-access-typescript-cloudflare`, so its eval failures do not hold
the other TypeScript templates, and `agent-python-langchain`, described below.
A PR that touches a template listed in `eval/eval-skip.txt` never auto-merges,
and a grouped PR touches every template in its entry. Before you list a
template there, move it to an entry of its own so its language's other
templates keep auto-merging.

The `keycard` group has no cooldown. The `third-party` group bundles minor and
patch updates, with major updates opening individually. Third-party major,
minor, and patch version updates have 30-, 7-, and 3-day cooldowns
respectively. The `security` group runs independently of the version update
schedule and cooldowns. Ruby templates (`a2a-delegation-ruby`, `mcp-server-ruby`)
use a `bundler` entry with `versioning-strategy: increase` and ship no
`Gemfile.lock`.

A requirement-floor update in a manifest with no lockfile carries no semver
update type, so the `third-party` group's minor-and-patch filter never matches
it and it opens as its own PR. `agent-python-langchain` commits no `uv.lock`,
so its `third-party` group has no update-type filter and bundles every
third-party floor update. The trust gate grades that group from the
`pyproject.toml` diff, and a major in it holds the whole PR for review. The
gate counts a minor rise below 1.0 (such as 0.4 to 0.5) as major, while
Dependabot's cooldown counts it as minor, so dependencies still below 1.0 sit
in a separate `third-party-pre-1` group. Their rises then hold only that
group. Update that group's patterns when a dependency reaches 1.0 or a new
one below 1.0 is added.

Three more entries run weekly and are outside the auto-merge path:
`github-actions` for the workflows, `npm` for `eval`, and `docker` for the
template Dockerfiles. The trust gate holds these PRs for human review. They
get the `needs-review` label and a person reviews and merges them. For an `eval` update, run a named Template Eval dispatch on the
PR branch before you merge.

Because Dependabot `pull_request` runs receive no Actions secrets,
[Template CI](./.github/workflows/ci.yml) builds only the touched template(s)
and skips live-zone checks on those PRs. When Template CI finishes,
[Dependency Bump](./.github/workflows/dependency-bump.yml) runs via
`workflow_run` (or manual `workflow_dispatch` with a `pr` number for retries).

> **Auto-merge is paused.** It is out of compliance with current review policy,
> so the Result step gets `automerge` `false` for every PR: verify and eval
> still run, but every PR gets the `needs-review` label and waits for a person.
> The steps below describe the workflow as it runs when auto-merge is on.


1. **Trust gate** ([`.github/scripts/bump-gate.sh`](./.github/scripts/bump-gate.sh)):
   requires an open PR targeting `main` from this repository, authored by
   `dependabot[bot]` with every commit verified and authored by
   `dependabot[bot]`, matching the CI run head SHA, changing only allowed
   dependency manifests or lockfiles under existing template directories (never
   `.github`, `eval`, `_skeleton`, or `scripts`), not listed in
   `eval/eval-skip.txt`, and with a green Template CI run. It also downloads
   and validates the `dependabot-metadata` artifact from `Template CI` (falling
   back to the verified Dependabot head commit's YAML metadata block if the
   artifact is missing) to set `automerge`: Keycard SDK bumps (verified against
   the ecosystem's Keycard patterns), security group bumps, and third-party
   semver-patch/minor bumps auto-merge when green. For a Python or Ruby
   requirement-floor update with no reported type, the gate compares the lower
   bounds of every listed dependency in the PR's single manifest diff and
   takes the highest rise. Every changed line must be a floor change for a
   listed dependency. It reads the PR diff or, if that patch is unavailable and the PR has one
   commit, the verified Dependabot commit's manifest diff. A rise in the first
   component (or in the second for versions starting at zero) counts as major.
   Third-party semver-major bumps and PRs whose update type cannot be determined
   still run verify and eval but never auto-merge.
2. **Verify and eval**: calls `Template CI` and then `Template Eval` for the
   touched template(s) at the PR head SHA with secrets.
3. **Result** ([`.github/scripts/bump-result.sh`](./.github/scripts/bump-result.sh)):
   sets the `dependency-bump/verify-eval` commit status. When both pass, the PR
   head SHA is unchanged, and `automerge` is `true`, it reads the check runs
   on the head SHA. The `Socket Security: Pull Request Alerts` check must
   conclude `success`, the `CodeQL` check must conclude `success` or
   `neutral`, and the `Dependency scan (PR) / osv-scan` check must conclude
   `success`. If so, it squash-merges the PR and dispatches `Template CI` on
   `main`. If a scanner check failed, is still running, or did not report, it
   adds the `needs-review` label and leaves the PR open. When verify and eval pass with
   `automerge` `false` (third-party major or missing/unknown metadata), it sets
   a green status, adds the `needs-review` label, leaves the PR open, and posts
   a marker comment for human review. If `verify` or `eval` is cancelled while
   queued (nothing failed), it requeues `Dependency Bump` via
   `workflow_dispatch` with an incremented `attempt` input (up to 3 attempts)
   and sets a `pending` status; after 3 cancelled attempts it leaves a neutral
   comment requesting a manual rerun. When the gate holds a PR for human
   review (a Dockerfile, a file under `eval` or `.github`, or a Gradle wrapper
   file), verify and eval do not run. The step sets a green status, adds the
   `needs-review` label, and posts the marker comment. On failure, it leaves the PR open, adds
   `needs-review` when `automerge` is `false`, and creates or updates a single
   PR comment naming the failed stage and linking the run.

Bump evals share the `template-eval-zone` concurrency group in
[`eval.yml`](./.github/workflows/eval.yml) (`cancel-in-progress: false`,
`queue: max`), so bump, nightly, and manual eval runs are serialized one at a
time against the eval zone without cancelling queued runs.

## Security checks

Socket and CodeQL report on each PR. The
[Security workflow](./.github/workflows/security.yml) adds two checks:

- `Dependency scan` runs OSV-Scanner on every lockfile. On a PR it fails
  only for a vulnerability that the PR adds. On `main` and on the weekly
  schedule it reports all results to the Security tab.
- `Workflow lint` runs zizmor on `.github/workflows`. On a PR the results
  are advisory annotations.

OSV-Scanner reads lockfiles. It does not see the transitive dependencies of
the Ruby and Java templates or of `agent-python-langchain`, because those
templates commit no lockfile.

In a workflow, pin each action to a full commit SHA with the version in a
comment. Put a secret on the step that uses it, not on the job. Install
with `npm ci`, not `npm install`.

[SECURITY.md](./SECURITY.md) tells reporters how to send a vulnerability
report.

## Add a language: Java as the example

1. In [`ci.yml`](./.github/workflows/ci.yml), extend `discover` to expose
   the new language's output and emit the correct JSON for both the full
   matrix and named dispatch. Add `verify-<language>` to install its
   toolchain, build, run its verification script with the usual ephemeral
   zone environment, and clean up. Java uses `build.gradle.kts`,
   `verify-java`, Temurin 21, and `./gradlew build installDist`.
2. In [`eval.yml`](./.github/workflows/eval.yml), include the same manifest
   in automatic discovery and install the toolchain for its eval jobs.
   Java gates Temurin 21 and Gradle setup on `build.gradle.kts` and warms
   the wrapper and runtime dependencies before the build agent, whose shell
   calls time out after 60 seconds.
3. In [`eval/index.ts`](./eval/index.ts), detect the manifest and add a
   `SERVER_DEFAULTS` entry. Update the corresponding language and build
   instructions in [`eval/agent.ts`](./eval/agent.ts). Java builds with
   `./gradlew -q installDist` and starts
   `./build/install/<template>/bin/<template>`, where the Gradle project
   name matches the directory name. The harness passes `PORT` and Keycard
   config in the process environment. Verify the first template in both
   workflows.
4. In [`scripts/catalog.mjs`](./scripts/catalog.mjs), add the language to
   `languages` and map it to its manifest in `manifests`. The order of
   `languages` sets the row order of the coverage matrix. Run
   `node scripts/catalog.mjs` to regenerate the catalog.

## Review and merge

Open a PR ready for review. Describe what the template demonstrates and
include the CI and eval evidence. Address every finding from Claude Code
Review, Devin Review, and Socket. Get approval from the owner listed in
[CODEOWNERS](./.github/CODEOWNERS), then squash merge once checks and review
are complete. Keep review feedback focused on correctness, scope, and
maintainability. A new template should demonstrate something the existing
catalog does not.

Use no em dashes or en dashes in code, comments, commit messages, docs, or
PR text.
