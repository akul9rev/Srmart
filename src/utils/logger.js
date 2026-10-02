/**
 * SRMART Production-Safe Logging & Diagnostics Utility (Zero-Cost / ₹0)
 * 
 * - Mutes noisy debug logs in production
 * - Automatically redacts passwords, tokens, API keys, and email identifiers
 * - Keeps an in-memory ring buffer (last 50 logs) for instant client-side diagnosis
 * - Exposes window.__SRMART_LOGS__ for troubleshooting in browser DevTools
 */

const IS_PROD = typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.PROD;
const MAX_LOG_HISTORY = 50;
const logHistory = [];

const SENSITIVE_KEYS = new Set([
  'password',
  'token',
  'access_token',
  'refresh_token',
  'authorization',
  'apikey',
  'secret',
  'service_role',
  'session',
]);

/**
 * Redact sensitive properties and email patterns from strings and objects
 */
function sanitize(item, depth = 0) {
  if (depth > 4) return '[Max Depth]';
  if (item === null || item === undefined) return item;

  if (typeof item === 'string') {
    // Redact email addresses to protect student PII
    let cleaned = item.replace(/([a-zA-Z0-9_\-.]+)@([a-zA-Z0-9_\-.]+)\.([a-zA-Z]{2,5})/gi, (match, user, domain, ext) => {
      const masked = user.length > 2 ? `${user[0]}***${user[user.length - 1]}` : '***';
      return `${masked}@${domain}.${ext}`;
    });
    // Redact bearer tokens or jwt-like strings
    cleaned = cleaned.replace(/Bearer\s+[A-Za-z0-9-_=]+\.[A-Za-z0-9-_=]+\.?[A-Za-z0-9-_.+/=]*/gi, 'Bearer [REDACTED_JWT]');
    return cleaned;
  }

  if (item instanceof Error) {
    return {
      name: item.name,
      message: sanitize(item.message, depth + 1),
      stack: IS_PROD ? undefined : item.stack,
    };
  }

  if (Array.isArray(item)) {
    return item.map((val) => sanitize(val, depth + 1));
  }

  if (typeof item === 'object') {
    const sanitizedObj = {};
    for (const [key, val] of Object.entries(item)) {
      if (SENSITIVE_KEYS.has(key.toLowerCase())) {
        sanitizedObj[key] = '[REDACTED]';
      } else {
        sanitizedObj[key] = sanitize(val, depth + 1);
      }
    }
    return sanitizedObj;
  }

  return item;
}

/**
 * Record entry into in-memory ring buffer
 */
function recordEntry(level, message, details) {
  try {
    const entry = {
      timestamp: new Date().toISOString(),
      level,
      message: typeof message === 'string' ? sanitize(message) : 'Object Log',
      details: details !== undefined ? sanitize(details) : undefined,
    };

    logHistory.push(entry);
    if (logHistory.length > MAX_LOG_HISTORY) {
      logHistory.shift();
    }
  } catch (e) {
    // Failsafe: never throw inside logger
  }
}

export const logger = {
  /**
   * Verbose debug logging — displayed in development, suppressed in production console
   */
  debug(message, ...args) {
    recordEntry('DEBUG', message, args.length > 0 ? args : undefined);
    if (!IS_PROD) {
      console.debug(`[DEBUG] ${message}`, ...args.map((a) => sanitize(a)));
    }
  },

  /**
   * Informational logs for milestone events (auth success, connection status)
   */
  info(message, ...args) {
    recordEntry('INFO', message, args.length > 0 ? args : undefined);
    console.info(`[INFO] ${message}`, ...args.map((a) => sanitize(a)));
  },

  /**
   * Warning logs for non-fatal conditions, fallback paths, or offline notices
   */
  warn(message, ...args) {
    recordEntry('WARN', message, args.length > 0 ? args : undefined);
    console.warn(`[WARN] ${message}`, ...args.map((a) => sanitize(a)));
  },

  /**
   * Error logs for operation failures, exceptions, or connection drops
   */
  error(message, ...args) {
    recordEntry('ERROR', message, args.length > 0 ? args : undefined);
    console.error(`[ERROR] ${message}`, ...args.map((a) => sanitize(a)));
  },

  /**
   * Retrieve in-memory diagnostic log history
   */
  getHistory() {
    return [...logHistory];
  },

  /**
   * Clear in-memory log history
   */
  clearHistory() {
    logHistory.length = 0;
  },
};

// Expose safe client-side diagnostics in browser window
if (typeof window !== 'undefined') {
  window.__SRMART_LOGS__ = {
    getLogs: () => logger.getHistory(),
    exportLogs: () => JSON.stringify(logger.getHistory(), null, 2),
    clearLogs: () => logger.clearHistory(),
  };
}
