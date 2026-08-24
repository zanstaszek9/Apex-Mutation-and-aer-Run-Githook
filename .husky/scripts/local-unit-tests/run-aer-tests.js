const { execSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { color } = require('../utils/colorPrint');
const {
  loadConfiguration,
  getConfigValue,
  getPackageDirectory,
  findMetadataNamesBySuffix,
  getModifiedClasses,
  resolveTestClassesForTarget
} = require('../mutation/run-mutation-tests');

process.env.NODE_NO_WARNINGS = '1';

/**
 * Collects the unique set of Apex test classes to run based on staged changes.
 * @param {Array} normalClasses - Staged non-test Apex classes
 * @param {Array} testClasses - Staged Apex test classes
 * @param {number} similarityThreshold - Similarity score threshold for heuristic search
 * @returns {string[]} Array of unique test class names to execute
 */
function collectPrecommitTests(normalClasses = [], testClasses = [], similarityThreshold = 0.35) {
  const testsToRun = new Set();

  // 1. Include any test classes that are directly staged in this commit
  testClasses.forEach(testClass => {
    testsToRun.add(testClass.name);
  });

  // 2. For each modified normal class, resolve matching test classes
  normalClasses.forEach(targetClass => {
    const matchedTests = resolveTestClassesForTarget(targetClass, testClasses, similarityThreshold);
    matchedTests.forEach(testName => testsToRun.add(testName));
  });

  return Array.from(testsToRun);
}

/**
 * Resolves Permission Sets and Permission Set Groups from configuration and package directory.
 * @param {Object} config - Active configuration object
 * @param {string} packageDirectory - Relative package directory path
 * @returns {{ permList: string[], psgList: string[] }}
 */
function resolvePermissionSetsAndGroups(config, packageDirectory) {
  let permList = [];
  const rawPerms = getConfigValue(config, 'assignPerms', 'aer');
  if (rawPerms) {
    permList = Array.isArray(rawPerms) ? rawPerms : [rawPerms];
    if (permList.length === 1 && permList[0] === '*') {
      permList = findMetadataNamesBySuffix(packageDirectory, '.permissionset-meta.xml');
    }
  }

  let psgList = [];
  const rawPsg = getConfigValue(config, 'assignPsg', 'aer');
  if (rawPsg) {
    psgList = Array.isArray(rawPsg) ? rawPsg : [rawPsg];
    if (psgList.length === 1 && psgList[0] === '*') {
      psgList = findMetadataNamesBySuffix(packageDirectory, '.permissionsetgroup-meta.xml');
    }
  }

  return { permList, psgList };
}

/**
 * Constructs direct 'aer test' CLI command string with filter, permissions, and groups.
 * @param {string[]} testClassNames - Apex test class names
 * @param {string} packageDirectory - Target package directory
 * @param {string[]} permList - Assigned permission sets
 * @param {string[]} psgList - Assigned permission set groups
 * @param {string} extraFlags - Optional extra flags
 * @returns {string} Executable CLI command
 */
function buildDirectAerTestCommand(testClassNames = [], packageDirectory = 'force-app/main', permList = [], psgList = [], extraFlags = '') {
  if (!Array.isArray(testClassNames) || testClassNames.length === 0) {
    return '';
  }

  const filterArgs = testClassNames.map(name => `-f "${name}.*"`).join(' ');
  const permArgs = permList.map(perm => `-p "${perm}"`).join(' ');
  const psgArgs = psgList.map(psg => `--assign-psg "${psg}"`).join(' ');
  const flags = [filterArgs, permArgs, psgArgs, extraFlags].filter(Boolean).join(' ');
  return `aer test ${packageDirectory} ${flags}`.replace(/\s+/g, ' ').trim();
}

/**
 * Builds the executable CLI command string for sf aer apex run test with code coverage flags.
 * @param {string[]} testClassNames - Apex test class names to execute
 * @param {string} outputDir - Directory to store coverage result files
 * @param {string} extraFlags - Optional extra CLI flags
 * @returns {string} Executable CLI command
 */
function buildAerApexRunTestCommand(testClassNames = [], outputDir = '', extraFlags = '') {
  if (!Array.isArray(testClassNames) || testClassNames.length === 0) {
    return '';
  }

  const classFlags = testClassNames.map(name => `-n "${name}"`).join(' ');
  const outputDirFlag = outputDir ? `-d "${outputDir}"` : '';
  const optionalFlags = extraFlags ? ` ${extraFlags}` : '';
  return `sf aer apex run test ${classFlags} -c ${outputDirFlag}${optionalFlags}`.replace(/\s+/g, ' ').trim();
}

/**
 * Parses Apex code coverage percentages from JSON artifacts or CLI console output.
 * @param {string} outputDir - Directory containing test-result-codecoverage.json or test-result.json
 * @param {string} capturedOutput - Raw console stdout/stderr string
 * @returns {Map<string, number>} Map of class name to coverage percentage (0-100)
 */
function parseCoverageResults(outputDir = '', capturedOutput = '') {
  const classCoverages = new Map();

  if (outputDir && fs.existsSync(outputDir)) {
    try {
      const files = fs.readdirSync(outputDir, { recursive: true });
      const fileNames = files.map(f => typeof f === 'string' ? f : f.name);

      for (const file of fileNames) {
        const filePath = path.join(outputDir, file);
        if (!filePath.toLowerCase().endsWith('.json')) continue;

        try {
          const content = fs.readFileSync(filePath, 'utf-8');
          const raw = JSON.parse(content);

          const extractCoverageFromItem = (item) => {
            if (!item || typeof item !== 'object') return;
            const name = item.name || item.apexClassOrTriggerName || item.className || item.topLevelClass;
            let pct = item.percentage ?? item.coveredPercent ?? item.coveragePercent ?? item.percent;

            if (pct === undefined && item.totalLines !== undefined && (item.coveredCount !== undefined || item.totalCovered !== undefined)) {
              const covered = item.coveredCount ?? item.totalCovered;
              pct = item.totalLines > 0 ? (covered / item.totalLines) * 100 : 100;
            }

            if (pct === undefined && item.numLocations !== undefined && item.numLocationsNotCovered !== undefined) {
              const total = item.numLocations;
              const covered = total - item.numLocationsNotCovered;
              pct = total > 0 ? (covered / total) * 100 : 100;
            }

            if (name && pct !== undefined) {
              classCoverages.set(name, Math.round(parseFloat(pct) * 100) / 100);
            }
          };

          if (Array.isArray(raw)) {
            raw.forEach(extractCoverageFromItem);
          } else if (raw && typeof raw === 'object') {
            const list = raw?.classes || raw?.coverage?.coverage || raw?.codeCoverage || raw?.coverage || raw?.records || raw?.result?.coverage?.coverage;
            if (Array.isArray(list)) {
              list.forEach(extractCoverageFromItem);
            } else if (list && typeof list === 'object') {
              Object.entries(list).forEach(([key, val]) => {
                const name = val?.name || val?.className || key.split(/[\/\\]/).pop().replace(/\.cls$/, '');
                let pct = val?.percentage ?? val?.coveredPercent ?? val?.coveragePercent ?? val?.percent ?? val;
                if (typeof pct === 'number') {
                  classCoverages.set(name, Math.round(parseFloat(pct) * 100) / 100);
                }
              });
            }
          }
        } catch {}
      }
    } catch {}
  }

  if (capturedOutput) {
    const tableIndex = capturedOutput.search(/=== Apex Code Coverage|Apex Code Coverage/i);
    const searchSection = tableIndex !== -1 ? capturedOutput.slice(tableIndex) : capturedOutput;
    const lineRegex = /(?:^|[|]\s*|\b)([A-Za-z0-9_]+?)(?:\.cls)?(?:\s*[|]\s*|\s{2,}|\s*:\s*)(\d+(?:\.\d+)?)\s*%/gm;
    let match;
    while ((match = lineRegex.exec(searchSection)) !== null) {
      const className = match[1];
      const percent = parseFloat(match[2]);
      if (!classCoverages.has(className) && className !== 'NAME' && className !== 'PERCENT') {
        classCoverages.set(className, Math.round(percent * 100) / 100);
      }
    }
  }

  return classCoverages;
}

/**
 * Executes sf aer apex run test and streams output to terminal while collecting coverage results.
 * @param {string} commandString - Formatted CLI command
 * @param {string} outputDir - Directory to store coverage result files
 * @returns {Promise<{ passed: boolean, classCoverages: Map<string, number> }>}
 */
async function executeAerApexRunTests(commandString, outputDir = '') {
  if (!commandString) return { passed: true, classCoverages: new Map() };

  try {
    const result = await new Promise((resolve) => {
      const childProcess = spawn(commandString, {
        shell: true,
        env: { ...process.env, NODE_NO_WARNINGS: '1' }
      });

      let capturedOutput = '';

      childProcess.stdout?.on('data', chunk => {
        process.stdout.write(chunk);
        capturedOutput += chunk.toString();
      });

      childProcess.stderr?.on('data', chunk => {
        process.stderr.write(chunk);
        capturedOutput += chunk.toString();
      });

      childProcess.on('close', exitCode => {
        const hasFailureText = /(?:[1-9]\d*\s+failed|\bfailed:\s*[1-9]\d*|Warning:\s*aer exited with non-zero status|failures?:\s*[1-9]\d*)/i.test(capturedOutput);
        const classCoverages = parseCoverageResults(outputDir, capturedOutput);

        if (exitCode !== 0 || hasFailureText) {
          resolve({ passed: false, classCoverages });
        } else {
          resolve({ passed: true, classCoverages });
        }
      });

      childProcess.on('error', () => {
        resolve({ passed: false, classCoverages: new Map() });
      });
    });

    return result;
  } catch {
    return { passed: false, classCoverages: new Map() };
  }
}

/**
 * Main execution flow for pre-commit Apex test runner.
 */
async function main() {
  const activeConfig = loadConfiguration();
  const rawSimilarity = getConfigValue(activeConfig, 'testClassNameSimilarity', 'aer');
  const similarityThreshold = rawSimilarity !== null && rawSimilarity !== undefined
      ? rawSimilarity
      : (getConfigValue(activeConfig, 'testClassNameSimilarity') ?? 0.35);

  const rawCoverageThreshold = getConfigValue(activeConfig, 'codeCoverageThreshold', 'aer')
      ?? getConfigValue(activeConfig, 'coverageThreshold', 'aer')
      ?? getConfigValue(activeConfig, 'codeCoverageThreshold')
      ?? getConfigValue(activeConfig, 'coverageThreshold');
  const coverageThreshold = typeof rawCoverageThreshold === 'number' ? rawCoverageThreshold : null;

  const rawIgnoredPatterns = getConfigValue(activeConfig, 'ignoreClassContaining', 'sfMutation');
  const ignoredPatterns = Array.isArray(rawIgnoredPatterns) ? rawIgnoredPatterns : [];

  const { normalClasses, testClasses, ignoredClasses } = getModifiedClasses('pre-commit', ignoredPatterns);

  if (ignoredClasses.length > 0) {
    ignoredClasses.forEach(cls => {
      console.info(color(`ℹ️ Skipping pre-commit tests for ${cls.name}: matches configured ignore pattern list [${ignoredPatterns.join(', ')}].`, 'yellow'));
    });
  }

  const selectedTests = collectPrecommitTests(normalClasses, testClasses, similarityThreshold);

  if (selectedTests.length === 0) {
    console.info(color(`ℹ️ Skipping pre-commit Apex tests: No matching Apex test classes found for staged changes.`, 'yellow'));
    return;
  }

  const packageDir = getPackageDirectory(normalClasses[0]?.filePath || testClasses[0]?.filePath || 'force-app/main');
  const { permList, psgList } = resolvePermissionSetsAndGroups(activeConfig, packageDir);

  const tempCoverageDir = path.join('.husky', '.aer-coverage-temp');
  fs.mkdirSync(tempCoverageDir, { recursive: true });

  const sfAerCommand = buildAerApexRunTestCommand(selectedTests, tempCoverageDir);
  const directAerCommand = buildDirectAerTestCommand(selectedTests, packageDir, permList, psgList);

  console.info(color(`\n🚀 [pre-commit] Running Apex unit tests via aer for ${selectedTests.length} test class(es)...`, 'brightCyan'));
  console.info(color(`📋 Test classes: ${selectedTests.join(', ')}`, 'cyan'));
  console.info(color(`  ► SF Command:  ${sfAerCommand}`, 'cyan'));
  console.info(color(`  ► AER Direct:  ${directAerCommand}\n`, 'cyan'));

  try {
    const { passed: isTestsPassed, classCoverages } = await executeAerApexRunTests(sfAerCommand, tempCoverageDir);

    if (!isTestsPassed) {
      console.error(color(`\n🔍 Diagnostic Commands for Manual Debugging:`, 'yellow'));
      console.error(color(`  ► SF Command:  ${sfAerCommand}`, 'cyan'));
      console.error(color(`  ► AER Direct:  ${directAerCommand}\n`, 'cyan'));
      console.error(color(`❌ REJECTED: Pre-commit Apex tests failed. Please fix failing tests before committing.`, 'brightRed'));
      process.exit(1);
    }

    const targetClasses = normalClasses.map(c => c.name);

    if (targetClasses.length > 0) {
      console.info(color(`\n📊 Apex Code Coverage Summary:`, 'brightCyan'));
      let isCoverageRejected = false;

      targetClasses.forEach(className => {
        const coveragePct = classCoverages.get(className) ?? 0;
        const thresholdText = coverageThreshold !== null && coverageThreshold > 0 ? ` (threshold: ${coverageThreshold}%)` : '';

        if (coverageThreshold !== null && coverageThreshold > 0 && coveragePct < coverageThreshold) {
          console.error(color(`  🔹 ${className.padEnd(30)} ${coveragePct}%${thresholdText} [BELOW THRESHOLD]`, 'brightRed'));
          isCoverageRejected = true;
        } else {
          console.info(color(`  🔹 ${className.padEnd(30)} ${coveragePct}%${thresholdText}`, 'brightGreen'));
        }
      });

      if (isCoverageRejected) {
        console.error(color(`\n❌ REJECTED: Code coverage for one or more modified classes is below required threshold (${coverageThreshold}%).`, 'brightRed'));
        process.exit(1);
      }
    }

    console.info(color(`\n✅ Pre-commit Apex tests and code coverage checks passed successfully.`, 'brightGreen'));
  } finally {
    try {
      if (fs.existsSync(tempCoverageDir)) {
        fs.rmSync(tempCoverageDir, { recursive: true, force: true });
      }
    } catch {}
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  collectPrecommitTests,
  resolvePermissionSetsAndGroups,
  buildDirectAerTestCommand,
  buildAerApexRunTestCommand,
  parseCoverageResults,
  executeAerApexRunTests
};

