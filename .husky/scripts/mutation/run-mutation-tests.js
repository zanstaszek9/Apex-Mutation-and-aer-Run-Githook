const { execSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { findMatchingTests, tokenizeName, calculateSimilarityScore } = require('../utils/find-matching-tests');
const { color } = require('../utils/colorPrint');

process.env.NODE_NO_WARNINGS = '1';

/**
 * Standard default configuration fallback schema.
 * All project overrides should reside in .husky/configs/mutation.config.json
 * and private developer overrides in .husky/configs/mutation.local.json.
 */
const DEFAULT_CONFIG = {
  useAer: true,
  maxNonAerClasses: 10,
  testClassNameSimilarity: 0.35,
  ignoreClassContaining: [
    'Handler',
    'Helper',
    'Constants',
    'Utils'
  ],
  aer: {
    alias: 'aer-githook',
    assignPerms: ['*'],
    assignPsg: ['*'],
    features: [],
    defaultNamespace: '',
    enforceGovernorLimits: false,
    allExceptions: false,
    watch: false,
    wiremock: [],
    wiremockDir: [],
    addr: '',
    db: '',
    aerOtherFlags: ''
  },
  sfMutation: {
    threshold: 40,
    targetOrg: '',
    apiVersion: '',
    configFile: null,
    skipPatterns: [
      'System\\.debug',
      'Test\\.startTest',
      'Test\\.stopTest'
    ],
    includeMutators: [],
    excludeMutators: [],
    includeTestMethods: [],
    excludeTestMethods: [],
    mutationGrouping: true,
    dryRun: false,
    testSuites: []
  }
};

let spawnedAerProcess = null;
let aerServerStartTime = 0;
let currentAerPackageDirectory = '';
let lastAerServerCommandString = '';

let cachedStdin = null;

/**
 * Safely reads STDIN content without blocking interactive terminal sessions or test runs.
 * Returns empty string immediately when executed in an interactive TTY shell or test runner.
 * Caches content in memory to allow multiple reads during pre-push diff operations.
 * @param {string|null} testOverride - Optional override for testing
 * @returns {string} Trimmed STDIN string or empty string
 */
function readStdinIfAvailable(testOverride = null) {
  if (testOverride !== null) return testOverride;
  if (cachedStdin !== null) return cachedStdin;
  if (process.stdin.isTTY || process.env.NODE_TEST_CONTEXT) {
    cachedStdin = '';
    return '';
  }
  try {
    const stat = fs.fstatSync(0);
    if (stat.isCharacterDevice()) {
      cachedStdin = '';
      return '';
    }
    cachedStdin = fs.readFileSync(0, 'utf-8').trim();
    return cachedStdin;
  } catch {
    cachedStdin = '';
    return '';
  }
}

/**
 * Loads and merges base and local mutation configuration files.
 * @param {string} configDirPath - Optional custom path to configs directory
 * @returns {Object} Deeply merged configuration object
 */
function loadConfiguration(configDirPath = path.join(__dirname, '..', '..', 'configs')) {
  const baseConfigPath = path.join(configDirPath, 'mutation.config.json');
  const localConfigPath = path.join(configDirPath, 'mutation.local.json');

  let baseConfig = {};
  let localConfig = {};

  if (fs.existsSync(baseConfigPath)) {
    try {
      baseConfig = JSON.parse(fs.readFileSync(baseConfigPath, 'utf-8'));
    } catch (err) {
      console.warn(color(`⚠️ Could not parse base config (${baseConfigPath}): ${err.message}`, 'yellow'));
    }
  }

  if (fs.existsSync(localConfigPath)) {
    try {
      localConfig = JSON.parse(fs.readFileSync(localConfigPath, 'utf-8'));
    } catch (err) {
      console.warn(color(`⚠️ Could not parse local config (${localConfigPath}): ${err.message}`, 'yellow'));
    }
  }

  return {
    ...DEFAULT_CONFIG,
    ...baseConfig,
    ...localConfig,
    aer: {
      ...DEFAULT_CONFIG.aer,
      ...(baseConfig.aer || {}),
      ...(localConfig.aer || {})
    },
    sfMutation: {
      ...DEFAULT_CONFIG.sfMutation,
      ...(baseConfig.sfMutation || {}),
      ...(localConfig.sfMutation || {})
    }
  };
}

/**
 * Helper to retrieve configuration values with section lookup and empty fallbacks.
 * @param {Object} config - Configuration object
/**
 * Helper to retrieve configuration values with optional section lookup.
 * Returns the configured value (including empty string, 0, false, empty array).
 * Returns null if the key does not exist or has no assigned value (undefined / null).
 * @param {Object} config - Configuration object
 * @param {string} key - Property key name
 * @param {string|null} sectionKey - Optional nested section key ('aer' | 'sfMutation')
 * @returns {*} Resolved value or null
 */
function getConfigValue(config, key, sectionKey = null) {
  if (!config || typeof config !== 'object') return null;

  let resolvedValue;

  if (sectionKey && config[sectionKey] && config[sectionKey][key] !== undefined) {
    resolvedValue = config[sectionKey][key];
  }

  if (resolvedValue === undefined && config[key] !== undefined) {
    resolvedValue = config[key];
  }

  if (resolvedValue === undefined || resolvedValue === null) {
    return null;
  }

  return resolvedValue;
}

/**
 * Recursively scans a package directory for Salesforce metadata files matching a specific suffix.
 * @param {string} searchDir - Package root directory to scan
 * @param {string} suffix - Metadata file suffix (e.g. '.permissionset-meta.xml')
 * @returns {string[]} Discovered metadata API names without suffix
 */
function findMetadataNamesBySuffix(searchDir, suffix) {
  const discoveredNames = [];
  if (!searchDir || !fs.existsSync(searchDir)) return discoveredNames;

  function scan(dir) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scan(fullPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(suffix.toLowerCase())) {
        const nameWithoutSuffix = entry.name.slice(0, entry.name.length - suffix.length);
        discoveredNames.push(nameWithoutSuffix);
      }
    }
  }

  scan(searchDir);
  return discoveredNames;
}

/**
 * Constructs CLI arguments array for aer server execution.
 * @param {Object} config - Configuration object
 * @param {string} targetPackageDirectory - Relative package directory (e.g. force-app/main)
 * @returns {string[]} Argument list for spawn
 */
function buildAerServerArguments(config, targetPackageDirectory) {
  const args = ['server', targetPackageDirectory];

  const rawPerms = getConfigValue(config, 'assignPerms', 'aer');
  if (rawPerms) {
    let permList = Array.isArray(rawPerms) ? rawPerms : [rawPerms];
    if (permList.length === 1 && permList[0] === '*') {
      permList = findMetadataNamesBySuffix(targetPackageDirectory, '.permissionset-meta.xml');
    }
    permList.forEach(perm => args.push('--assign-perms', perm));
  }

  const rawPsg = getConfigValue(config, 'assignPsg', 'aer');
  if (rawPsg) {
    let psgList = Array.isArray(rawPsg) ? rawPsg : [rawPsg];
    if (psgList.length === 1 && psgList[0] === '*') {
      psgList = findMetadataNamesBySuffix(targetPackageDirectory, '.permissionsetgroup-meta.xml');
    }
    psgList.forEach(group => args.push('--assign-psg', group));
  }

  const enabledFeatures = getConfigValue(config, 'features', 'aer');
  if (Array.isArray(enabledFeatures) && enabledFeatures.length > 0) {
    enabledFeatures.forEach(feature => args.push('--feature', feature));
  }

  const defaultNamespace = getConfigValue(config, 'defaultNamespace', 'aer');
  if (defaultNamespace) args.push('--default-namespace', defaultNamespace);

  if (getConfigValue(config, 'enforceGovernorLimits', 'aer')) args.push('--enforce-governor-limits');
  if (getConfigValue(config, 'allExceptions', 'aer')) args.push('--all-exceptions');
  if (getConfigValue(config, 'watch', 'aer')) args.push('--watch');

  const wiremockStubs = getConfigValue(config, 'wiremock', 'aer');
  if (Array.isArray(wiremockStubs) && wiremockStubs.length > 0) {
    wiremockStubs.forEach(stub => args.push('--wiremock', stub));
  }

  const wiremockDirectories = getConfigValue(config, 'wiremockDir', 'aer');
  if (Array.isArray(wiremockDirectories) && wiremockDirectories.length > 0) {
    wiremockDirectories.forEach(dir => args.push('--wiremock-dir', dir));
  }

  const bindAddress = getConfigValue(config, 'addr', 'aer');
  if (bindAddress) args.push('--addr', bindAddress);

  const databasePath = getConfigValue(config, 'db', 'aer');
  if (databasePath) args.push('--db', databasePath);

  const additionalFlags = getConfigValue(config, 'aerOtherFlags', 'aer');
  if (additionalFlags) {
    args.push(...String(additionalFlags).split(/\s+/).filter(Boolean));
  }

  return args;
}

/**
 * Builds optional CLI flag string for sf apex mutation test run.
 * @param {Object} config - Configuration object
 * @returns {string} Formatted CLI flags
 */
function buildSfMutationFlags(config) {
  const flags = [];

  if (getConfigValue(config, 'mutationGrouping', 'sfMutation')) flags.push('--mutation-grouping');
  if (getConfigValue(config, 'dryRun', 'sfMutation')) flags.push('--dry-run');

  const testSuites = getConfigValue(config, 'testSuites', 'sfMutation');
  if (Array.isArray(testSuites) && testSuites.length > 0) {
    flags.push(`--test-suite ${testSuites.join(' ')}`);
  }

  const customConfigFile = getConfigValue(config, 'configFile', 'sfMutation');
  if (customConfigFile) flags.push(`--config-file "${customConfigFile}"`);

  const includeMutators = getConfigValue(config, 'includeMutators', 'sfMutation');
  if (Array.isArray(includeMutators) && includeMutators.length > 0) {
    flags.push(`--include-mutators ${includeMutators.join(' ')}`);
  }

  const excludeMutators = getConfigValue(config, 'excludeMutators', 'sfMutation');
  if (Array.isArray(excludeMutators) && excludeMutators.length > 0) {
    flags.push(`--exclude-mutators ${excludeMutators.join(' ')}`);
  }

  const includeTestMethods = getConfigValue(config, 'includeTestMethods', 'sfMutation');
  if (Array.isArray(includeTestMethods) && includeTestMethods.length > 0) {
    flags.push(`--include-test-methods ${includeTestMethods.join(' ')}`);
  }

  const excludeTestMethods = getConfigValue(config, 'excludeTestMethods', 'sfMutation');
  if (Array.isArray(excludeTestMethods) && excludeTestMethods.length > 0) {
    flags.push(`--exclude-test-methods ${excludeTestMethods.join(' ')}`);
  }

  const skipPatterns = getConfigValue(config, 'skipPatterns', 'sfMutation');
  if (Array.isArray(skipPatterns) && skipPatterns.length > 0) {
    flags.push(`-s ${skipPatterns.map(pattern => `"${pattern}"`).join(' ')}`);
  }

  const apiVersion = getConfigValue(config, 'apiVersion', 'sfMutation');
  if (apiVersion) flags.push(`--api-version ${apiVersion}`);

  return flags.join(' ');
}

/**
 * Resolves the base Git reference for pre-push diff comparisons.
 * Prioritizes @{u}, then tests all available remote tracking branches to pick
 * the closest ancestor (smallest commit distance), falling back to HEAD~1.
 * @returns {string} Git reference SHA or branch identifier
 */
function getPrePushBaseRef() {
  try {
    execSync('git rev-parse --verify @{u}', { stdio: 'ignore' });
    return '@{u}';
  } catch {}

  let candidateBranches = [];
  try {
    const remoteBranches = execSync('git branch -r --no-color', { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] })
      .split(/[\r\n]+/)
      .map(b => b.trim().replace(/^origin\/HEAD -> /, ''))
      .filter(b => b && !b.includes('->'));
    candidateBranches.push(...remoteBranches);
  } catch {}

  candidateBranches.push('origin/main', 'origin/master', 'main', 'master');
  const uniqueCandidates = [...new Set(candidateBranches)];

  let bestMergeBase = null;
  let bestCommitDistance = Infinity;

  for (const branch of uniqueCandidates) {
    try {
      const mergeBase = execSync(`git merge-base "${branch}" HEAD`, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
      if (mergeBase) {
        const distanceStr = execSync(`git rev-list --count "${mergeBase}..HEAD"`, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
        const distance = parseInt(distanceStr, 10);
        if (!isNaN(distance) && distance < bestCommitDistance) {
          bestCommitDistance = distance;
          bestMergeBase = mergeBase;
        }
      }
    } catch {}
  }

  if (bestMergeBase) {
    return bestMergeBase;
  }

  return 'HEAD~1';
}

/**
 * Builds resilient pre-push git diff command string with fallbacks for unconfigured upstream branches.
 * @param {string} extraFlags - Extra diff flags (e.g. '--unified=0')
 * @param {string} filePath - Optional target file path
 * @returns {string} Executable git diff command
 */
function getPrePushDiffCommand(extraFlags = '', filePath = '', stdinOverride = null, unpushedResolver = null) {
  const stdinContent = stdinOverride !== null ? stdinOverride : readStdinIfAvailable();
  const fileArg = filePath ? `-- "${filePath}"` : '';
  const flagStr = extraFlags ? `${extraFlags} ` : '--name-only ';

  if (stdinContent) {
    const firstLine = stdinContent.split('\n')[0] || '';
    const [, localSha, , remoteSha] = firstLine.trim().split(/\s+/);

    if (remoteSha && !/^0+$/.test(remoteSha)) {
      return `git diff ${flagStr}--diff-filter=ACM "${remoteSha}".."${localSha || 'HEAD'}" ${fileArg}`.trim();
    }

    if (localSha && !/^0+$/.test(localSha)) {
      try {
        const unpushed = typeof unpushedResolver === 'function'
          ? unpushedResolver(localSha)
          : execSync(`git rev-list "${localSha}" --not --remotes=origin`, {
              encoding: 'utf-8',
              stdio: ['pipe', 'pipe', 'pipe']
            }).trim().split(/[\r\n]+/).filter(Boolean);

        if (Array.isArray(unpushed) && unpushed.length > 0) {
          const oldestNewCommit = unpushed[unpushed.length - 1];
          return `git diff ${flagStr}--diff-filter=ACM "${oldestNewCommit}~1".."${localSha}" ${fileArg}`.trim();
        }
      } catch {}
    }

    const baseRef = getPrePushBaseRef();
    return `git diff ${flagStr}--diff-filter=ACM "${baseRef}".."${localSha || 'HEAD'}" ${fileArg}`.trim();
  }

  const baseRef = getPrePushBaseRef();
  return `git diff ${flagStr}--diff-filter=ACM "${baseRef}"..HEAD ${fileArg}`.trim();
}

/**
 * Gets list of modified files from git diff according to pre-commit or pre-push mode.
 * @param {string} mode - 'pre-commit' or 'pre-push'
 * @returns {string[]} Relative file paths
 */
function getChangedFiles(mode) {
  let diffCommand = 'git diff --cached --name-only --diff-filter=ACM';
  if (mode === 'pre-push') {
    diffCommand = getPrePushDiffCommand();
  }

  try {
    const rawOutput = execSync(diffCommand, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] });
    return rawOutput
      .trim()
      .split(/[\r\n]+/)
      .map(filePath => filePath.trim().replace(/^"|"$/g, ''))
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Resolves the Salesforce package directory (2 levels above 'classes/') for modular SFDX projects.
 * @param {string} filePath - Path to class file
 * @returns {string} Package directory (e.g. force-app/main)
 */
function getPackageDirectory(filePath) {
  const normalizedPath = filePath.replace(/\\/g, '/');
  const pathParts = normalizedPath.split('/');
  const classesIndex = pathParts.findIndex(part => part.toLowerCase() === 'classes');
  if (classesIndex >= 2) {
    return pathParts.slice(0, classesIndex - 1).join('/');
  }
  return 'force-app/main';
}

/**
 * Parses changed line ranges from git diff --unified=0 for diff-based mutation testing (-l flag).
 * @param {string} mode - 'pre-commit' or 'pre-push'
 * @param {string} filePath - Path to Apex class
 * @returns {string[]} Line range strings (e.g. ['12-15', '42'])
 */
function getChangedLineRanges(mode, filePath) {
  let diffCommand = `git diff --unified=0 --cached -- "${filePath}"`;
  if (mode === 'pre-push') {
    diffCommand = getPrePushDiffCommand('--unified=0', filePath);
  }

  try {
    const diffOutput = execSync(diffCommand, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] });
    const ranges = [];
    const hunkRegex = /^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,(\d+))?\s+@@/gm;
    let match;

    while ((match = hunkRegex.exec(diffOutput)) !== null) {
      const startLine = parseInt(match[1], 10);
      const lineCount = match[2] !== undefined ? parseInt(match[2], 10) : 1;
      if (lineCount > 0) {
        const endLine = startLine + lineCount - 1;
        ranges.push(startLine === endLine ? `${startLine}` : `${startLine}-${endLine}`);
      }
    }
    return ranges;
  } catch {
    return [];
  }
}

/**
 * Safely stops only the script-spawned AER server process by PID.
 */
function stopAerServerProcess() {
  if (!spawnedAerProcess || !spawnedAerProcess.pid) return;
  try {
    process.kill(spawnedAerProcess.pid, 0);
    if (process.platform === 'win32') {
      execSync(`taskkill /F /PID ${spawnedAerProcess.pid}`, { stdio: 'ignore' });
    } else {
      spawnedAerProcess.kill('SIGKILL');
    }
  } catch {}
  spawnedAerProcess = null;
  aerServerStartTime = 0;
  currentAerPackageDirectory = '';
}

async function aerAuthorize(aerCmdArgs) {
  const authEndpointUrl = 'http://127.0.0.1:8080/services/oauth2/authorize?response_type=code&client_id=test&redirect_uri=http://localhost/callback';
  let aerErrorOutput = '';
  spawnedAerProcess = spawn('aer', aerCmdArgs, {detached: true});

  if (spawnedAerProcess.stderr) {
    spawnedAerProcess.stderr.on('data', chunk => {
      aerErrorOutput += chunk.toString();
    });
  }
  if (spawnedAerProcess.stdout) {
    spawnedAerProcess.stdout.on('data', chunk => {
      aerErrorOutput += chunk.toString();
    });
  }
  spawnedAerProcess.unref();

  let authResponse = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 500));
    try {
      authResponse = await fetch(authEndpointUrl, {redirect: 'manual'});
      if (authResponse && (authResponse.status === 200 || authResponse.status === 302)) break;
    } catch {
    }
  }
  return {aerErrorOutput, authResponse};
}

async function aerGetAccessToken(authResponse) {
  const htmlContent = await authResponse.text();
  const codeStartIndex = htmlContent.indexOf('00D');
  let tokenData = null;
  if (codeStartIndex !== -1) {
    const codeEndIndex = htmlContent.indexOf('">', codeStartIndex);
    const authCode = (codeEndIndex !== -1 ? htmlContent.substring(codeStartIndex, codeEndIndex) : htmlContent.substring(codeStartIndex)).replace(/%21/g, '!');

    const tokenResponse = await fetch('http://127.0.0.1:8080/services/oauth2/token', {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        client_id: 'test',
        client_secret: 'test',
        redirect_uri: 'http://localhost/callback'
      })
    });
    tokenData = await tokenResponse.json();
  }
  return tokenData;
}

/**
 * Ensures AER server is running for the exact target package directory and performs OAuth token login.
 * Reuses the active running server instance if already initialized for the same package directory.
 * Automated retry is performed if server launch fails.
 * @param {string} targetPackageDirectory - Relative path to package directory
 * @param {Object} config - Active configuration
 * @returns {Promise<boolean>} True if server is running and authenticated for target package
 */
async function ensureAerServerRunning(targetPackageDirectory, config) {
  const isAerEnabled = getConfigValue(config, 'useAer');
  if (!isAerEnabled) return true;

  const aerOrgAlias = getConfigValue(config, 'alias', 'aer');
  const isServerRunning = Boolean(spawnedAerProcess && currentAerPackageDirectory === targetPackageDirectory);
  if (isServerRunning) {
    return true;
  }

  if (spawnedAerProcess) {
    console.info(color(`🔄 Switching AER server for package: ${targetPackageDirectory} (previous: ${currentAerPackageDirectory || 'none'})...`, 'yellow'));
    stopAerServerProcess();
    await new Promise(resolve => setTimeout(resolve, 500));
  }

  console.info(color(`ℹ️ Starting AER server for: ${targetPackageDirectory} with alias: ${aerOrgAlias}. Authenticating...`, 'cyan'));

  const aerCmdArgs = buildAerServerArguments(config, targetPackageDirectory);
  lastAerServerCommandString = `aer ${aerCmdArgs.join(' ')}`;


  for (let serverAttempt = 1; serverAttempt <= 2; serverAttempt++) {
    let {aerErrorOutput, authResponse} = await aerAuthorize(aerCmdArgs);

    if (authResponse) {
      try {
        const tokenData = await aerGetAccessToken(authResponse);

        if (tokenData && tokenData.access_token) {
          execSync(`sf org login access-token --instance-url http://127.0.0.1:8080 --alias ${aerOrgAlias} --no-prompt`, {
            env: { ...process.env, SF_ACCESS_TOKEN: tokenData.access_token },
            stdio: 'ignore'
          });
        }

      } catch (err) {
        console.warn(color(`⚠️ OAuth authentication warning: ${err.message}`, 'yellow'));
      }

      aerServerStartTime = performance.now();
      currentAerPackageDirectory = targetPackageDirectory;
      return true;
    }

    stopAerServerProcess();

    if (serverAttempt < 2) {
      console.warn(color(`⚠️ AER server launch attempt ${serverAttempt} failed. Retrying in 1 second...`, 'yellow'));
      await new Promise(resolve => setTimeout(resolve, 1000));
    } else {
      console.error(color(`❌ Failed to start AER server on port 8080 for package: ${targetPackageDirectory}`, 'brightRed'));
      if (aerErrorOutput.trim()) {
        console.error(color(`\n--- AER Server Output/Errors ---\n${aerErrorOutput.trim()}\n--------------------------------\n`, 'yellow'));
      } else {
        console.error(color(`  ► Command: ${lastAerServerCommandString}\n`, 'cyan'));
      }
    }
  }

  return false;
}

/**
 * Checks if a class name contains any ignored keyword/substring (case-insensitive equivalent of .contains()).
 * @param {string} className - Apex class name
 * @param {string[]} ignoredPatterns - List of substrings to ignore
 * @returns {boolean} True if class name contains any ignored pattern
 */
function isIgnoredClass(className, ignoredPatterns = []) {
  if (!className || typeof className !== 'string') return false;
  if (!Array.isArray(ignoredPatterns) || ignoredPatterns.length === 0) return false;
  const lowerName = className.toLowerCase();
  return ignoredPatterns.some(pattern => {
    if (!pattern || typeof pattern !== 'string') return false;
    const trimmedPattern = pattern.trim().toLowerCase();
    return trimmedPattern.length > 0 && lowerName.includes(trimmedPattern);
  });
}

/**
 * Categorizes changed files into normal Apex classes, test Apex classes, and ignored classes.
 * @param {string} mode - Git execution mode ('pre-commit' | 'pre-push')
 * @param {string[]} ignoredPatterns - Patterns/substrings of class names to ignore from mutation testing
 * @param {string[]|null} explicitFileList - Optional explicit list of file paths (bypasses git diff if provided)
 * @returns {{normalClasses: Array, testClasses: Array, ignoredClasses: Array}} Categorized Apex classes
 */
function getModifiedClasses(mode, ignoredPatterns = [], explicitFileList = null) {
  const modifiedFilePaths = Array.isArray(explicitFileList) ? explicitFileList : getChangedFiles(mode);
  const normalClasses = [];
  const testClasses = [];
  const ignoredClasses = [];

  modifiedFilePaths.forEach(filePath => {
    if (!filePath.toLowerCase().endsWith('.cls')) return;
    const classBaseName = path.basename(filePath, '.cls');
    const packageDirectory = getPackageDirectory(filePath);

    const startsOrEndsWithTestOrTstRegex = /(?:^|_)?(test|tst)(?:_|$)/i;
    if (startsOrEndsWithTestOrTstRegex.test(classBaseName)) {
      testClasses.push({ filePath, name: classBaseName, packageDirectory });
    } else if (isIgnoredClass(classBaseName, ignoredPatterns)) {
      ignoredClasses.push({ filePath, name: classBaseName, packageDirectory });
    } else {
      normalClasses.push({ filePath, name: classBaseName, packageDirectory });
    }
  });

  return { normalClasses, testClasses, ignoredClasses };
}

/**
 * Evaluates whether mutation testing should be skipped (e.g. no classes modified or non-AER limit exceeded).
 * @param {Array} normalClasses - Modified non-test Apex classes
 * @param {boolean} isAer - True if AER mode is enabled
 * @param {number} maxLimit - Max non-AER classes limit before skipping
 * @param {string} gitMode - 'pre-commit' or 'pre-push'
 * @returns {boolean} True if mutation testing should be skipped
 */
function shouldSkipMutationTesting(normalClasses, isAer = true, maxLimit = 10, gitMode = 'pre-commit') {
  if (normalClasses.length === 0) {
    console.info(color(`ℹ️ Skipping Apex Mutation Testing: No non-test Apex class (.cls) modified in this ${gitMode}.`, 'yellow'));
    return true;
  }

  if (!isAer && normalClasses.length > maxLimit) {
    console.warn(color(`⚠️ WARNING: Skipping Apex Mutation Testing: ${normalClasses.length} modified Apex class(es) exceeds the non-AER limit of ${maxLimit}. Enable AER mode or reduce changed classes.`, 'yellow'));
    return true;
  }

  return false;
}

/**
 * Resolves test class names to pass via -t flags for a target Apex class.
 * First checks modified test classes in the commit/branch diff in memory without touching disk.
 * Falls back to full repository search only when no test classes exist in the diff.
 * @param {Object} targetClass - Target Apex class metadata
 * @param {Array} testClasses - Available changed test classes from git diff
 * @param {number} similarityThreshold - Minimum similarity threshold
 * @returns {string[]} Test class names to execute
 */
function resolveTestClassesForTarget(targetClass, testClasses = [], similarityThreshold) {
  const packageTestClasses = testClasses
    .filter(testClass => testClass.packageDirectory === targetClass.packageDirectory)
    .map(testClass => testClass.name);

  const availableTestNames = packageTestClasses.length > 0
    ? packageTestClasses
    : testClasses.map(testClass => testClass.name);

  if (availableTestNames.length > 0) {
    const lowerTarget = targetClass.name.toLowerCase();
    const exactPatterns = new Set([
      `test${lowerTarget}`,
      `tst${lowerTarget}`,
      `test_${lowerTarget}`,
      `tst_${lowerTarget}`,
      `${lowerTarget}test`,
      `${lowerTarget}tst`,
      `${lowerTarget}_test`,
      `${lowerTarget}_tst`
    ]);

    const exactMatches = availableTestNames.filter(name =>
      exactPatterns.has(name.toLowerCase())
    );

    if (exactMatches.length > 0) {
      return exactMatches;
    }

    const sourceTokens = tokenizeName(targetClass.name);
    const scored = availableTestNames.map(testName => {
      const targetTokens = tokenizeName(testName);
      const score = calculateSimilarityScore(sourceTokens, targetTokens, false);
      return { name: testName, score };
    }).filter(item => item.score >= similarityThreshold)
      .sort((a, b) => b.score - a.score);

    return scored.length > 0
      ? scored.map(item => item.name).slice(0, 3)
      : availableTestNames.slice(0, 3);
  }

  const autoDiscoveredMatches = findMatchingTests(
    targetClass.name,
    targetClass.filePath,
    targetClass.packageDirectory,
    3,
    similarityThreshold
  );

  return autoDiscoveredMatches.map(match => match.name);
}

/**
 * Spawns mutation testing process for a single target Apex class and verifies mutation score.
 * @param {Object} targetClass - Target Apex class metadata
 * @param {string[]} selectedTestNames - Test class names to execute
 * @param {string} mode - Git execution mode
 * @param {number} currentIndex - 1-based index of current class being executed
 * @param {number} totalClassesCount - Total count of classes to be executed
 * @param {Object} config - Active configuration
 * @returns {Promise<boolean>} True if mutation score failed threshold
 */
async function executeMutationTestForClass(targetClass, selectedTestNames, mode, currentIndex = 1, totalClassesCount = 1, config = DEFAULT_CONFIG, sessionReportFolder = null) {
  const isAerEnabled = getConfigValue(config, 'useAer');
  const aerOrgAlias = getConfigValue(config, 'alias', 'aer');
  const targetOrgAlias = getConfigValue(config, 'targetOrg', 'sfMutation') || (isAerEnabled ? aerOrgAlias : null);
  const mutationScoreThreshold = getConfigValue(config, 'threshold', 'sfMutation');

  const extraMutationFlags = buildSfMutationFlags(config);
  const targetOrgFlag = targetOrgAlias ? `-o "${targetOrgAlias}"` : '';

  const lineRanges = getChangedLineRanges(mode, targetClass.filePath);
  const lineFlags = lineRanges.length > 0 ? lineRanges.map(range => `-l ${range}`).join(' ') : '';
  const testClassFlags = selectedTestNames.map(testName => `-t ${testName}`).join(' ');

  const sessionFolder = sessionReportFolder || path.join('mutations', `mutation-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`);
  const reportFolderPath = path.join(sessionFolder, targetClass.name);
  fs.mkdirSync(reportFolderPath, { recursive: true });

  const sfCommandString = `sf apex mutation test run ${targetOrgFlag} -c ${targetClass.name} ${testClassFlags} ${lineFlags} ${extraMutationFlags} -r "${reportFolderPath}"`.replace(/\s+/g, ' ');

  console.info(color(`\n🚀 [${currentIndex}/${totalClassesCount}] Running mutation test for ${targetClass.name} (${isAerEnabled ? `AER: ${targetClass.packageDirectory}` : 'Standard Org'}) ${lineFlags ? `(lines: ${lineRanges.join(', ')})` : '(full class)'}...`, 'brightCyan'));

  const startTimeMs = performance.now();
  let capturedConsoleOutput = '';

  try {
    await new Promise((resolve, reject) => {
      const childProcess = spawn(sfCommandString, { shell: true, env: { ...process.env, NODE_NO_WARNINGS: '1' } });
      childProcess.stdout.on('data', chunk => {
        process.stdout.write(chunk);
        capturedConsoleOutput += chunk.toString();
      });
      childProcess.stderr.on('data', chunk => {
        process.stderr.write(chunk);
        capturedConsoleOutput += chunk.toString();
      });
      childProcess.on('close', exitCode => (exitCode === 0 ? resolve() : reject(new Error(`Exit code ${exitCode}`))));
    });

    const totalExecutionTimeSec = ((performance.now() - startTimeMs) / 1000).toFixed(2);
    console.info(color(`👽 Mutation testing for ${targetClass.name} ended in ${totalExecutionTimeSec} seconds`, 'brightGreen'));

    if (/Original tests failed/i.test(capturedConsoleOutput)) {
      console.error(color(`\n🔍 Diagnostic Commands for Manual Debugging:`, 'yellow'));
      if (isAerEnabled && lastAerServerCommandString) {
        console.error(color(`  ► AER Server:  ${lastAerServerCommandString}`, 'cyan'));
      }
      console.error(color(`  ► SF Mutation: ${sfCommandString}\n`, 'cyan'));
    }

    const scoreRegexMatch = capturedConsoleOutput.match(/Mutation score:\s*([\d.]+)%/i);
    if (scoreRegexMatch) {
      const calculatedScore = parseFloat(scoreRegexMatch[1]);
      if (calculatedScore < mutationScoreThreshold) {
        console.error(color(`❌ REJECTED: Mutation score for ${targetClass.name} (${calculatedScore}%) is below MUTATION_THRESHOLD (${mutationScoreThreshold}%).`, 'brightRed'));
        return true;
      }
    }
  } catch (err) {
    console.warn(color(`⚠️ WARNING: command apex mutations -c ${targetClass.name} lasted longer than server or failed.`, 'yellow'));
    console.error(color(`\n🔍 Diagnostic Commands for Manual Debugging:`, 'yellow'));
    if (isAerEnabled && lastAerServerCommandString) {
      console.error(color(`  ► AER Server:  ${lastAerServerCommandString}`, 'cyan'));
    }
    console.error(color(`  ► SF Mutation: ${sfCommandString}\n`, 'cyan'));
    const diagnosticLogPath = path.join(reportFolderPath, 'diagnostic.txt');
    fs.writeFileSync(diagnosticLogPath, `command apex mutations -c ${targetClass.name} lasted longer than server. mutations could not be finished\n\nAER Server: ${lastAerServerCommandString}\nSF Mutation: ${sfCommandString}`);
    return true;
  }

  return false;
}

/**
 * Main execution flow for Apex mutation testing git hooks.
 */
async function main() {
  const gitExecutionMode = process.argv[2] || 'pre-push';
  const activeConfig = loadConfiguration();
  const isAerEnabled = getConfigValue(activeConfig, 'useAer');
  const similarityThreshold = getConfigValue(activeConfig, 'testClassNameSimilarity', 'sfMutation');
  const maxNonAerLimit = getConfigValue(activeConfig, 'maxNonAerClasses') ?? getConfigValue(activeConfig, 'maxClassesToRunWithoutAer') ?? 10;
  const rawIgnoredPatterns = getConfigValue(activeConfig, 'ignoreClassContaining', 'sfMutation');
  const ignoredPatterns = Array.isArray(rawIgnoredPatterns) ? rawIgnoredPatterns : [];

  const { normalClasses, testClasses, ignoredClasses } = getModifiedClasses(gitExecutionMode, ignoredPatterns);

  if (ignoredClasses.length > 0) {
    ignoredClasses.forEach(cls => {
      console.info(color(`ℹ️ Skipping mutation testing for ${cls.name}: matches configured ignore pattern list [${ignoredPatterns.join(', ')}].`, 'yellow'));
    });
  }

  if (shouldSkipMutationTesting(normalClasses, isAerEnabled, maxNonAerLimit, gitExecutionMode)) {
    return;
  }

  const targetClassesWithTests = normalClasses.map(targetClass => {
    const selectedTestNames = resolveTestClassesForTarget(targetClass, testClasses, similarityThreshold);
    return { targetClass, selectedTestNames };
  }).filter(item => {
    if (item.selectedTestNames.length === 0) {
      console.info(color(`ℹ️ Skipping mutation testing for ${item.targetClass.name}: No matching Apex test class found in diff or repository (similarity < ${similarityThreshold}).`, 'yellow'));
      return false;
    }
    return true;
  });

  const totalClassesCount = targetClassesWithTests.length;

  if (totalClassesCount === 0) {
    console.info(color(`ℹ️ Skipping Apex Mutation Testing: No modified Apex class has associated test classes.`, 'yellow'));
    return;
  }

  const classNamesList = targetClassesWithTests.map(item => item.targetClass.name).join(', ');
  console.info(color(`\n👽 Initializing Apex Mutation Testing flow for ${totalClassesCount} class(es)...`, 'brightGreen'));
  console.info(color(`📋 Mutating: ${classNamesList}`, 'cyan'));

  const timestampString = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const sessionReportFolder = path.join('mutations', `mutation-${timestampString}`);

  let isAnyScoreRejected = false;

  try {
    for (let i = 0; i < totalClassesCount; i++) {
      const { targetClass, selectedTestNames } = targetClassesWithTests[i];
      const currentIndex = i + 1;

      const isServerReady = await ensureAerServerRunning(targetClass.packageDirectory, activeConfig);
      if (!isServerReady) {
        console.error(color(`❌ Skipping mutation testing for ${targetClass.name}: AER server failed to initialize for package ${targetClass.packageDirectory}.`, 'brightRed'));
        isAnyScoreRejected = true;
        continue;
      }

      const isFailed = await executeMutationTestForClass(
        targetClass,
        selectedTestNames,
        gitExecutionMode,
        currentIndex,
        totalClassesCount,
        activeConfig,
        sessionReportFolder
      );

      if (isFailed) {
        isAnyScoreRejected = true;
      }
    }
  } finally {
    stopAerServerProcess();
  }

  if (isAnyScoreRejected) {
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  DEFAULT_CONFIG,
  loadConfiguration,
  getConfigValue,
  getPackageDirectory,
  getChangedLineRanges,
  buildAerServerArguments,
  buildSfMutationFlags,
  shouldSkipMutationTesting,
  findMetadataNamesBySuffix,
  resolveTestClassesForTarget,
  getPrePushBaseRef,
  isIgnoredClass,
  getModifiedClasses,
  aerGetAccessToken,
  getPrePushDiffCommand
};
