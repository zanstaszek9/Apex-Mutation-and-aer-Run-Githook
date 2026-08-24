const COLOR_CODES = {
  reset: '\x1b[0m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
  gray: '\x1b[90m',
  brightRed: '\x1b[91m',
  brightGreen: '\x1b[92m',
  brightYellow: '\x1b[93m',
  brightBlue: '\x1b[94m',
  brightMagenta: '\x1b[95m',
  brightCyan: '\x1b[96m'
};

/**
 * Wraps text with ANSI color sequence for terminal display.
 * @param {string} text - Message text to format
 * @param {string} colorName - Color identifier key
 * @returns {string} Colored string with ANSI reset suffix
 */
function color(text, colorName) {
  const ansiCode = COLOR_CODES[colorName] || COLOR_CODES.reset;
  return `${ansiCode}${text}${COLOR_CODES.reset}`;
}

module.exports = { COLOR_CODES, color };
