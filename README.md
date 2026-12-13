# Salesforce Apex & Flow Mutation Testing & Local Unit Test Git Hooks Suite

[![Node.js Test Suite](https://img.shields.io/badge/tests-43%20passed-brightgreen.svg)](specs/SPEC.md)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0%20(Node.js%20stdlib)-blue.svg)](specs/SPEC.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Git automation suite for Salesforce DX projects. It enforces high code quality, test reliability, and code coverage during Git commit (`pre-commit`) and push (`pre-push`) events for both **Apex classes** and **Record-Triggered Flows** by pairing local AER simulation (`aer server` / `aer test` / `sf aer apex run test`) with diff-focused mutation testing (`sf apex mutation test run` & `sf apex mutation flow run`), plus standard Salesforce CLI fallbacks when `useAer: false`.

---

## Key Features

- 🧪 **Fast Pre-Commit Unit & Flow Tests:** Runs Apex unit tests (with code coverage threshold) and Record-Triggered Flow Tests locally via `aer` (`useAer: true`) or against a Salesforce org via SF CLI (`useAer: false`).
- 🎯 **Diff-Focused Apex & Flow Mutation Execution:** Mutates only lines modified in the commit or branch (`-l` flags extracted from `git diff --unified=0`) for both `.cls` and Record-Triggered `.flow-meta.xml` files.
- 🤖 **Automated Test Discovery:** Matches Apex test classes via **Jaccard Similarity** and Flow Tests via `<flowApiName>` inside `.flowtest-meta.xml`.
- ⚡ **Local AER Server Simulator (`v1.7.15+`):** Automatically starts (`--sandbox --seed-session-token`), authenticates, and shares one `aer server` instance per package across Apex and Flow mutations.
- 🛡️ **Eligibility, Zero-Match & Bulk Safety Checks:** Skips unsupported Flows (Screen, Autolaunched without trigger, Delete, Schedule, Waits) and targets with zero matching tests; applies combined `maxClassesToRunWithoutAer` limit when `useAer: false`.
- 📦 **100% Repository-Agnostic:** Drop-in solution for mono-repos and multi-package Salesforce DX architectures (`classes/`, `flows/`, `flowtests/`).
- 🚀 **Zero External NPM Dependencies:** Built entirely with Node.js standard library (`child_process`, `fs`, `path`, `fetch`).

---

## Required Tool & Plugin Versions

Ensure the following tools and plugins are installed before enabling the Git hooks:

| Tool / Plugin | Minimum Version       | Installation Command                                                                |
| :--- |:----------------------|:------------------------------------------------------------------------------------|
| **Salesforce CLI (`sf`)** | `v2.0.0+`             | `npm install -g @salesforce/cli`                                                    |
| **`apex-mutation-testing`** | `v2.1.2+`             | `sf plugins install apex-mutation-testing@^2.1.2`                                   |
| **`@octoberswimmer/aer-sf-plugin`** | `v0.0.8+`             | `sf plugins install @octoberswimmer/aer-sf-plugin@^0.0.8`                           |
| **`aer` Binary** | `v1.7.15+`            | Download from [octoberswimmer.com/tools/aer](https://octoberswimmer.com/tools/aer/) |
| **Node.js** | `v18.0.0+` (LTS)      | [nodejs.org](https://nodejs.org/)                                                   |
| **Git** | `v2.30.0+`            | [git-scm.com](https://git-scm.com/)                                                 |
| **Husky** | `v8.0.0+` / `v9.0.0+` | `npm install husky --save-dev`                                                      |

---

## Repository Structure

```
├── .husky/
│   ├── pre-commit                              # Git pre-commit hook (runs local unit tests & coverage)
│   ├── pre-push                                # Git pre-push hook (runs diff-based mutation testing)
│   ├── configs/
│   │   ├── mutation.config.json               # Shared repository mutation & aer settings
│   │   └── mutation.local.json                # Local developer overrides (.gitignore recommended)
│   └── scripts/
│       ├── local-unit-tests/
│       │   ├── run-aer-tests.js               # Pre-commit unit test runner & code coverage checker
│       │   └── test/
│       │       └── precommit-runner.spec.js   # Unit test runner test suite (node:test)
│       ├── mutation/
│       │   ├── run-mutation-tests.js          # Mutation test runner & AER lifecycle manager
│       │   └── test/
│       │       └── mutation-runner.spec.js    # Mutation runner test suite (node:test)
│       └── utils/
│           ├── colorPrint.js                  # Shared ANSI color output utility
│           └── find-matching-tests.js         # Jaccard similarity test class discovery engine
├── specs/
│   └── SPEC.md                                # Architectural specification & ADRs
└── README.md
```

---

## Quick Start & Installation

### 1. Copy Files to Your SFDX Repository
Copy the `.husky/` and `specs/` directories into the root of your Salesforce DX repository.

### 2. Enable Husky Git Hooks
Initialize Husky hooks in your repository:
```bash
npx husky install
# or for Husky v9+:
npx husky
```

---

## Configuration Reference

Settings are stored in `.husky/configs/mutation.config.json`. Private developer overrides can be placed in `mutation.local.json`.

```json
{
  "useAer": true,
  "maxClassesToRunWithoutAer": 10,
  "testClassNameSimilarity": 0.35,
  "ignoreClassContaining": [
    "Handler",
    "Helper",
    "Constants",
    "Utils"
  ],
  "aer": {
    "testClassNameSimilarity": 0.65,
    "codeCoverageThreshold": 60,
    "alias": "aer-githook",
    "targetPath": "",
    "assignPerms": ["*"],
    "assignPsg": ["*"],
    "features": [],
    "defaultNamespace": "",
    "enforceGovernorLimits": false,
    "allExceptions": false,
    "skipErrors": true,
    "watch": false,
    "wiremock": [],
    "wiremockDir": [],
    "addr": "",
    "db": "",
    "aerOtherFlags": ""
  },
  "sfMutation": {
    "threshold": 30,
    "targetOrg": "",
    "apiVersion": "",
    "configFile": null,
    "skipPatterns": [
      "System\\.debug",
      "Test\\.startTest",
      "Test\\.stopTest"
    ],
    "includeApexMutators": [],
    "excludeApexMutators": [],
    "includeFlowMutators": [],
    "excludeFlowMutators": [],
    "includeTestMethods": [],
    "excludeTestMethods": [],
    "mutationGrouping": true,
    "dryRun": false,
    "testSuites": [],
    "reportDir": ""
  }
}
```

### Configuration Options:

| Setting | Type | Default | Description                                                                                                                                                                              |
| :--- | :--- | :--- |:-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `useAer` | `boolean` | `true` | When `true`, uses local `aer` / `aer server`. When `false`, runs against standard SF DX org (`sf apex run test`, `sf flow run test`, `sf apex mutation ...`).                            |
| `maxClassesToRunWithoutAer` | `number` | `10` | Safety threshold: skips mutation testing when `useAer: false` and combined modified Apex + Flow count exceeds this limit.                                                                |
| `testClassNameSimilarity` | `number` | `0.35` | Minimum Jaccard similarity score required to associate a test class with a modified Apex class.                                                                                          |
| `ignoreClassContaining` | `string[]` | `[...]` | Substring patterns in Apex class names to exclude from testing (does not filter Flows).                                                                                                  |
| `aer.codeCoverageThreshold` | `number` | `60` | Minimum Apex code coverage percentage required during pre-commit unit testing (not applied to Flows).                                                                                    |
| `aer.alias` | `string` | `"aer-githook"` | Salesforce CLI alias registered via `--seed-session-token` login with `aer server`.                                                                                                      |
| `aer.assignPerms` | `string[]` | `["*"]` | Permission set names passed to `--assign-perms` (fallback when `.aerrc` is absent; `.aerrc` takes priority if present). Use `["*"]` to auto-discover all permission sets in the package. |
| `aer.assignPsg` | `string[]` | `["*"]` | Permission set group names passed to `--assign-psg` (fallback when `.aerrc` is absent; `.aerrc` takes priority if present). Use `["*"]` to auto-discover all permission set groups.      |
| `aer.skipErrors` | `boolean` | `true` | Passes `--skip-errors` to `aer test` and `sf aer apex run test` (not passed to `aer server`).                                                                                            |
| `sfMutation.threshold` | `number` | `30` | Required minimum mutation score percentage (`0-100%`) for Apex and Flow. Scores below this value block the push.                                                                         |
| `sfMutation.includeApexMutators` / `excludeApexMutators` | `string[]` | `[]` | Mutator allow/deny list passed to Apex tests with `sf apex mutation test run`.                                                                                                           |
| `sfMutation.includeFlowMutators` / `excludeFlowMutators` | `string[]` | `[]` | Mutator allow/deny list passed to Flow tests with `sf apex mutation flow run`.                                                                                                           |
| `sfMutation.skipPatterns` | `string[]` | `[...]` | Regex patterns excluded from Apex mutation (ignored for Flows).                                                                                                                          |
| `sfMutation.mutationGrouping`| `boolean` | `true` | Enables grouping of Apex mutations (ignored for Flows).                                                                                                                                  |

---

## How It Works

### Pre-Commit Flow (`git commit`)
1. **Detect Changes:** Inspects staged files via `git diff --cached --name-only`.
2. **Collect Tests:** Aggregates directly staged test classes and dynamically discovers matching tests for modified production classes using Jaccard Similarity.
3. **Execute Unit Tests Locally:** Runs `aer test` (with `--assign-perms`, `--assign-psg`, `--coverage`, `--skip-errors`) when `useAer: true`, or `sf apex run test` / `sf flow run test` when `useAer: false`.
4. **Enforce Coverage:** Parses coverage results and validates that all modified classes meet `aer.codeCoverageThreshold`. Fails commit if tests or coverage fail.

### Pre-Push Flow (`git push`)
1. **Detect Branch Changes:** Compares pushed commit range via `git diff @{u}..HEAD` (or fallback to merge-base / repository root).
2. **Upfront Test Resolution:** Resolves matching test classes for all changed classes.
3. **AER Server Lifecycle:** Automatically starts and authenticates `aer server` for the target package directory.
4. **Diff-Based Mutation:** Executes `sf apex mutation test run` targeting only modified line ranges (`-l`).
5. **Enforce Mutation Threshold:** If mutation score is below `sfMutation.threshold` (e.g. `< 30%`), the push is blocked.
6. **Cleanup:** Terminates only the runner-spawned `aer server` process.

---

## Manual Execution & Debugging

```bash
# Run pre-commit unit tests & coverage check:
node .husky/scripts/local-unit-tests/run-aer-tests.js

# Run pre-push mutation tests:
node .husky/scripts/mutation/run-mutation-tests.js pre-push

# Search matching test classes for a specific Apex class:
node .husky/scripts/utils/find-matching-tests.js AccountService

# Run all automated tests:
node --test .husky/scripts/mutation/test/mutation-runner.spec.js .husky/scripts/local-unit-tests/test/precommit-runner.spec.js
```

## Manual run with `aer` & Salesforce CLI

### Flow Tests
```powershell
# Local AER
aer test force-app/main -f 'FlowTesting.*'

# Standard Salesforce CLI
sf flow run test --synchronous
```

### Flow Mutations with `aer server` (`v1.7.15+`)
```powershell
$flowToMutate = "Property_Before_Save"
$p = Start-Process aer -ArgumentList "server","force-app/main","--assign-perms","dreamhouse","--seed-session-token","00D000000000000!aer","--sandbox" -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 3
$env:SF_ACCESS_TOKEN = "00D000000000000!aer"
sf org login access-token --instance-url http://127.0.0.1:8080 --alias aer-local --no-prompt
$path = "mutations/flow-$(Get-Date -Format 'yyyyMMddHHmmss')"
New-Item -ItemType Directory -Path $path -Force | Out-Null
$t = Measure-Command { sf apex mutation flow run -f $flowToMutate -o aer-local -r $path | Out-Default }
Write-Host "Mutation testing ended in $([math]::Round($t.TotalSeconds, 2))s -> $path" -ForegroundColor DarkGreen
Stop-Process $p -Force
```

### Apex Mutations with `aer server` (`v1.7.15+`)
```powershell
$apexToMutate = "PersonDataService"
$apexTest = "PersonDataServiceTest"
$p = Start-Process aer -ArgumentList "server","force-app/main","--assign-perms","dreamhouse","--seed-session-token","00D000000000000!aer","--sandbox" -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 3
$env:SF_ACCESS_TOKEN = "00D000000000000!aer"
sf org login access-token --instance-url http://127.0.0.1:8080 --alias aer-local --no-prompt
$path = "mutations/apex-$(Get-Date -Format 'yyyyMMddHHmmss')"
New-Item -ItemType Directory -Path $path -Force | Out-Null
$t = Measure-Command { sf apex mutation test run -c $apexToMutate -t $apexTest -o aer-local -r $path | Out-Default }
Write-Host "Mutation testing ended in $([math]::Round($t.TotalSeconds, 2))s -> $path" -ForegroundColor DarkGreen
Stop-Process $p -Force
```

Please note the following unlicensed `aer` limitations:
- when your repo exceeds 100 unit tests, `aer test` can execute **only one** Unit Test per run
- `aer server` has a 5-minute runtime limit per server start.

---

## License

MIT License. See [LICENSE](LICENSE) for details.
