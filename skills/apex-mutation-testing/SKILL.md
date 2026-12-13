---
name: apex-mutation-testing
description: >-
  Run mutation testing on Salesforce Apex classes (`sf apex mutation test run`) and
  Record-Triggered Flows (`sf apex mutation flow run`) locally via `aer server` (v1.7.15+)
  or against a Salesforce sandbox/scratch org. Use when evaluating test suite quality,
  verifying test resilience against injected bugs, or testing modified line ranges.
---

# Salesforce Apex & Flow Mutation Testing

Evaluates the effectiveness of Apex tests and Flow Tests by injecting deliberate mutations into production Apex classes or Flow XML metadata and verifying that tests fail (kill the mutant).

Requires `apex-mutation-testing@^2.1.2` (`v1.10.0+` for Flow mutations) and `aer v1.7.15+` for local `aer server` execution (no bridge proxy needed).

## 1. Determine Scope & Parameters

### Apex Classes (`sf apex mutation test run`)
- **Target Class:** `-c <ClassName>`
- **Test Classes:** `-t <TestClassName>` (repeatable)
- **Modified Line Ranges:** Extract from `git diff --unified=0 <FilePath>` and pass via `-l <Start>-<End>` (e.g. `-l 12-25`).
- **Apex-only Flags:** `--mutation-grouping`, `-s "System\\.debug" "Test\\.startTest" "Test\\.stopTest"`, `--test-suite`, `--include-test-methods`, `--exclude-test-methods`.

### Record-Triggered Flows (`sf apex mutation flow run`)
- **Target Flow:** `-f <FlowApiName>` (supports Record-Triggered Before/After Save Flows without `<waits>` or `<screens>`).
- **Flow Tests:** Auto-discovered via `/tooling/tests?category=flow` (optionally scope with `-t <FlowTestName>`).
- **Modified Line Ranges:** Same `-l <Start>-<End>` from `git diff --unified=0 <FlowFilePath>`.
- **Flow Mutators:** `RecordTriggerType`, `FormulaExpression`, `ConnectorBypass`, `DecisionOperator`, `Assignment` (`--include-mutators` / `--exclude-mutators`).
- **Requirements:** Target org must be Sandbox / Scratch / Developer Edition (`--sandbox` on `aer server`) and API version `>= 66.0`. Do NOT pass Apex-only flags (`--mutation-grouping`, `-s`, `--test-suite`).

## 2. Choose Execution Target

### Target A: Local AER Server (`aer v1.7.15+`, Fastest)
Start `aer server` with `--sandbox` and `--seed-session-token` for instant CLI login without browser/OAuth scraping. Both Apex and Flow mutations share the same server instance.

#### Apex Mutation with AER Server (PowerShell)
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

#### Flow Mutation with AER Server (PowerShell)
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

> Always create the `-r` report directory before running or the CLI will reject the path. Unlicensed `aer server` shuts down after 5 minutes.

### Target B: Standard Salesforce Sandbox / Scratch Org
```powershell
# Apex mutation
sf apex mutation test run -o <orgAlias> -c <Class> -t <TestClass> -l <Lines> --mutation-grouping -r mutations/<runName>

# Flow mutation
sf apex mutation flow run -o <orgAlias> -f <FlowApiName> -l <Lines> -r mutations/<runName>
```

## 3. Analyze Results

- **Mutation Score:** Calculated as `(Killed Mutants / Total Mutants) * 100%` (unrounded).
- **Surviving Mutants:** Open the generated HTML report in `mutations/<runName>/` to inspect surviving mutants and add missing assertions to Apex tests or FlowTests.
