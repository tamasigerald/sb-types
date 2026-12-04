# Releasing

Releases are automated with [release-please](https://github.com/googleapis/release-please) and npm trusted publishing.

## How it works

1. Every change reaches `main` through a pull request. PRs are squash-merged, and the PR title becomes the commit, so it must follow [Conventional Commits](https://www.conventionalcommits.org/): `feat: ...`, `fix: ...`, `chore: ...`. The **PR title** check enforces it.
2. On each push to `main`, the **Release** workflow opens or updates a release PR, `chore(main): release X.Y.Z`, with the next version and the changelog. CI runs on it.
3. To release, merge the release PR. The workflow then creates the tag and the GitHub release, and publishes the package to npm with provenance. `prepublishOnly` runs the type check, build and tests first.

A push to `main` that does not merge a release PR never publishes.

## Versions

Before 1.0.0:

| Commit | Next version |
| --- | --- |
| `fix:` | patch, 0.4.0 → 0.4.1 |
| `feat:` | minor, 0.4.0 → 0.5.0 |
| `feat!:` or any `!` (breaking) | minor, 0.4.0 → 0.5.0 |

Other types (`chore`, `docs`, `test`, `ci`, `refactor`) do not start a release on their own.

To force a version, set `release-as` for `.` in `release-please-config.json`, and remove it after that release. A leftover `release-as` makes every later release PR propose the same version again.

## Setup

- **npm:** trusted publisher for `sb-types` on npmjs.com: owner `tamasigerald`, repository `sb-types`, workflow `release-please.yml`, `npm publish` allowed. No npm token is stored in GitHub.
- **GitHub App:** installed on this repo only, with Contents, Issues and Pull requests set to read and write. The workflow reads the variable `RELEASE_APP_CLIENT_ID` and the secret `RELEASE_APP_PRIVATE_KEY`.
- **Repo settings:** squash merge only, with the PR title as the commit title and an empty commit body.

## When something fails

- **The publish job fails:** the tag and GitHub release exist, but npm does not have the version. Fix the cause, then re-run the failed job from the Actions tab.
- **`ENEEDAUTH` or `404` from npm:** the trusted publisher settings on npmjs.com do not match this repo or the workflow file name.
- **The release PR has no CI checks:** the App token is missing or invalid. Check the variable, the secret and the App installation.
