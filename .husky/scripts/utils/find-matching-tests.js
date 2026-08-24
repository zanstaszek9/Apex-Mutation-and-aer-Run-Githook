const fs = require('fs');
const path = require('path');
const { color } = require('./colorPrint');

/**
 * Splits a camelCase/PascalCase string into lowercase tokens, filtering out common test keywords.
 * Example: 'AccountTriggerHandler' -> ['account', 'trigger', 'handler']
 *          'AccountTriggerHandlerTest' -> ['account', 'trigger', 'handler']
 * @param {string} name - Class or file name to tokenize
 * @returns {string[]} Filtered lowercase token list
 */
function tokenizeName(name) {
  if (!name || typeof name !== 'string') return [];
  const matchedTokens = name.match(/([A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|[0-9]+)/g) || [];
  return matchedTokens
    .map(token => token.toLowerCase())
    .filter(token => token !== 'test' && token !== 'tests' && token !== 'tst');
}

/**
 * Resolves the parent 'classes' directory scope for a given Apex class file.
 * Scans upward until reaching a directory named 'classes' or stopping at the package root.
 * @param {string} sourceFilePath - Path to target Apex class
 * @param {string} searchRootDirectory - Fallback search directory
 * @returns {string} Resolved directory path
 */
function resolveScopedFolder(sourceFilePath, searchRootDirectory = '.') {
  if (!sourceFilePath || !fs.existsSync(sourceFilePath)) {
    return searchRootDirectory;
  }

  const sourceDirectory = path.dirname(path.resolve(sourceFilePath));
  let currentDirectory = sourceDirectory;

  while (currentDirectory && path.basename(currentDirectory).toLowerCase() !== 'classes') {
    const parentDirectory = path.dirname(currentDirectory);
    if (parentDirectory === currentDirectory) break;
    currentDirectory = parentDirectory;
  }

  return currentDirectory && path.basename(currentDirectory).toLowerCase() === 'classes'
    ? currentDirectory
    : sourceDirectory;
}

/**
 * Computes Jaccard similarity score between two token lists with prefix and directory locality bonuses.
 * @param {string[]} sourceTokens - Tokens from Apex class under test
 * @param {string[]} targetTokens - Tokens from candidate test class
 * @param {boolean} isSameDirectory - True if candidate test class is in the same directory as source class
 * @returns {number} Similarity score rounded to 3 decimal places
 */
function calculateSimilarityScore(sourceTokens, targetTokens, isSameDirectory) {
  if (!sourceTokens.length || !targetTokens.length) return 0;

  const sharedTokens = sourceTokens.filter(token => targetTokens.includes(token));
  const uniqueTokensSet = new Set([...sourceTokens, ...targetTokens]);

  const baseJaccardScore = uniqueTokensSet.size > 0 ? sharedTokens.length / uniqueTokensSet.size : 0;
  let finalScore = baseJaccardScore;

  // Bonus +0.20 if primary token matches (e.g. AccountService vs AccountServiceTest)
  if (sourceTokens[0] === targetTokens[0]) {
    finalScore += 0.20;
  }

  // Bonus +0.15 if candidate resides in the exact same directory
  if (isSameDirectory) {
    finalScore += 0.15;
  }

  return Math.round(finalScore * 1000) / 1000;
}

/**
 * Discovers and ranks Apex test classes matching a target Apex class using Jaccard Similarity.
 * @param {string} targetClassName - Apex class name under test (e.g. 'AccountService')
 * @param {string} sourceFilePath - Optional path to target Apex class file
 * @param {string} searchRootDirectory - Search root directory or package directory
 * @param {number} maxResultsCount - Maximum number of matching test classes to return (default: 3)
 * @param {number} similarityThreshold - Minimum similarity score threshold (default: 0.35)
 * @returns {Array<{name: string, score: number, shared: number, path: string}>} Ranked list of matching test classes
 */
function findMatchingTests(
  targetClassName,
  sourceFilePath = '',
  searchRootDirectory = '.',
  maxResultsCount = 3,
  similarityThreshold = 0.35
) {
  if (!targetClassName || typeof targetClassName !== 'string') return [];

  const scopedSearchDirectory = resolveScopedFolder(sourceFilePath, searchRootDirectory);
  const sourceDirectory = sourceFilePath && fs.existsSync(sourceFilePath) ? path.dirname(path.resolve(sourceFilePath)) : null;

  const allClsFiles = [];

  function collectTestFilesRecursively(directoryPath) {
    let directoryEntries = [];
    try {
      directoryEntries = fs.readdirSync(directoryPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of directoryEntries) {
      const fullEntryPath = path.join(directoryPath, entry.name);
      if (entry.isDirectory()) {
        collectTestFilesRecursively(fullEntryPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.cls')) {
        allClsFiles.push({
          fullPath: fullEntryPath,
          baseName: path.basename(entry.name, '.cls'),
          directory: path.dirname(fullEntryPath)
        });
      }
    }
  }

  collectTestFilesRecursively(scopedSearchDirectory);

  const lowerTarget = targetClassName.toLowerCase();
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

  const exactMatches = allClsFiles.filter(candidate =>
    exactPatterns.has(candidate.baseName.toLowerCase())
  );

  if (exactMatches.length > 0) {
    if (sourceDirectory && exactMatches.length > 1) {
      exactMatches.sort((a, b) => (b.directory === sourceDirectory ? 1 : 0) - (a.directory === sourceDirectory ? 1 : 0));
    }
    return exactMatches.map(match => ({
      name: match.baseName,
      score: 1.0,
      shared: 1,
      path: match.fullPath
    }));
  }

  const sourceTokens = tokenizeName(targetClassName);
  if (sourceTokens.length === 0) return [];

  const candidateTestFiles = allClsFiles.filter(file => /(?:^|_)?(test|tst)(?:_|$)/i.test(file.baseName));

  const scoredResults = candidateTestFiles.map(candidate => {
    const targetTokens = tokenizeName(candidate.baseName);
    const isSameDir = Boolean(sourceDirectory && candidate.directory === sourceDirectory);
    const score = calculateSimilarityScore(sourceTokens, targetTokens, isSameDir);
    const sharedCount = sourceTokens.filter(token => targetTokens.includes(token)).length;

    return {
      name: candidate.baseName,
      score,
      shared: sharedCount,
      path: candidate.fullPath
    };
  });

  return scoredResults
    .filter(result => result.score >= similarityThreshold)
    .sort((a, b) => b.score - a.score || b.shared - a.shared)
    .slice(0, maxResultsCount);
}

if (require.main === module) {
  const cliArgs = process.argv.slice(2);
  const targetClassName = cliArgs[0];

  if (!targetClassName) {
    console.log(color('Usage: node find-matching-tests.js <ClassName> [sourceFilePath] [searchRootDir] [maxResults] [threshold]', 'yellow'));
    process.exit(1);
  }

  const sourceFilePath = cliArgs[1] || '';
  const searchRootDirectory = cliArgs[2] || '.';
  const maxResultsCount = parseInt(cliArgs[3] || '3', 10);
  const similarityThreshold = parseFloat(cliArgs[4] || '0.35');

  console.log(color(`🔍 Searching matching test classes for: ${targetClassName}...`, 'cyan'));
  const matches = findMatchingTests(targetClassName, sourceFilePath, searchRootDirectory, maxResultsCount, similarityThreshold);

  if (matches.length === 0) {
    console.log(color(`ℹ️ No matching test classes found with similarity >= ${similarityThreshold}`, 'yellow'));
  } else {
    matches.forEach((match, index) => {
      console.log(color(`  [${index + 1}] ${match.name} (score=${match.score}, sharedTokens=${match.shared})`, 'green'));
      console.log(color(`      Path: ${match.path}`, 'gray'));
    });
  }
}

module.exports = {
  findMatchingTests,
  tokenizeName,
  resolveScopedFolder,
  calculateSimilarityScore
};
