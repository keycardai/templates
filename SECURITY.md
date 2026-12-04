# Security policy

## Report a vulnerability

Do not open a public issue for a security problem.

Use GitHub private vulnerability reporting. Open the
[new advisory form](https://github.com/keycardai/templates/security/advisories/new),
or open the Security tab of this repository and select "Report a
vulnerability".

Include this information in the report:

- The template directory name.
- The affected file or dependency, with its version.
- The steps that reproduce the problem.

## Scope

This policy covers this repository only:

- Template code, dependency manifests, lockfiles, and Dockerfiles.
- The workflows in `.github` and the eval code in `eval`.

Report a problem in a Keycard SDK in the repository of that SDK.

## Templates are starting code

After you copy a template, the copy is your project. This repository does
not update your copy.

- Run your own dependency and code scanners on the copy.
- Keep the dependencies of the copy up to date.
- The Ruby and Java templates ship no lockfile. Your first install resolves
  the dependency versions. Commit the lockfile that your install creates.

## Checks in this repository

- Socket and CodeQL report on each pull request.
- Dependabot opens pull requests for dependency, GitHub Actions, and Docker
  base image updates.
- The [Security workflow](./.github/workflows/security.yml) scans lockfiles
  with OSV-Scanner and lints the workflows with zizmor.

[CONTRIBUTING.md](./CONTRIBUTING.md#security-checks) describes how these
checks gate a merge.
