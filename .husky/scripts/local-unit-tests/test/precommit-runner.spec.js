const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  collectPrecommitTests,
  collectPrecommitFlows,
  resolvePermissionSetsAndGroups,
  getAerTestExtraFlags,
  buildDirectAerTestCommand,
  buildAerApexRunTestCommand,
  buildSfApexRunTestCommand,
  buildAerFlowTestCommand,
  buildSfFlowRunTestCommand,
  executeAerApexRunTests
} = require('../run-aer-tests');

describe('Feature: Pre-Commit Test Collection and Command Generation', () => {
  it('Scenario: collectPrecommitTests includes directly staged test classes', () => {
    const stagedNormalClasses = [];
    const stagedTestClasses = [
      { name: 'AccountServiceTest', filePath: 'force-app/main/default/classes/AccountServiceTest.cls' },
      { name: 'OrderServiceTest', filePath: 'force-app/main/default/classes/OrderServiceTest.cls' }
    ];

    const tests = collectPrecommitTests(stagedNormalClasses, stagedTestClasses, 0.35);
    assert.deepEqual(tests.sort(), ['AccountServiceTest', 'OrderServiceTest']);
  });

  it('Scenario: collectPrecommitTests matches test classes for normal classes from staged tests', () => {
    const stagedNormalClasses = [
      { name: 'AccountService', filePath: 'force-app/main/default/classes/AccountService.cls', packageDirectory: 'force-app/main' }
    ];
    const stagedTestClasses = [
      { name: 'AccountServiceTest', filePath: 'force-app/main/default/classes/AccountServiceTest.cls', packageDirectory: 'force-app/main' }
    ];

    const tests = collectPrecommitTests(stagedNormalClasses, stagedTestClasses, 0.35);
    assert.deepEqual(tests, ['AccountServiceTest']);
  });

  it('Scenario: collectPrecommitTests avoids duplicate test class names in result', () => {
    const stagedNormalClasses = [
      { name: 'AccountService', filePath: 'force-app/main/default/classes/AccountService.cls', packageDirectory: 'force-app/main' }
    ];
    const stagedTestClasses = [
      { name: 'AccountServiceTest', filePath: 'force-app/main/default/classes/AccountServiceTest.cls', packageDirectory: 'force-app/main' }
    ];

    const tests = collectPrecommitTests(stagedNormalClasses, stagedTestClasses, 0.35);
    assert.equal(tests.length, 1);
    assert.equal(tests[0], 'AccountServiceTest');
  });

  it('Scenario: buildAerApexRunTestCommand constructs correct sf aer apex run test command', () => {
    const testNames = ['AccountServiceTest', 'OrderServiceTest'];
    const cmd = buildAerApexRunTestCommand(testNames);
    assert.equal(cmd, 'sf aer apex run test -n "AccountServiceTest" -n "OrderServiceTest" -c');
  });

  it('Scenario: buildAerApexRunTestCommand returns empty string for empty test array', () => {
    assert.equal(buildAerApexRunTestCommand([]), '');
    assert.equal(buildAerApexRunTestCommand(null), '');
  });

  it('Scenario: buildAerApexRunTestCommand appends extraFlags when provided', () => {
    const testNames = ['ContactTest'];
    const cmd = buildAerApexRunTestCommand(testNames, '', '--concise');
    assert.equal(cmd, 'sf aer apex run test -n "ContactTest" -c --concise');
  });

  it('Scenario: executeAerApexRunTests returns false when aer output contains test failures', async () => {
    const failureScript = `node -e "console.log('Ran 15 tests: 14 passed, 1 failed\\\\n1 test failed\\\\nWarning: aer exited with non-zero status 1.'); process.exit(0);"`;
    const result = await executeAerApexRunTests(failureScript);
    assert.equal(result.passed, false, 'Should return false when output contains failure text even if exit code is 0');
  });

  it('Scenario: executeAerApexRunTests returns true when tests pass cleanly', async () => {
    const successScript = `node -e "console.log('Ran 15 tests: 15 passed, 0 failed\\\\nAll 15 tests passed.'); process.exit(0);"`;
    const result = await executeAerApexRunTests(successScript);
    assert.equal(result.passed, true, 'Should return true when all tests pass');
  });

  it('Scenario: buildSfApexRunTestCommand builds standard non-AER sf apex run test command', () => {
    const cmd = buildSfApexRunTestCommand(['AccountServiceTest', 'OrderServiceTest'], '.husky/.aer-coverage-temp', 'my-sandbox');
    assert.equal(cmd, 'sf apex run test -n "AccountServiceTest" -n "OrderServiceTest" -o "my-sandbox" -c -r json -d ".husky/.aer-coverage-temp" --synchronous');
    assert.equal(buildSfApexRunTestCommand([]), '');
  });

  it('Scenario: buildAerFlowTestCommand and buildSfFlowRunTestCommand construct valid Flow test commands', () => {
    const aerCmd = buildAerFlowTestCommand(['Property_Before_Save', 'Account_Before_Save'], 'force-app/main', ['dreamhouse'], ['CorePSG']);
    assert.equal(aerCmd, 'aer test force-app/main -f "FlowTesting.Property_Before_Save.*" -f "FlowTesting.Account_Before_Save.*" -p "dreamhouse" --assign-psg "CorePSG"');
    assert.equal(buildAerFlowTestCommand([]), '');

    const sfCmd = buildSfFlowRunTestCommand(['Property_Before_Save', 'Account_Before_Save'], 'my-sandbox');
    assert.equal(sfCmd, 'sf flow run test --class-names Property_Before_Save Account_Before_Save --synchronous -o "my-sandbox"');
    assert.equal(buildSfFlowRunTestCommand(['Property_Before_Save']), 'sf flow run test --class-names Property_Before_Save --synchronous');
    assert.equal(buildSfFlowRunTestCommand([]), '');
  });

  it('Scenario: collectPrecommitFlows collects unique Flow API names from staged FlowTests grouped by package', () => {
    const stagedFlowTests = [
      { name: 'Property_Before_Save_Hot', flowApiName: 'Property_Before_Save', packageDirectory: 'force-app/main' },
      { name: 'Property_Before_Save_Warm', flowApiName: 'Property_Before_Save', packageDirectory: 'force-app/main' },
      { name: 'Billing_Before_Save_Test', flowApiName: 'Billing_Before_Save', packageDirectory: 'modules/billing' }
    ];
    const grouped = collectPrecommitFlows([], stagedFlowTests);
    assert.deepEqual(grouped.get('force-app/main'), ['Property_Before_Save']);
    assert.deepEqual(grouped.get('modules/billing'), ['Billing_Before_Save']);
  });

  it('Scenario: getAerTestExtraFlags enables --skip-errors by default and omits it when aer.skipErrors is false', () => {
    assert.equal(getAerTestExtraFlags({}), '--skip-errors');
    assert.equal(getAerTestExtraFlags({ aer: { skipErrors: true } }), '--skip-errors');
    assert.equal(getAerTestExtraFlags({ aer: { skipErrors: false } }), '');
    assert.equal(
      buildAerFlowTestCommand(['Property_Before_Save'], 'force-app/main', [], [], getAerTestExtraFlags({ aer: { skipErrors: true } })),
      'aer test force-app/main -f "FlowTesting.Property_Before_Save.*" --skip-errors'
    );
  });

  it('Scenario: buildDirectAerTestCommand includes permissions, PSG, --coverage, and --skip-errors', () => {
    const cmd = buildDirectAerTestCommand(
      ['DebtVerificationTriggerHandlerTest'],
      'force-app/lead-management',
      ['Lead_Management_Permissions', 'System_Admin_Permissions'],
      ['Lead_Management_PSG'],
      '--skip-errors',
      '.husky/.aer-coverage-temp/coverage.json'
    );
    assert.equal(
      cmd,
      'aer test force-app/lead-management -f "DebtVerificationTriggerHandlerTest.*" -p "Lead_Management_Permissions" -p "System_Admin_Permissions" --assign-psg "Lead_Management_PSG" --coverage ".husky/.aer-coverage-temp/coverage.json" --skip-errors'
    );
  });

  it('Scenario: resolvePermissionSetsAndGroups returns empty lists when .aerrc exists so .aerrc takes priority', () => {
    const config = { aer: { assignPerms: ['Lead_Management_Permissions'], assignPsg: ['Lead_Management_PSG'] } };
    assert.deepEqual(resolvePermissionSetsAndGroups(config, 'force-app/lead-management', true), { permList: [], psgList: [] });
    assert.deepEqual(resolvePermissionSetsAndGroups(config, 'force-app/lead-management', false), {
      permList: ['Lead_Management_Permissions'],
      psgList: ['Lead_Management_PSG']
    });
  });
});
