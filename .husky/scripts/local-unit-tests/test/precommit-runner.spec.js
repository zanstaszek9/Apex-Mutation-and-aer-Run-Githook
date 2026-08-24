const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  collectPrecommitTests,
  buildAerApexRunTestCommand,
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
    // node -e script printing failure and exit 0
    const failureScript = `node -e "console.log('Ran 15 tests: 14 passed, 1 failed\\\\n1 test failed\\\\nWarning: aer exited with non-zero status 1.'); process.exit(0);"`;
    const result = await executeAerApexRunTests(failureScript);
    assert.equal(result.passed, false, 'Should return false when output contains failure text even if exit code is 0');
  });

  it('Scenario: executeAerApexRunTests returns true when tests pass cleanly', async () => {
    const successScript = `node -e "console.log('Ran 15 tests: 15 passed, 0 failed\\\\nAll 15 tests passed.'); process.exit(0);"`;
    const result = await executeAerApexRunTests(successScript);
    assert.equal(result.passed, true, 'Should return true when all tests pass');
  });
});
