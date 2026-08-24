# Salesforce Apex Mutation Testing & Local Unit Test Git Hooks Suite

[![Node.js Test Suite](https://img.shields.io/badge/tests-33%20passed-brightgreen.svg)](specs/SPEC.md)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0%20(Node.js%20stdlib)-blue.svg)](specs/SPEC.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Git automation suite for Salesforce DX projects. It enforces high code quality, test reliability, and code coverage during Git commit (`pre-commit`) and push (`pre-push`) events by pairing local Apex Execution Environment simulation (`aer server` / `sf aer apex run test`) with diff-focused mutation testing (`sf apex mutation test run`).

---

## Key Features

- 🧪 **Fast Pre-Commit Unit Tests & Coverage Check:** Runs Apex unit tests locally in milliseconds via `aer` and validates code coverage against configured thresholds.
- 🎯 **Diff-Focused Mutation Execution:** Only mutates lines modified in the commit or branch (`-l` line flags extracted from `git diff --unified=0`).
- 🤖 **Automated Test Class Discovery:** Intelligently matches and ranks relevant Apex test classes using the **Jaccard Similarity Algorithm** with directory locality bonuses.
- ⚡ **Local AER Server Simulator:** Automatically starts, authenticates (OAuth code exchange), and reuses local `aer server` instances per package.
- 🛡️ **Zero-Match & Bulk Safety Checks:** Skips mutation testing upfront if zero tests match the target class, with non-AER limit fallbacks to prevent long deployments.
- 📦 **100% Repository-Agnostic:** Designed as a drop-in solution for mono-repos and multi-package Salesforce DX architectures.
- 🚀 **Zero External NPM Dependencies:** Built entirely with Node.js standard library (`child_process`, `fs`, `path`, `fetch`).

---

## Required Tool & Plugin Versions

Ensure the following tools and plugins are installed before enabling the Git hooks:

| Tool / Plugin | Minimum Version | Installation Command |
| :--- | :--- | :--- |
| **Salesforce CLI (`sf`)** | `v2.0.0+` | `npm install -g @salesforce/cli` |
| **`apex-mutation-testing`** | `v1.8.0+` | `sf plugins install apex-mutation-testing@^1.8.0` |
| **`@octoberswimmer/aer-sf-plugin`** | `v0.0.8+` | `sf plugins install @octoberswimmer/aer-sf-plugin@^0.0.8` |
| **`aer` Binary** | `v1.3.12+` | Download from [octoberswimmer.com/tools/aer](https://octoberswimmer.com/tools/aer/) |
| **Node.js** | `v18.0.0+` (LTS) | [nodejs.org](https://nodejs.org/) |
| **Git** | `v2.30.0+` | [git-scm.com](https://git-scm.com/) |
| **Husky** | `v8.0.0+` / `v9.0.0+` | `npm install husky --save-dev` |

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
    "includeMutators": [],
    "excludeMutators": [],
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

| Setting | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `useAer` | `boolean` | `true` | When `true`, uses local `aer server` simulation. When `false`, runs against standard SF DX org. |
| `maxClassesToRunWithoutAer` | `number` | `10` | Safety threshold: skips mutation testing when `useAer: false` and modified classes count exceeds this limit. |
| `testClassNameSimilarity` | `number` | `0.35` | Minimum Jaccard similarity score required to associate a test class with a modified Apex class. |
| `ignoreClassContaining` | `string[]` | `[...]` | Substring patterns in class names to exclude from mutation testing (e.g. `Handler`, `Helper`). |
| `aer.codeCoverageThreshold` | `number` | `60` | Minimum code coverage percentage required during pre-commit unit testing. |
| `aer.alias` | `string` | `"aer-githook"` | Salesforce CLI alias configured during OAuth token login with `aer server`. |
| `aer.assignPerms` | `string[]` | `["*"]` | Permission set names passed to `--assign-perms`. Use `["*"]` to dynamically discover and assign all permission sets in the package. |
| `aer.assignPsg` | `string[]` | `["*"]` | Permission set group names passed to `--assign-psg`. Use `["*"]` to dynamically discover and assign all permission set groups. |
| `sfMutation.threshold` | `number` | `30` | Required minimum mutation score percentage (`0-100%`). Scores below this value block the push. |
| `sfMutation.skipPatterns` | `string[]` | `[...]` | Regex patterns excluded from mutation (e.g. `System.debug`, `Test.startTest`). |
| `sfMutation.mutationGrouping`| `boolean` | `true` | Enables grouping of mutations for faster execution. |

---

## How It Works

### Pre-Commit Flow (`git commit`)
1. **Detect Changes:** Inspects staged files via `git diff --cached --name-only`.
2. **Collect Tests:** Aggregates directly staged test classes and dynamically discovers matching tests for modified production classes using Jaccard Similarity.
3. **Execute Unit Tests Locally:** Runs `sf aer apex run test` against the local AER environment.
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

## Manual run with aer server and mutations 
`aer` plugin allows to execute Apex code locally, drastically improving the speed of Unit Test execution and mutation testing.
The overall `aer` workflow looks like that:


```powershell
#Running aer server
$job = Start-Job { Set-Location $using:PWD; aer server force-app }

#Authentication to SF CLI
$auth =  Invoke-WebRequest -Uri "http://127.0.0.1:8080/services/oauth2/authorize?response_type=code&client_id=test&redirect_uri=http://localhost/callback" -MaximumRedirection 0 -ErrorAction SilentlyContinue  -UseBasicParsing

$code = $auth.content.substring($auth.content.indexOf('00D'), 70).replace("%21", "!");
$tokenResp = Invoke-RestMethod -Uri "http://127.0.0.1:8080/services/oauth2/token" -Method POST -Body @{ grant_type = "authorization_code"; code = $code; client_id = "test"; client_secret = "test"; redirect_uri = "http://localhost/callback" } -ContentType "application/x-www-form-urlencoded"

$env:SF_ACCESS_TOKEN = $tokenResp.access_token
sf org login access-token --instance-url "http://127.0.0.1:8080" --alias aer-local --no-prompt

#Running mutation testing, reporting in separate folder
$path = "mutations/mutation-$(Get-Date -Format 'yyyyMMddHHmmss')"
New-Item -ItemType Directory -Path $path -Force | Out-Null

$mutationTime = Measure-Command {
    sf apex mutation test run -o aer-local -c ContactService -t ContactTriggerTest -r $path| Out-Default
}
Write-Host "👽  Mutation testing ended in $($mutationTime.TotalSeconds) seconds" -ForegroundColor DarkGreen
```

Please note that `aer server` has license limitations of maximum 5 minutes duration per server start.

---

## License

MIT License. See [LICENSE](LICENSE) for details.
