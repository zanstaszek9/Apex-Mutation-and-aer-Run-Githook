# Specification: Apex & Flow Mutation Testing & Local Unit Test Git Hooks System

## 1. Overview & System Goals

The **Apex & Flow Mutation Testing & Local Unit Test Git Hooks System** is a zero-dependency, lightweight, cross-platform Git automation suite designed for Salesforce DX projects. It enforces code quality, test reliability, and code coverage during Git commit (`pre-commit`) and push (`pre-push`) events for both **Apex classes** and **Record-Triggered Flows** by pairing the local AER simulator (`aer server` / `aer test` / `sf aer apex run test`) with diff-based mutation testing (`sf apex mutation test run` & `sf apex mutation flow run`), plus standard Salesforce CLI fallbacks when `useAer: false`.

### Primary Objectives:
- **Fast Pre-Commit Test & Coverage Checks:** Run relevant Apex unit tests (with code coverage threshold) and Flow Tests on staged changes — locally via `aer` (`useAer: true`) or against a Salesforce org via SF CLI (`useAer: false`).
- **Prevent Premature Pushes:** Block pushes when modified Apex classes or Record-Triggered Flows fail to achieve the required mutation score threshold.
- **Diff-Focused Mutation Execution:** Restrict mutation testing solely to lines modified in the commit/push (`-l` line range flag from `git diff --unified=0`) for both Apex and Flow XML.
- **Automated Test Resolution:**
  - **Apex:** Discover and rank relevant Apex test classes using the **Jaccard Similarity Algorithm** with directory locality bonuses.
  - **Flows:** Discover matching `.flowtest-meta.xml` files by `<flowApiName>` and filter to supported Record-Triggered (`RecordBeforeSave` / `RecordAfterSave`) Flows without `<waits>` or `<screens>`.
- **Package-Scoped Local Execution:** Dynamically resolve Salesforce DX package directories (2 levels above `classes/`, `flows/`, or `flowtests/`) and share one `aer server` instance per package across Apex and Flow mutations using `--sandbox` and `--seed-session-token`.
- **Developer Choice & Non-AER Fallback:** Support optional non-AER mode (`useAer: false`) executing against standard SF DX orgs with combined bulk safety thresholds (`Apex + Flow <= maxClassesToRunWithoutAer`).

---

## 2. External References & Plugin Versions

- **Salesforce Apex Mutation Testing CLI Plugin:**
  - Repository: [github.com/scolladon/apex-mutation-testing](https://github.com/scolladon/apex-mutation-testing)
  - Minimum Required Version: `apex-mutation-testing@^2.1.2` (`v1.10.0+` required for `sf apex mutation flow run`)
  - CLI Help Commands: `sf apex mutation test run --help`, `sf apex mutation flow run --help`

- **AER (Apex Execution Environment) Local Server Simulator:**
  - Repository: [github.com/octoberswimmer/aer-dist](https://github.com/octoberswimmer/aer-dist)
  - Plugin Repository: [github.com/octoberswimmer/aer-sf-plugin](https://github.com/octoberswimmer/aer-sf-plugin)
  - Minimum Required Plugin Version: `@octoberswimmer/aer-sf-plugin@^0.0.8`
  - Minimum Required Binary Version: `aer v1.7.15+` (native Flow mutation API support without bridge proxy)
  - Official Web Docs: [octoberswimmer.com/tools/aer/docs/](https://www.octoberswimmer.com/tools/aer/docs/)

- **Salesforce CLI:** `sf v2.0.0+`
- **Node.js Environment:** `Node.js v18.0.0+` (LTS recommended)

---

## 3. System Architecture & Component Design

```
+-----------------------------------------------------------------------------------+
|                                 Git Hook Triggers                                 |
+------------------------------------------+----------------------------------------+
|                                          |                                        |
|  .husky/pre-commit                       |  .husky/pre-push                       |
|  (run-aer-tests.js)                      |  (run-mutation-tests.js pre-push)      |
|  - Apex unit tests + coverage (AER/SF)   |  - Diff-based Apex mutations           |
|  - Flow tests (AER/SF)                   |  - Diff-based Flow mutations           |
+--------------------+---------------------+--------------------+-------------------+
                     |                                          |
                     v                                          v
+------------------------------------------+ +--------------------------------------+
|  .husky/scripts/local-unit-tests/        | |  .husky/scripts/mutation/            |
|  run-aer-tests.js                        | |  run-mutation-tests.js               |
+--------------------+---------------------+ +--------------------+-----------------+
                     |                                          |
                     +--------------------+---------------------+
                                          |
                                          v
+-----------------------------------------------------------------------------------+
|  .husky/scripts/utils/                                                            |
|  ├── find-matching-tests.js  --> Tokenization & Jaccard Similarity discovery      |
|  └── colorPrint.js           --> Shared ANSI color terminal formatter             |
+-----------------------------------------------------------------------------------+
```

---

## 4. Detailed Technical Requirements & Specifications

### 4.1 Git Hook Integration
- Hooks reside in `.husky/pre-commit` and `.husky/pre-push`.
- `pre-commit` (`run-aer-tests.js`):
  - **Apex:** Runs matching Apex tests on staged `.cls` changes (`aer test <pkg> -f ... -p ... --assign-psg ... --coverage ...` when `useAer: true`, or `sf apex run test --synchronous -c -r json` when `useAer: false`) and enforces `aer.codeCoverageThreshold`.
  - **Flow:** Runs Flow Tests when staged `.flow-meta.xml` (supported Record-Triggered Flow with matching FlowTests) or `.flowtest-meta.xml` files are present (`aer test <pkg> -f "FlowTesting.<Flow>.*"` when `useAer: true`, or `sf flow run test --class-names ... --synchronous` when `useAer: false`). No Apex coverage check applies to Flows.
- `pre-push` (`run-mutation-tests.js pre-push`):
  - Inspects pushed commit ranges via stdin or `git diff @{u}..HEAD` (with merge-base fallback).
  - Runs `sf apex mutation test run` for modified non-test `.cls` files and `sf apex mutation flow run` for modified eligible `.flow-meta.xml` files (changes to `.flowtest-meta.xml` alone do not trigger Flow mutations).

### 4.2 AER Server Lifecycle & Authentication (`ensureAerServerRunning`)
- When `"useAer": true`, starts `aer server <packageDirectory>` with `--sandbox` and `--seed-session-token <token>` (default `00D000000000000!aer_githook`).
- Reuses the active server instance across both Apex and Flow mutations in the same package; auto-restarts when package directory changes (with TCP socket cleanup delay).
- **`.aerrc` Priority:** If a project-level `.aerrc` file exists in the repository root, Husky omits CLI flags (`--assign-perms`, `--assign-psg`, `--feature`, etc.) so `.aerrc` takes priority (passing only lifecycle flags `--sandbox` and `--seed-session-token` for `aer server`). When `.aerrc` is absent, `mutation.config.json` defaults and `["*"]` wildcards are expanded automatically.
- **Wildcard `["*"]` Resolution:** Expands `assignPerms: ["*"]` and `assignPsg: ["*"]` by recursively scanning `packageDirectory`.
- **Token Login Flow:** Polls `http://<addr>/services/data/` with `Authorization: Bearer <seedToken>` until HTTP 200, then registers the SF CLI alias via `sf org login access-token --instance-url http://<addr> --alias <alias> --no-prompt` with `SF_ACCESS_TOKEN=<seedToken>`.
- **Termination Safety (`stopAerServerProcess`):** Terminates ONLY the runner-spawned child PID (`taskkill /F /PID` on Windows, `SIGKILL` on Unix).

### 4.3 Apex & Flow Target Selection
- **Apex:** Tokenizes class names and computes Jaccard Similarity (`+0.20` first-token bonus, `+0.15` same-directory bonus). `ignoreClassContaining` excludes matching Apex class names only (does NOT filter Flows).
- **Flows:** Only Record-Triggered Flows (`<processType>AutoLaunchedFlow</processType>` with `<triggerType>RecordBeforeSave</triggerType>` or `RecordAfterSave`, without `<waits>` or `<screens>`) that have at least one `.flowtest-meta.xml` referencing `<flowApiName>` are executed. Unsupported Flows (Screen, Autolaunched without trigger, Delete, Schedule, PlatformEvent, Waits) and Flows without tests are skipped with an informational message.

### 4.4 Shared Configuration & Non-AER Fallback
- Both Apex and Flow share `useAer`, `maxClassesToRunWithoutAer`, `aer`, and `sfMutation`.
- `buildSfFlowMutationFlags` forwards only Flow-compatible flags (`--dry-run`, `--config-file`, `--api-version`, `--include-mutators` from `includeFlowMutators`, `--exclude-mutators` from `excludeFlowMutators`) and ignores Apex-only flags (`--mutation-grouping`, `-s`, `--test-suite`, `--include/exclude-test-methods`).
- When `"useAer": false`, if `(modified Apex classes + eligible Flows) > maxClassesToRunWithoutAer` (default `10`), `pre-push` mutation testing is skipped with a warning.

---

## 5. Configuration Specification (`mutation.config.json` & `mutation.local.json`)

Configuration files reside in `.husky/configs/`. `mutation.local.json` overrides `mutation.config.json`.

```json
{
  "useAer": true,
  "maxClassesToRunWithoutAer": 10,
  "testClassNameSimilarity": 0.35,
  "ignoreClassContaining": ["Handler", "Helper", "Constants", "Utils"],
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
    "skipPatterns": ["System\\.debug", "Test\\.startTest", "Test\\.stopTest"],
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

---

## 6. Architecture Decision Records (ADRs)

- **ADR-001:** Zero-Dependency Node.js Standard Library Strategy (`child_process`, `fs`, `path`, `fetch`).
- **ADR-002:** Shared Utilities Module (`.husky/scripts/utils/`) for test discovery and color formatting.
- **ADR-003:** PID-Tracked Process Cleanup targeting only runner-spawned AER processes.
- **ADR-004:** Two-Phase Hook Strategy: fast Apex + Flow unit testing on `pre-commit`, thorough diff-based Apex + Flow mutation testing on `pre-push`.
- **ADR-005:** Package Directory Resolution 2 levels above `classes/`, `flows/`, or `flowtests/`.
- **ADR-006:** Seed Session Token + Sandbox Mode (`--sandbox --seed-session-token`) for `aer server`, eliminating brittle OAuth HTML scraping and enabling native `sf apex mutation flow run` on `aer v1.7.15+`.
- **ADR-007:** Shared `sfMutation` config with split mutator lists (`includeApexMutators`/`excludeApexMutators` vs `includeFlowMutators`/`excludeFlowMutators`) and Flow flag filtering.

---

## 7. Test Specification & Verification (node:test)

Execute all 43 tests across 10 suites with:

```bash
node --test .husky/scripts/mutation/test/mutation-runner.spec.js .husky/scripts/local-unit-tests/test/precommit-runner.spec.js
```
