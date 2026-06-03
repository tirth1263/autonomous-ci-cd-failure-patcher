# Autonomous CI/CD Failure Patcher

`gh-fix-patcher` is a Firebase-backed dashboard and GitHub Action for self-healing CI/CD workflows. When a production build or test suite fails, the action can download the failed workflow logs, send the logs and affected files to Codex through the OpenAI API, apply the returned patch, verify it in an isolated Firebase emulator run, and open a pull request.

Published app target: Firebase Hosting project `auto-ci-cd-failure-patcher`.

## What Is Included

- Modern React + Firebase dashboard with Google sign-in.
- Firestore collections for repositories, incidents, and patch runs.
- Firebase Storage uploads for failure logs.
- Light, dark, and system-default theme modes.
- GitHub Action metadata at `action.yml`.
- Bundled action source in `action/src`.
- Firebase Hosting, Firestore rules, Storage rules, and emulator config.
- GitHub CI plus an autonomous failure patcher workflow.

## Firebase

The web app uses the Firebase project `auto-ci-cd-failure-patcher`.

```bash
npm install
npm run build
firebase deploy --only hosting,firestore:rules,storage
```

Local Firebase emulator run:

```bash
npm run emulators
```

## GitHub Action Usage

Add this workflow to a repository you want to protect:

```yaml
name: Autonomous Failure Patcher

on:
  workflow_run:
    workflows: ["CI"]
    types: [completed]

permissions:
  actions: read
  contents: write
  pull-requests: write

jobs:
  patch-failure:
    if: ${{ github.event.workflow_run.conclusion == 'failure' }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
        with:
          ref: ${{ github.event.workflow_run.head_sha }}
          fetch-depth: 0
      - uses: actions/setup-node@v5
        with:
          node-version: "24"
          cache: "npm"
      - run: npm ci
      - run: npm install -g firebase-tools
      - uses: tirth1263/autonomous-ci-cd-failure-patcher@main
        with:
          github-token: ${{ secrets.GITHUB_TOKEN }}
          openai-api-key: ${{ secrets.OPENAI_API_KEY }}
          model: gpt-5
          verify-command: npm run build
          firebase-project-id: auto-ci-cd-failure-patcher
          use-firebase-emulators: "true"
```

Required repository secret:

- `OPENAI_API_KEY`

The built-in `GITHUB_TOKEN` needs `actions: read`, `contents: write`, and `pull-requests: write`, which are declared in the workflow permissions block above.

## Action Inputs

| Input | Purpose | Default |
| --- | --- | --- |
| `github-token` | Token used to read logs, push a branch, and open a PR. | `${{ github.token }}` |
| `openai-api-key` | OpenAI API key for Codex patch generation. | required |
| `model` | OpenAI model for patch generation. | `gpt-5` |
| `failure-log-path` | Optional path to a local log file. | workflow logs |
| `affected-paths` | Comma/newline separated files to include. | git diff discovery |
| `verify-command` | Command that must pass before PR creation. | `npm test` |
| `base-branch` | Pull request base branch. | `main` |
| `firebase-project-id` | Firebase project for emulator verification. | empty |
| `use-firebase-emulators` | Wrap verification in `firebase emulators:exec`. | `true` |
| `dry-run` | Apply and verify without opening a PR. | `false` |

## Development

```bash
npm install
npm run dev
npm run lint
npm test
npm run build
```

`npm run build` creates both the Firebase Hosting bundle in `dist` and the GitHub Action bundle in `action/dist/index.js`.

## Data Model

- `users/{uid}` stores the signed-in operator profile.
- `repositories/{id}` stores GitHub repository settings.
- `incidents/{id}` stores failed workflow logs, signals, affected files, and status.
- `patches/{id}` stores autonomous patch runs, verification status, confidence, and PR links.

Firestore and Storage security rules restrict all app data to the authenticated owner.
