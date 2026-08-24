# Specification: Apex Mutation Testing & Local Unit Test Git Hooks System

## 1. Overview & System Goals

The **Apex Mutation Testing & Local Unit Test Git Hooks System** is a zero-dependency, lightweight, cross-platform Git automation suite designed for Salesforce DX projects. It enforces code quality, test reliability, and code coverage during Git commit (`pre-commit`) and push (`pre-push`) events by pairing the local Apex Execution Environment simulator (`aer server` / `aer test` / `sf aer apex run test`) with diff-based mutation testing (`sf apex mutation test run`).

### Primary Objectives:
- **Fast Pre-Commit Test & Coverage Checks:** Run relevant Apex unit tests locally via `aer` on staged changes and block commits if tests fail or code coverage is below threshold.
- **Prevent Premature Pushes:** Block pushes when modified Apex classes fail to achieve the required mutation score threshold.
- **Diff-Focused Mutation Execution:** Restrict mutation testing solely to lines modified in the commit/push (`-l` line range flag from `git diff --unified=0`).
- **Automated Test Class Resolution:** Intelligently discover and rank relevant Apex test classes for mutated or staged code using the **Jaccard Similarity Algorithm**, eliminating manual test class mapping.
- **Package-Scoped Local Execution:** Dynamically resolve Salesforce DX package directories (e.g. `force-app/main`, `modules/billing`) and manage the local `aer server` lifecycle with automated OAuth authentication.
- **Developer Choice & Non-AER Fallback:** Support optional non-AER mode (`useAer: false`) executing against standard SF DX orgs with safety thresholds for bulk changes.

---

## 2. External References & Plugin Versions

When deploying, configuring, or debugging CLI flags and server options, refer directly to the authoritative author repositories:

- **Salesforce Apex Mutation Testing CLI Plugin:**
  - Repository: [github.com/scolladon/apex-mutation-testing](https://github.com/scolladon/apex-mutation-testing)
  - Minimum Required Version: `apex-mutation-testing@^1.8.0`
  - CLI Help Command: `sf apex mutation test run --help`

- **AER (Apex Execution Environment) Local Server Simulator:**
  - Repository: [github.com/octoberswimmer/aer-dist](https://github.com/octoberswimmer/aer-dist)
  - Plugin Repository: [github.com/octoberswimmer/aer-sf-plugin](https://github.com/octoberswimmer/aer-sf-plugin)
  - Minimum Required Plugin Version: `@octoberswimmer/aer-sf-plugin@^0.0.8`
  - Minimum Required Binary Version: `aer v1.3.12+`
  - Official Web Docs: [octoberswimmer.com/tools/aer/docs/](https://www.octoberswimmer.com/tools/aer/docs/)
  - CLI Help Command: `aer server --help -v`

- **Salesforce CLI:**
  - Minimum Required Version: `sf v2.0.0+`

- **Node.js Environment:**
  - Minimum Required Version: `Node.js v18.0.0+` (LTS recommended)

---

## 3. System Architecture & Component Design

```
+-----------------------------------------------------------------------------------+
|                                 Git Hook Triggers                                 |
+------------------------------------------+----------------------------------------+
|                                          |                                        |
|  .husky/pre-commit                       |  .husky/pre-push                       |
|  (run-aer-tests.js)                      |  (run-mutation-tests.js pre-push)      |
|  - Unit tests via aer                    |  - Diff-based mutation testing         |
|  - Code coverage threshold               |  - Mutation score threshold            |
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
- `pre-commit` executes `.husky/scripts/local-unit-tests/run-aer-tests.js` to run matching unit tests locally via `aer` and verify code coverage.
- `pre-push` executes `.husky/scripts/mutation/run-mutation-tests.js pre-push` to run diff-focused mutation tests across pushed commits.
- `pre-push` inspects pushed commit ranges via stdin or `git diff @{u}..HEAD` (with automated fallback to merge-base or root commit when upstream is unconfigured).

### 4.2 AER Server Lifecycle & Wildcard Metadata Resolution (`ensureAerServerRunning`)
- When `"useAer": true`, the mutation runner automatically starts `aer server <packageDirectory>` if not already running for that package.
- Auto-restart occurs when package directory changes between modified files.
- **Socket Port Cleanup:** Upon restarting the AER server, a delay is observed to allow the OS to complete TCP socket unbinding (`TIME_WAIT`).
- **Compilation Error Capture:** If `aer server` fails during startup, the exact compiler diagnostic output (`type error: ...`) is captured and displayed in the terminal.
- **Empty Fallback Policy:** If `assignPerms` or `assignPsg` is empty (`[]`), `null`, or undefined, `--assign-perms` and `--assign-psg` flags are omitted entirely.
- **Wildcard `["*"]` Resolution:**
  - `assignPerms: ["*"]` recursively scans `packageDirectory` for `*.permissionset-meta.xml` files and passes each discovered API name.
  - `assignPsg: ["*"]` recursively scans `packageDirectory` for `*.permissionsetgroup-meta.xml` files and passes each discovered API name.
- **OAuth Authentication Flow:**
  - GET request to `http://127.0.0.1:8080/services/oauth2/authorize`.
  - Extracts authorization code from HTML response (`00D...`).
  - POST request to `/services/oauth2/token` to exchange authorization code for access token.
  - Registers Salesforce CLI org alias via `sf org login access-token --instance-url http://127.0.0.1:8080 --alias <aerOrgAlias> --no-prompt`.
- **Termination Safety (`stopAerServerProcess`):**
  - ONLY terminates the specific child process PID spawned by the runner via `taskkill /F /PID <pid>` (Windows) or `SIGKILL` (Unix). External developer instances are untouched.

### 4.3 Dynamic Upfront Test Class Selection (Similarity Search)
- Tokenizes class names by camelCase/PascalCase word boundaries, converting to lowercase and stripping `test`, `tests`, `tst`.
- Computes Jaccard Similarity Score with bonuses:
  - **First Token Match Bonus:** $+0.20$ if `sourceTokens[0] === targetTokens[0]`.
  - **Same Directory Bonus:** $+0.15$ if candidate test file resides in the same directory as the target class.
- Ranks test candidates and selects matching test classes meeting `"testClassNameSimilarity"` threshold (default `0.35`).
- **Ignored Classes:** Classes containing patterns specified in `ignoreClassContaining` (e.g. `Handler`, `Helper`, `Constants`, `Utils`) are excluded from mutation runs.

### 4.4 Optional Non-AER Deployment Mode
- When `"useAer": false`:
  - AER server launch, OAuth login, and process kill operations are bypassed entirely.
  - Executes against standard SF DX org (`-o <targetOrg>` or default target org).
  - **Bulk Limit Safety:** If modified non-test Apex classes count > `maxNonAerClasses` / `maxClassesToRunWithoutAer` (default `10`), mutation testing is skipped with a warning.

---

## 5. Configuration Specification (`mutation.config.json` & `mutation.local.json`)

Configuration files reside in `.husky/configs/`. `mutation.local.json` overrides `mutation.config.json`.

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

---

## 6. Architecture Decision Records (ADRs)

- **ADR-001:** Zero-Dependency Node.js Standard Library Strategy (`child_process`, `fs`, `path`, `fetch`).
- **ADR-002:** Shared Utilities Module (`.husky/scripts/utils/`) for test discovery and color formatting.
- **ADR-003:** PID-Tracked Process Cleanup targeting only runner-spawned AER processes.
- **ADR-004:** Two-Phase Hook Strategy: fast unit testing & coverage enforcement on pre-commit, thorough diff-based mutation testing on pre-push.
- **ADR-005:** Package Directory Resolution 2 levels above `classes/`.

---

## 7. Test Specification & Verification (node:test)

Execute all test suites with:

```bash
node --test .husky/scripts/mutation/test/mutation-runner.spec.js .husky/scripts/local-unit-tests/test/precommit-runner.spec.js
```

### Test Suites:
1. **Test Class Auto-Discovery & Directory Locality:** Exact match matching, token similarity, and directory locality bonus.
2. **AER vs Non-AER Execution Rules & Limits:** Safety limits when running without AER.
3. **Package Directory Resolution:** Scoping package paths 2 levels above `classes/`.
4. **Configuration Loading & Deep Merging:** Base config merge with developer local overrides.
5. **AER Server Argument & Wildcard Resolution:** Metadata wildcard expansion for permissions.
6. **Upfront Test Resolution & Zero-Match Policy:** In-memory diff resolution before server boot.
7. **Configurable Ignored Class Patterns:** Substring filtering on class names.
8. **AER OAuth Authentication:** Auth code extraction and token parsing.
9. **Pre-Push Git Diff & Line Range Resolution:** Branch diff fallback and `--unified=0` range extraction.
10. **Pre-Commit Test Collection & Coverage Commands:** Staged test aggregation and `sf aer apex run test` command synthesis.
