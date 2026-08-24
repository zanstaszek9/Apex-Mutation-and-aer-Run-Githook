---
name: apex-mutation-testing
description: >-
  Run mutation testing on Salesforce Apex classes using the SF CLI plugin (`sf apex mutation test run`).
  Use when evaluating test suite quality, verifying test resilience against injected bugs,
  or testing specific modified line ranges locally or against a Salesforce org.
---

# Apex Mutation Testing

Evaluates the effectiveness of Apex test suites by inserting deliberate syntax mutations (e.g. inverted conditions, mutated math operators, skipped void method calls) into production code and asserting that tests fail (kill the mutant).

## 1. Determine Scope & Parameters

1. **Target Class:** Select the Apex production class to mutate (`-c <ClassName>`).
2. **Associated Test Classes:** Select corresponding test classes (`-t <TestClassName>`). Match by naming convention (`<Class>Test`) or token similarity.
3. **Modified Line Ranges:** For focused diff testing, extract line ranges from git diff:
   ```bash
   git diff --unified=0 <FilePath>
   ```
   Pass line ranges via `-l <StartLine>-<EndLine>` (e.g. `-l 12-25` or `-l 45`).
4. **Skip Patterns:** Exclude non-functional code statements from mutation using `-s`:
   `-s "System\\.debug" "Test\\.startTest" "Test\\.stopTest"`

## 2. Choose Execution Target

### Target A: Local AER Server (Fastest)
Avoids remote deployments by running against a local `aer server` simulator.

1. **Start AER Server:**
   ```bash
   aer server <packageDirectory> --assign-perms "<PermSet>" --assign-psg "<PSG>"
   ```
2. **Authenticate Local Org Alias:**
   - Query OAuth code: `http://127.0.0.1:8080/services/oauth2/authorize?response_type=code&client_id=test&redirect_uri=http://localhost/callback`
   - Exchange code at `/services/oauth2/token` for `access_token`.
   - Register alias:
     ```bash
     sf org login access-token --instance-url http://127.0.0.1:8080 --alias aer-local --no-prompt
     ```
3. **Run Mutation Tests:**
   ```bash
   #create a directory for `-r` flag or the command will fail 
   sf apex mutation test run -o aer-local -c <Class> -t <TestClass> -l <Lines> --mutation-grouping -r mutations/<runName>
   ```
   
Whole example:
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

### Target B: Standard Salesforce Org / Scratch Org
Executes directly against an authenticated Salesforce org:

```bash
sf apex mutation test run -o <orgAlias> -c <Class> -t <TestClass> -l <Lines> --mutation-grouping -r mutations/<runName>
```

## 3. Analyze Results

- **Mutation Score:** Calculated as `(Killed Mutants / Total Mutants) * 100%`.
- **Surviving Mutants:** Inspect the report directory (`mutations/<runName>/mutation.html` or JSON) to see surviving mutations and add missing assertions to test methods.
- **Grouped Mutations:** Use `--mutation-grouping` to test multiple independent mutations in batches for faster execution.
