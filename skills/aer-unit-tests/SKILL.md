---
name: aer-unit-tests
description: >-
  Run Apex unit tests locally in Salesforce DX projects using the AER simulator binary
  (`aer test`) or SF CLI plugin (`sf aer apex run test`). Use when running Apex tests,
  verifying test results, or measuring local code coverage without deploying to a remote org.
---

# AER Apex Unit Testing

Execute Apex unit tests locally using AER (Apex Execution Environment) for sub-second test execution and coverage calculation.

## 1. Determine Scope & Tests

1. Identify the package directory (e.g. `force-app/main` or `modules/feature`).
2. Identify target test classes:
   - Check modified/staged test classes directly.
   - For modified production classes, find matching tests by naming convention (`<Class>Test`, `Test_<Class>`) or token similarity.
3. Identify required Permission Sets (`.permissionset-meta.xml`) or Permission Set Groups (`.permissionsetgroup-meta.xml`) in the package if tests rely on FLS/CRUD.

## 2. Execute Tests

### Option A: SF CLI Plugin (`sf aer apex run test`)
Best for structured test runs with code coverage collection.

```bash
# Run specific test classes with code coverage
sf aer apex run test -n "AccountServiceTest" -n "OrderServiceTest" -c -d ".coverage-temp"
```

Flags:
- `-n, --class-names`: Apex test class names (repeatable).
- `-c, --code-coverage`: Collect code coverage metrics.
- `-d, --output-dir`: Directory for JSON coverage artifacts (`test-result-codecoverage.json`).
- `--concise`: Output concise test results.

### Option B: Direct AER Binary (`aer test`)
Best for fast standalone test execution with filters and permission sets.

```bash
aer test <packageDirectory> -f "<TestClass>.*" -p "<PermSetName>" --assign-psg "<PSGName>"
```

Flags:
- `-f, --filter`: Test regex pattern (e.g. `-f "AccountServiceTest.*"`).
- `-p, --assign-perms`: Permission Set API name (repeatable).
- `--assign-psg`: Permission Set Group API name (repeatable).
- `--all-exceptions`: Print full exception traces.
- `--enforce-governor-limits`: Enforce Salesforce limits.

## 3. Verify Results & Coverage

- Check exit status (0 = success) and look for failure summaries (`failed: 0`).
- If `-c` was passed, verify per-class coverage percentages against your project threshold (e.g. `>= 75%`).
- Clean up any temporary coverage directories created during the run.
