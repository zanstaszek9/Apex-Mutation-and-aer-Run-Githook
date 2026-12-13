const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  findMatchingTests,
  tokenizeName,
  calculateSimilarityScore,
  resolveScopedFolder
} = require('../../utils/find-matching-tests');
const {
  DEFAULT_CONFIG,
  DEFAULT_SEED_SESSION_TOKEN,
  loadConfiguration,
  getConfigValue,
  getPackageDirectory,
  buildAerServerArguments,
  buildSfMutationFlags,
  buildSfFlowMutationFlags,
  shouldSkipMutationTesting,
  resolveTestClassesForTarget,
  findMetadataNamesBySuffix,
  getPrePushBaseRef,
  isIgnoredClass,
  getModifiedClasses,
  getModifiedFlows,
  extractFlowApiNameFromTestXml,
  isSupportedRecordTriggeredFlow,
  findFlowTestsForFlow,
  getPrePushDiffCommand
} = require('../run-mutation-tests');

/**
 * In-memory filesystem mocker using node:test mock API.
 * Intercepts fs.existsSync, fs.readdirSync, and fs.readFileSync to eliminate disk I/O.
 * @param {Object} t - Test context from node:test
 * @param {Object<string, Array<string|{name: string, isDirectory: boolean}>>} virtualTree - Virtual directory mapping
 * @param {Object<string, string>} virtualFiles - Virtual file content mapping
 */
function mockVirtualFs(t, virtualTree = {}, virtualFiles = {}) {
  const normalizedTree = {};
  for (const [dir, entries] of Object.entries(virtualTree)) {
    normalizedTree[path.resolve(dir).replace(/\\/g, '/')] = entries;
  }

  const normalizedFiles = {};
  for (const [file, content] of Object.entries(virtualFiles)) {
    normalizedFiles[path.resolve(file).replace(/\\/g, '/')] = content;
  }

  t.mock.method(fs, 'existsSync', (targetPath) => {
    const key = path.resolve(targetPath).replace(/\\/g, '/');
    if (normalizedTree[key] || normalizedFiles[key]) return true;
    const parentDir = path.dirname(key).replace(/\\/g, '/');
    const base = path.basename(key);
    const parentEntries = normalizedTree[parentDir];
    if (parentEntries) {
      return parentEntries.some(e => (typeof e === 'string' ? e : e.name) === base);
    }
    return false;
  });

  t.mock.method(fs, 'readdirSync', (dirPath, options = {}) => {
    const key = path.resolve(dirPath).replace(/\\/g, '/');
    const entries = normalizedTree[key];
    if (!entries) {
      const err = new Error(`ENOENT: no such file or directory, scandir '${dirPath}'`);
      err.code = 'ENOENT';
      throw err;
    }

    if (options && options.withFileTypes) {
      return entries.map(entry => ({
        name: typeof entry === 'string' ? entry : entry.name,
        isDirectory: () => typeof entry === 'object' && Boolean(entry.isDirectory),
        isFile: () => typeof entry === 'string' || !entry.isDirectory
      }));
    }
    return entries.map(entry => (typeof entry === 'string' ? entry : entry.name));
  });

  t.mock.method(fs, 'readFileSync', (filePath) => {
    const key = path.resolve(filePath).replace(/\\/g, '/');
    if (normalizedFiles[key] !== undefined) {
      return normalizedFiles[key];
    }
    const err = new Error(`ENOENT: no such file or directory, open '${filePath}'`);
    err.code = 'ENOENT';
    throw err;
  });
}

describe('Feature: Test Class Auto-Discovery & Directory Locality', () => {
  it('Scenario: Recursively discover matching test classes across package subfolders', (t) => {
    mockVirtualFs(t, {
      'modules/billing/default/classes': [{ name: 'integrations', isDirectory: true }],
      'modules/billing/default/classes/integrations': [
        'PaymentGatewayAdapter.cls',
        'PaymentGatewayAdapterTest.cls'
      ]
    });

    const sourceClassFile = 'modules/billing/default/classes/integrations/PaymentGatewayAdapter.cls';
    const matches = findMatchingTests('PaymentGatewayAdapter', sourceClassFile, 'modules/billing', 3);

    assert.ok(matches.length > 0, 'Should find at least 1 matching test class');
    assert.equal(matches[0].name, 'PaymentGatewayAdapterTest');
    assert.equal(matches[0].score, 1.0);
  });

  it('Scenario: Discover exact convention test classes (case-insensitive) and return all ignoring maxResultsCount', (t) => {
    mockVirtualFs(t, {
      'modules/billing/default/classes': [
        'PaymentMethod.cls',
        'test_paymentmethod.cls',
        'PaymentMethod_Tst.cls'
      ]
    });

    const sourceClassFile = 'modules/billing/default/classes/PaymentMethod.cls';
    const matches = findMatchingTests('PaymentMethod', sourceClassFile, 'modules/billing', 1);

    assert.equal(matches.length, 2, 'Should return both exact matching test classes');
    const names = matches.map(m => m.name);
    assert.ok(names.includes('test_paymentmethod'));
    assert.ok(names.includes('PaymentMethod_Tst'));
    assert.equal(matches[0].score, 1.0);
  });

  it('Scenario: Fall back to token similarity algorithm and rank same-directory test class higher when no exact match exists', (t) => {
    mockVirtualFs(t, {
      'modules/core/default/classes': [
        'CustomerManager.cls',
        'CustomerManagerLocalTest.cls',
        { name: 'helpers', isDirectory: true }
      ],
      'modules/core/default/classes/helpers': [
        'CustomerManagerSubfolderTest.cls'
      ]
    });

    const sourceClassFile = 'modules/core/default/classes/CustomerManager.cls';
    const matches = findMatchingTests('CustomerManager', sourceClassFile, 'modules/core', 3);

    assert.ok(matches.length >= 2, 'Should discover multiple candidates');
    assert.equal(matches[0].name, 'CustomerManagerLocalTest', 'Same directory test should rank #1');
    assert.ok(matches[0].score > matches[1].score, 'Same directory bonus should elevate score');
  });
});

describe('Feature: AER vs Non-AER Execution Rules & Bulk Class Limits', () => {
  it('Scenario: Enable AER execution when useAer is true regardless of class count', () => {
    const modifiedClasses = [{ name: 'AccountService' }, { name: 'InvoiceProcessor' }];
    const isSkipped = shouldSkipMutationTesting(modifiedClasses, true, 10, 'pre-commit');
    assert.equal(isSkipped, false);
  });

  it('Scenario: Execute without AER on target org when modified class count is under limit', () => {
    const modifiedClasses = [{ name: 'AccountService' }, { name: 'InvoiceProcessor' }];
    const isSkipped = shouldSkipMutationTesting(modifiedClasses, false, 10, 'pre-commit');
    assert.equal(isSkipped, false);
  });

  it('Scenario: Skip mutation testing when useAer is false and class count exceeds limit', () => {
    const manyClasses = Array.from({ length: 12 }, (_, i) => ({ name: `Class${i}` }));
    const isSkipped = shouldSkipMutationTesting(manyClasses, false, 10, 'pre-commit');
    assert.equal(isSkipped, true);
  });

  it('Scenario: Skip mutation testing when no non-test Apex classes are modified', () => {
    const emptyClasses = [];
    const isSkipped = shouldSkipMutationTesting(emptyClasses, true, 10, 'pre-push');
    assert.equal(isSkipped, true);
  });
});

describe('Feature: Package Directory Resolution', () => {
  it('Scenario: Resolve Salesforce package root 2 levels above classes, flows, or flowtests folder', () => {
    assert.equal(getPackageDirectory('force-app/core/default/classes/AccountService.cls'), 'force-app/core');
    assert.equal(getPackageDirectory('packages/billing/v2/default/classes/helpers/InvoiceHelper.cls'), 'packages/billing/v2');
    assert.equal(getPackageDirectory('force-app/core/default/flows/Property_Before_Save.flow-meta.xml'), 'force-app/core');
    assert.equal(getPackageDirectory('modules/crm/default/flowtests/Property_Before_Save_Hot.flowtest-meta.xml'), 'modules/crm');
  });
});

describe('Feature: Configuration Loading and Deep Merging', () => {
  it('Scenario: Deep merge base config with local developer overrides', (t) => {
    const baseConfig = {
      useAer: true,
      aer: { alias: 'base-alias', assignPerms: ['BasePerm'] },
      sfMutation: { threshold: 45 }
    };
    const localConfig = {
      aer: { alias: 'local-override-alias' },
      sfMutation: { threshold: 60 }
    };

    mockVirtualFs(t, {}, {
      'virtual/configs/mutation.config.json': JSON.stringify(baseConfig),
      'virtual/configs/mutation.local.json': JSON.stringify(localConfig)
    });

    const mergedConfig = loadConfiguration('virtual/configs');

    assert.equal(mergedConfig.useAer, true);
    assert.equal(mergedConfig.aer.alias, 'local-override-alias');
    assert.deepEqual(mergedConfig.aer.assignPerms, ['BasePerm']);
    assert.equal(mergedConfig.sfMutation.threshold, 60);
  });

  it('Scenario: Retrieve configuration values with section lookup, preserving empty values and returning null when missing', () => {
    const config = {
      sfMutation: {
        threshold: 55,
        emptyFlag: '',
        zeroValue: 0,
        nullValue: null
      },
      useAer: false
    };

    const threshold = getConfigValue(config, 'threshold', 'sfMutation');
    const useAer = getConfigValue(config, 'useAer');
    const emptyFlag = getConfigValue(config, 'emptyFlag', 'sfMutation');
    const zeroValue = getConfigValue(config, 'zeroValue', 'sfMutation');
    const nullValue = getConfigValue(config, 'nullValue', 'sfMutation');
    const missingValue = getConfigValue(config, 'nonExistent', 'sfMutation');

    assert.equal(threshold, 55);
    assert.equal(useAer, false);
    assert.equal(emptyFlag, '');
    assert.equal(zeroValue, 0);
    assert.equal(nullValue, null);
    assert.equal(missingValue, null);
  });
});

describe('Feature: AER Server CLI Argument Generation & Wildcard Metadata Resolution', () => {
  it('Scenario: Omit --assign-perms and --assign-psg flags when permission lists are empty, always include --sandbox and --seed-session-token', () => {
    const config = {
      aer: {
        assignPerms: [],
        assignPsg: null,
        features: []
      }
    };

    const aerArgs = buildAerServerArguments(config, 'modules/core');
    assert.deepEqual(aerArgs, ['server', 'modules/core', '--sandbox', '--seed-session-token', DEFAULT_SEED_SESSION_TOKEN]);
  });

  it('Scenario: Expand wildcard ["*"] to all Permission Sets and Groups in package directory', (t) => {
    mockVirtualFs(t, {
      'modules/core': [
        { name: 'permissionsets', isDirectory: true },
        { name: 'permissionsetgroups', isDirectory: true }
      ],
      'modules/core/permissionsets': [
        'Core_User_Access.permissionset-meta.xml',
        'Admin_Access.permissionset-meta.xml'
      ],
      'modules/core/permissionsetgroups': [
        'Operations_PSG.permissionsetgroup-meta.xml'
      ]
    });

    const config = {
      aer: {
        assignPerms: ['*'],
        assignPsg: ['*']
      }
    };

    const aerArgs = buildAerServerArguments(config, 'modules/core');

    assert.ok(aerArgs.includes('--assign-perms'));
    assert.ok(aerArgs.includes('Core_User_Access'));
    assert.ok(aerArgs.includes('Admin_Access'));
    assert.ok(aerArgs.includes('--assign-psg'));
    assert.ok(aerArgs.includes('Operations_PSG'));
  });

  it('Scenario: Defer permissions/features to .aerrc when .aerrc exists in repo root', () => {
    const config = {
      aer: {
        assignPerms: ['SomePerm'],
        assignPsg: ['SomePSG'],
        features: ['PersonAccounts']
      }
    };

    const aerArgs = buildAerServerArguments(config, 'modules/core', true);
    assert.deepEqual(aerArgs, ['server', 'modules/core', '--sandbox', '--seed-session-token', DEFAULT_SEED_SESSION_TOKEN]);
  });
});

describe('Feature: Upfront Test Class Resolution & Zero-Match Skip Policy', () => {
  it('Scenario: Prioritize changed test classes from commit diff in memory without searching repository', () => {
    const targetClass = {
      name: 'AccountService',
      filePath: 'force-app/main/default/classes/AccountService.cls',
      packageDirectory: 'force-app/main'
    };

    const commitTestClasses = [
      { name: 'AccountServiceTest', packageDirectory: 'force-app/main', filePath: 'force-app/main/default/classes/AccountServiceTest.cls' },
      { name: 'OtherTest', packageDirectory: 'force-app/main', filePath: 'force-app/main/default/classes/OtherTest.cls' }
    ];

    const selectedTests = resolveTestClassesForTarget(targetClass, commitTestClasses, 0.35);
    assert.deepEqual(selectedTests, ['AccountServiceTest']);
  });

  it('Scenario: Resolve from commit diff purely in memory without touching file system', (t) => {
    const readdirSpy = t.mock.method(fs, 'readdirSync');

    const targetClass = {
      name: 'AccountService',
      filePath: '/virtual/path/AccountService.cls',
      packageDirectory: 'modules/core'
    };

    const commitTestClasses = [
      { name: 'CommitSpecificAccountTest', packageDirectory: 'modules/core', filePath: '/virtual/path/CommitSpecificAccountTest.cls' }
    ];

    const selectedTests = resolveTestClassesForTarget(targetClass, commitTestClasses, 0.35);

    assert.deepEqual(selectedTests, ['CommitSpecificAccountTest']);
    assert.equal(readdirSpy.mock.calls.length, 0, 'Must make zero filesystem I/O calls when commit contains test classes');
  });

  it('Scenario: Fall back to repository scan when no test classes exist in the commit diff', (t) => {
    mockVirtualFs(t, {
      'modules/core/default/classes': [
        'AccountService.cls',
        'AccountServiceTest.cls'
      ]
    });

    const targetClass = {
      name: 'AccountService',
      filePath: 'modules/core/default/classes/AccountService.cls',
      packageDirectory: 'modules/core'
    };

    const selectedTests = resolveTestClassesForTarget(targetClass, [], 0.35);
    assert.deepEqual(selectedTests, ['AccountServiceTest']);
  });

  it('Scenario: Return empty array [] when no test class passes similarity threshold', (t) => {
    mockVirtualFs(t, {
      'modules/core/default/classes': [
        'OrderService.cls',
        'UnrelatedComponentTest.cls'
      ]
    });

    const targetClass = {
      name: 'OrderService',
      filePath: 'modules/core/default/classes/OrderService.cls',
      packageDirectory: 'modules/core'
    };

    const selectedTests = resolveTestClassesForTarget(targetClass, [], 0.35);
    assert.deepEqual(selectedTests, []);
  });
});

describe('Feature: Configurable Ignored Class Patterns (.contains substring matching)', () => {
  it('Scenario: isIgnoredClass returns true when class name contains ignored pattern (case-insensitive)', () => {
    const ignoredPatterns = ['Handler', 'Helper', 'Constants', 'Utils'];

    assert.equal(isIgnoredClass('ContactTriggerHandler', ignoredPatterns), true);
    assert.equal(isIgnoredClass('AccountHelper', ignoredPatterns), true);
    assert.equal(isIgnoredClass('GlobalConstants', ignoredPatterns), true);
    assert.equal(isIgnoredClass('StringUtils', ignoredPatterns), true);
    assert.equal(isIgnoredClass('contact_trigger_handler', ignoredPatterns), true);
    assert.equal(isIgnoredClass('my_custom_utils_v2', ignoredPatterns), true);

    // Classes that do not contain the patterns
    assert.equal(isIgnoredClass('AccountService', ignoredPatterns), false);
    assert.equal(isIgnoredClass('LeadDomain', ignoredPatterns), false);
    assert.equal(isIgnoredClass('InvoiceCalculator', ignoredPatterns), false);
  });

  it('Scenario: isIgnoredClass handles empty patterns and invalid inputs gracefully', () => {
    assert.equal(isIgnoredClass('ContactTriggerHandler', []), false);
    assert.equal(isIgnoredClass('ContactTriggerHandler', null), false);
    assert.equal(isIgnoredClass('', ['Handler']), false);
    assert.equal(isIgnoredClass(null, ['Handler']), false);
  });

  it('Scenario: getModifiedClasses filters out ignored classes into ignoredClasses array', () => {
    const fileList = [
      'force-app/main/default/classes/AccountService.cls',
      'force-app/main/default/classes/ContactTriggerHandler.cls',
      'force-app/main/default/classes/AppConstants.cls',
      'force-app/main/default/classes/AccountServiceTest.cls'
    ];

    const ignoredPatterns = ['Handler', 'Helper', 'Constants', 'Utils'];
    const { normalClasses, testClasses, ignoredClasses } = getModifiedClasses('pre-commit', ignoredPatterns, fileList);

    assert.equal(normalClasses.length, 1);
    assert.equal(normalClasses[0].name, 'AccountService');

    assert.equal(testClasses.length, 1);
    assert.equal(testClasses[0].name, 'AccountServiceTest');

    assert.equal(ignoredClasses.length, 2);
    const ignoredNames = ignoredClasses.map(c => c.name);
    assert.ok(ignoredNames.includes('ContactTriggerHandler'));
    assert.ok(ignoredNames.includes('AppConstants'));
  });

  it('Scenario: Configuration loads and overrides ignoreClassContaining properly', (t) => {
    const baseConfig = {
      ignoreClassContaining: ['Handler', 'Helper']
    };
    const localConfig = {
      ignoreClassContaining: ['Handler', 'Helper', 'Constants', 'Utils', 'Selector']
    };

    mockVirtualFs(t, {}, {
      'virtual/configs/mutation.config.json': JSON.stringify(baseConfig),
      'virtual/configs/mutation.local.json': JSON.stringify(localConfig)
    });

    const mergedConfig = loadConfiguration('virtual/configs');
    assert.deepEqual(mergedConfig.ignoreClassContaining, ['Handler', 'Helper', 'Constants', 'Utils', 'Selector']);
  });
});

describe('Feature: Flow Mutation Discovery, Eligibility & CLI Flag Generation', () => {
  it('Scenario: buildSfMutationFlags uses includeApexMutators/excludeApexMutators and buildSfFlowMutationFlags uses Flow-only flags', () => {
    const config = {
      sfMutation: {
        mutationGrouping: true,
        dryRun: true,
        skipPatterns: ['System\\.debug'],
        testSuites: ['CoreSuite'],
        includeTestMethods: ['testA'],
        excludeTestMethods: ['testB'],
        includeApexMutators: ['ArithmeticOperator'],
        excludeApexMutators: ['BoundaryCondition'],
        includeFlowMutators: ['DecisionOperator', 'Assignment'],
        excludeFlowMutators: ['RecordTriggerType'],
        apiVersion: '67.0'
      }
    };

    const apexFlags = buildSfMutationFlags(config);
    assert.ok(apexFlags.includes('--mutation-grouping'));
    assert.ok(apexFlags.includes('--include-mutators ArithmeticOperator'));
    assert.ok(apexFlags.includes('--exclude-mutators BoundaryCondition'));

    const flowFlags = buildSfFlowMutationFlags(config);
    assert.ok(flowFlags.includes('--dry-run'));
    assert.ok(flowFlags.includes('--include-mutators DecisionOperator Assignment'));
    assert.ok(flowFlags.includes('--exclude-mutators RecordTriggerType'));
    assert.ok(flowFlags.includes('--api-version 67.0'));
    assert.ok(!flowFlags.includes('--mutation-grouping'), 'Flow flags must omit --mutation-grouping');
    assert.ok(!flowFlags.includes('-s '), 'Flow flags must omit -s skipPatterns');
    assert.ok(!flowFlags.includes('--test-suite'), 'Flow flags must omit --test-suite');
    assert.ok(!flowFlags.includes('--include-test-methods'), 'Flow flags must omit Apex test method flags');
  });

  it('Scenario: isSupportedRecordTriggeredFlow accepts RecordBeforeSave/RecordAfterSave and rejects Screen, Autolaunched, Delete, and Waits Flows', (t) => {
    mockVirtualFs(t, {}, {
      'flows/BeforeSave.flow-meta.xml': '<Flow><processType>AutoLaunchedFlow</processType><start><triggerType>RecordBeforeSave</triggerType></start></Flow>',
      'flows/AfterSave.flow-meta.xml': '<Flow><processType>AutoLaunchedFlow</processType><start><triggerType>RecordAfterSave</triggerType></start></Flow>',
      'flows/AutolaunchedNoTrigger.flow-meta.xml': '<Flow><processType>AutoLaunchedFlow</processType><start></start></Flow>',
      'flows/ScreenFlow.flow-meta.xml': '<Flow><processType>Flow</processType><screens><name>S1</name></screens></Flow>',
      'flows/DeleteFlow.flow-meta.xml': '<Flow><processType>AutoLaunchedFlow</processType><start><triggerType>RecordBeforeDelete</triggerType></start></Flow>',
      'flows/WithWaits.flow-meta.xml': '<Flow><processType>AutoLaunchedFlow</processType><start><triggerType>RecordAfterSave</triggerType></start><waits><name>W1</name></waits></Flow>'
    });

    assert.equal(isSupportedRecordTriggeredFlow('flows/BeforeSave.flow-meta.xml'), true);
    assert.equal(isSupportedRecordTriggeredFlow('flows/AfterSave.flow-meta.xml'), true);
    assert.equal(isSupportedRecordTriggeredFlow('flows/AutolaunchedNoTrigger.flow-meta.xml'), false);
    assert.equal(isSupportedRecordTriggeredFlow('flows/ScreenFlow.flow-meta.xml'), false);
    assert.equal(isSupportedRecordTriggeredFlow('flows/DeleteFlow.flow-meta.xml'), false);
    assert.equal(isSupportedRecordTriggeredFlow('flows/WithWaits.flow-meta.xml'), false);
  });

  it('Scenario: findFlowTestsForFlow and getModifiedFlows discover matching FlowTests by <flowApiName>', (t) => {
    mockVirtualFs(t, {
      'force-app/main': [{ name: 'flowtests', isDirectory: true }],
      'force-app/main/flowtests': [
        'Property_Before_Save_Hot.flowtest-meta.xml',
        'Other_Flow_Test.flowtest-meta.xml'
      ]
    }, {
      'force-app/main/flowtests/Property_Before_Save_Hot.flowtest-meta.xml': '<FlowTest><flowApiName>Property_Before_Save</flowApiName></FlowTest>',
      'force-app/main/flowtests/Other_Flow_Test.flowtest-meta.xml': '<FlowTest><flowApiName>Other_Flow</flowApiName></FlowTest>'
    });

    assert.deepEqual(findFlowTestsForFlow('Property_Before_Save', 'force-app/main'), ['Property_Before_Save_Hot']);
    assert.deepEqual(findFlowTestsForFlow('No_Tests_Flow', 'force-app/main'), []);
    assert.equal(extractFlowApiNameFromTestXml('<FlowTest><flowApiName>My_Flow</flowApiName></FlowTest>'), 'My_Flow');

    const { flows, flowTests } = getModifiedFlows('pre-push', [
      'force-app/main/default/flows/Property_Before_Save.flow-meta.xml',
      'force-app/main/flowtests/Property_Before_Save_Hot.flowtest-meta.xml'
    ]);
    assert.equal(flows.length, 1);
    assert.equal(flows[0].name, 'Property_Before_Save');
    assert.equal(flowTests.length, 1);
    assert.equal(flowTests[0].flowApiName, 'Property_Before_Save');
  });

  it('Scenario: shouldSkipMutationTesting counts Apex + Flow combined against maxClassesToRunWithoutAer', () => {
    const classes = Array.from({ length: 6 }, (_, i) => ({ name: `Class${i}` }));
    const flows = Array.from({ length: 5 }, (_, i) => ({ name: `Flow_${i}` }));
    assert.equal(shouldSkipMutationTesting(classes, false, 10, 'pre-push', flows), true);
    assert.equal(shouldSkipMutationTesting(classes, true, 10, 'pre-push', flows), false);
    assert.equal(shouldSkipMutationTesting([], true, 10, 'pre-push', flows), false);
  });
});

describe('Feature: Pre-Push Remote Branch Diff & Line Range Resolution', () => {
  it('Scenario: getPrePushDiffCommand includes --name-only when no extraFlags provided', () => {
    const cmd = getPrePushDiffCommand('', 'force-app/main/default/classes/AccountService.cls');
    assert.ok(cmd.includes('--name-only'), 'Should include --name-only for getChangedFiles');
    assert.ok(cmd.includes('--diff-filter=ACM'));
  });

  it('Scenario: getPrePushDiffCommand preserves --unified=0 without injecting --name-only for line ranges', () => {
    const cmd = getPrePushDiffCommand('--unified=0', 'force-app/main/default/classes/AccountService.cls');
    assert.ok(cmd.includes('--unified=0'), 'Should include --unified=0');
    assert.ok(!cmd.includes('--name-only'), 'Should NOT include --name-only when fetching line ranges');
  });

  it('Scenario: getPrePushDiffCommand uses remoteSha..localSha when branch already exists on remote', () => {
    const mockStdin = 'refs/heads/feature/test 1234567890abcdef refs/heads/feature/test fedcba0987654321';
    const cmd = getPrePushDiffCommand('', '', mockStdin);
    assert.ok(cmd.includes('"fedcba0987654321".."1234567890abcdef"'), 'Should diff remoteSha..localSha');
  });

  it('Scenario: getPrePushDiffCommand finds oldest unpushed commit when pushing new branch', () => {
    const mockStdin = 'refs/heads/feature/new aaaaaabbbbbbcccccc refs/heads/feature/new 0000000000000000000000000000000000000000';
    const mockResolver = () => ['commit_new_2', 'commit_new_1'];
    const cmd = getPrePushDiffCommand('', '', mockStdin, mockResolver);
    assert.ok(cmd.includes('"commit_new_1~1".."aaaaaabbbbbbcccccc"'), 'Should diff oldest unpushed commit parent..localSha');
  });
});

