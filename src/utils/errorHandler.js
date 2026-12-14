/**
 * SRMART Centralized User-Facing Error Handler & Normalization Utility
 * 
 * Maps any technical failure (PostgREST, Supabase, Network, Auth, Storage, DOM)
 * into a clean, simple, non-technical message for students.
 * 
 * Never exposes raw database errors, SQL syntax, status codes, or stack traces.
 */

import { logger } from './logger';

export const ERROR_CATEGORIES = {
  NETWORK: 'network',
  AUTH: 'auth',
  PERMISSION: 'permission',
  VALIDATION: 'validation',
  NOT_FOUND: 'not_found',
  UPLOAD: 'upload',
  DATABASE: 'database',
  REALTIME: 'realtime',
  UNKNOWN: 'unknown',
};

/**
 * Inspects any error value and extracts a clean, non-technical error object:
 * {
 *   title: string,
 *   message: string,
 *   userMessage: string,
 *   category: string,
 *   isNetwork: boolean
 * }
 */
function resolveNormalizedError(error, context = 'general') {
  // If no error provided
  if (!error) {
    return {
      title: 'Notice',
      message: 'Something went wrong. Please try again.',
      category: ERROR_CATEGORIES.UNKNOWN,
      isNetwork: false,
    };
  }

  // Extract raw message string
  const rawMsg = typeof error === 'string'
    ? error
    : error?.message || error?.error_description || error?.error || '';

  const msgLower = rawMsg.toLowerCase();
  const code = String(error?.code || '').toLowerCase();
  const status = error?.status || error?.statusCode;

  // Log sanitized technical details internally for developer diagnosis
  logger.error(`[ErrorHandler][${context}]`, {
    rawMessage: rawMsg,
    code,
    status,
    category: context,
  });

  // 1. Browser Offline / Network Disconnect / Timeout
  const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
  const numStatus = Number(status);
  if (
    isOffline ||
    msgLower.includes('failed to fetch') ||
    msgLower.includes('network') ||
    msgLower.includes('offline') ||
    msgLower.includes('load failed') ||
    msgLower.includes('connection refused') ||
    msgLower.includes('timeout') ||
    msgLower.includes('timed out') ||
    msgLower.includes('aborted') ||
    code === 'econnrefused' ||
    code === 'etimedout' ||
    code === 'err_network'
  ) {
    return {
      title: isOffline ? "You're offline" : 'Connection issue',
      message: isOffline
        ? 'No internet connection. Please check your Wi-Fi or mobile data and try again.'
        : 'Connection timed out or network error occurred. Please check your connection and try again.',
      category: ERROR_CATEGORIES.NETWORK,
      isNetwork: true,
    };
  }

  // 1b. HTTP Rate Limiting (429), Server Outage (5xx), Payload Size (413), & Auth/JWT Expiry (401/403)
  if (numStatus === 429 || msgLower.includes('rate limit') || msgLower.includes('too many requests')) {
    return {
      title: 'Too many requests',
      message: 'Please wait a moment before trying again.',
      category: ERROR_CATEGORIES.UNKNOWN,
      isNetwork: false,
    };
  }
  if (numStatus === 413 || msgLower.includes('payload too large') || msgLower.includes('entity too large')) {
    return {
      title: 'File too large',
      message: 'The uploaded file is too large. Please choose a smaller image.',
      category: ERROR_CATEGORIES.UPLOAD,
      isNetwork: false,
    };
  }
  if (numStatus >= 500 || msgLower.includes('internal server error') || msgLower.includes('bad gateway') || msgLower.includes('service unavailable')) {
    return {
      title: 'Server temporarily unavailable',
      message: 'Our servers are experiencing a brief hiccup. Please try again in a moment.',
      category: ERROR_CATEGORIES.DATABASE,
      isNetwork: false,
    };
  }
  if (numStatus === 401 || code === 'pgrst301' || msgLower.includes('jwt expired') || msgLower.includes('invalid jwt')) {
    return {
      title: 'Session expired',
      message: 'Your sign-in session expired. Please sign in again.',
      category: ERROR_CATEGORIES.AUTH,
      isNetwork: false,
    };
  }
  if (numStatus === 403 || code === '42501') {
    return {
      title: 'Permission denied',
      message: 'You do not have permission to perform this action.',
      category: ERROR_CATEGORIES.PERMISSION,
      isNetwork: false,
    };
  }

  // 1c. QuotaExceeded / Browser Storage Limits
  if (msgLower.includes('quotaexceeded') || msgLower.includes('quota exceeded') || error?.name === 'QuotaExceededError') {
    return {
      title: 'Browser storage full',
      message: 'Your device storage for this browser is nearly full. Free up space and retry.',
      category: ERROR_CATEGORIES.UNKNOWN,
      isNetwork: false,
    };
  }

  // 2. Authentication Scenarios
  if (context === 'auth' || msgLower.includes('auth') || msgLower.includes('password') || msgLower.includes('credentials') || msgLower.includes('login')) {
    if (msgLower.includes('email not confirmed') || msgLower.includes('email_not_confirmed') || msgLower.includes('unconfirmed')) {
      return {
        title: 'Email not confirmed',
        message: 'Please check your email and click the confirmation link to activate your account.',
        category: ERROR_CATEGORIES.AUTH,
        isNetwork: false,
      };
    }
    if (msgLower.includes('invalid login credentials') || msgLower.includes('invalid_credentials') || msgLower.includes('wrong password')) {
      return {
        title: 'Login failed',
        message: 'Please check your email and password.',
        category: ERROR_CATEGORIES.AUTH,
        isNetwork: false,
      };
    }
    if (msgLower.includes('user already registered') || msgLower.includes('already exists') || msgLower.includes('user_already_exists')) {
      return {
        title: 'Account exists',
        message: 'An account with this email already exists. Try signing in instead.',
        category: ERROR_CATEGORIES.AUTH,
        isNetwork: false,
      };
    }
    if (msgLower.includes('too many') || msgLower.includes('rate limit') || msgLower.includes('wait')) {
      const hasSpecificCooldown = /\d+\s*(second|minute|hour)|failed login attempts/i.test(rawMessage);
      return {
        title: 'Too many attempts',
        message: hasSpecificCooldown ? rawMessage : 'Please wait a moment before trying again.',
        category: ERROR_CATEGORIES.AUTH,
        isNetwork: false,
      };
    }
    if (
      msgLower.includes('different') ||
      msgLower.includes('same_password') ||
      msgLower.includes('same as old') ||
      msgLower.includes('should be different') ||
      msgLower.includes('new password should')
    ) {
      return {
        title: 'New Password Required',
        message: 'New password must be different from your old password.',
        category: ERROR_CATEGORIES.VALIDATION,
        isNetwork: false,
      };
    }
    if (msgLower.includes('weak_password') || msgLower.includes('password should be at least')) {
      return {
        title: 'Weak password',
        message: 'Password must be at least 6 characters long.',
        category: ERROR_CATEGORIES.VALIDATION,
        isNetwork: false,
      };
    }
    if (
      msgLower.includes('google') ||
      msgLower.includes('oauth') ||
      msgLower.includes('popup') ||
      msgLower.includes('id_token') ||
      msgLower.includes('audience')
    ) {
      return {
        title: 'Google Sign-In Notice',
        message: 'Could not complete Google sign-in. Please try again.',
        category: ERROR_CATEGORIES.AUTH,
        isNetwork: false,
      };
    }
    if (
      msgLower.includes('recovery') ||
      msgLower.includes('reset link') ||
      msgLower.includes('reset password') ||
      (context === 'recovery' && (msgLower.includes('otp') || msgLower.includes('expired') || msgLower.includes('token') || msgLower.includes('used')))
    ) {
      return {
        title: 'Link expired',
        message: 'Your reset link has expired. Please request a new one.',
        category: ERROR_CATEGORIES.AUTH,
        isNetwork: false,
      };
    }
    if (msgLower.includes('token') || msgLower.includes('session missing') || msgLower.includes('auth session')) {
      return {
        title: 'Session Notice',
        message: 'Your session has expired or is invalid. Please sign in again.',
        category: ERROR_CATEGORIES.AUTH,
        isNetwork: false,
      };
    }
  }

  // 3. Storage / File Upload Scenarios
  if (context === 'upload' || msgLower.includes('storage') || msgLower.includes('bucket') || msgLower.includes('upload') || msgLower.includes('image')) {
    if (msgLower.includes('too large') || msgLower.includes('file_size_limit') || msgLower.includes('exceeds')) {
      return {
        title: 'Photo too large',
        message: 'Please select an image smaller than 5 MB.',
        category: ERROR_CATEGORIES.UPLOAD,
        isNetwork: false,
      };
    }
    if (msgLower.includes('mime') || msgLower.includes('unsupported') || msgLower.includes('type') || msgLower.includes('extension')) {
      return {
        title: 'Unsupported photo format',
        message: 'Please choose a standard image (JPG, PNG, or WebP).',
        category: ERROR_CATEGORIES.UPLOAD,
        isNetwork: false,
      };
    }
    return {
      title: "Couldn't upload photo",
      message: 'Please try another photo or check your connection.',
      category: ERROR_CATEGORIES.UPLOAD,
      isNetwork: false,
    };
  }

  // 4. Listing Specific Operations
  if (context === 'listing' || context === 'publish') {
    if (msgLower.includes('not found') || code === 'pgrst116') {
      return {
        title: 'Listing not found',
        message: 'This listing may have been removed.',
        category: ERROR_CATEGORIES.NOT_FOUND,
        isNetwork: false,
      };
    }
    if (msgLower.includes('permission') || msgLower.includes('unauthorized') || msgLower.includes('forbidden') || msgLower.includes('row-level security')) {
      return {
        title: 'Permission denied',
        message: 'You can only edit or remove your own listings.',
        category: ERROR_CATEGORIES.PERMISSION,
        isNetwork: false,
      };
    }
    if (msgLower.includes('sign in') || msgLower.includes('student account') || msgLower.includes('session')) {
      return {
        title: 'Sign in required',
        message: 'Please sign in with your student account to publish an item.',
        category: ERROR_CATEGORIES.AUTH,
        isNetwork: false,
      };
    }
    if (msgLower.includes('7 days') || msgLower.includes('7-day') || msgLower.includes('relist') || msgLower.includes('retention period') || msgLower.includes('moderation')) {
      return {
        title: "Action not allowed",
        message: rawMsg && rawMsg.length < 120 && !rawMsg.includes('{')
          ? rawMsg
          : 'This listing cannot be modified right now.',
        category: ERROR_CATEGORIES.PERMISSION,
        isNetwork: false,
      };
    }
    if (msgLower.includes('photo') || msgLower.includes('image') || msgLower.includes('upload')) {
      return {
        title: "Couldn't upload photo",
        message: rawMsg && rawMsg.length < 80 && !rawMsg.includes('{') && !rawMsg.includes('(')
          ? rawMsg
          : 'Failed to upload photos. Please try again.',
        category: ERROR_CATEGORIES.UPLOAD,
        isNetwork: false,
      };
    }
    return {
      title: "Couldn't save listing",
      message: 'Unable to save listing right now. Please try again.',
      category: ERROR_CATEGORIES.DATABASE,
      isNetwork: false,
    };
  }

  // 5. Chat & Messaging Scenarios
  if (context === 'chat') {
    if (msgLower.includes('unsend') || msgLower.includes('delete')) {
      return {
        title: "Couldn't remove message",
        message: 'Please try again.',
        category: ERROR_CATEGORIES.DATABASE,
        isNetwork: false,
      };
    }
    return {
      title: "Couldn't send message",
      message: 'Unable to send message right now. Please try again.',
      category: ERROR_CATEGORIES.DATABASE,
      isNetwork: false,
    };
  }

  // 5b. Payment / Boost Checkout Scenarios
  if (context === 'payment' || context === 'boost' || msgLower.includes('razorpay') || msgLower.includes('payment')) {
    if (msgLower.includes('cancel') || msgLower.includes('dismiss')) {
      return {
        title: 'Payment cancelled',
        message: 'Boost payment was cancelled before completion.',
        category: ERROR_CATEGORIES.UNKNOWN,
        isNetwork: false,
      };
    }
    if (msgLower.includes('verify') || msgLower.includes('signature')) {
      return {
        title: 'Payment verification pending',
        message: 'Could not verify your payment right now. Use Retry Verification instead of paying again.',
        category: ERROR_CATEGORIES.UNKNOWN,
        isNetwork: false,
      };
    }
    return {
      title: 'Payment issue',
      message: rawMsg && rawMsg.length < 110 && !rawMsg.includes('{') ? rawMsg : 'Could not complete Boost checkout. Please try again.',
      category: ERROR_CATEGORIES.UNKNOWN,
      isNetwork: false,
    };
  }

  // 6. Generic Database / PostgREST / RLS Errors Sanitization
  if (
    msgLower.includes('postgrest') ||
    msgLower.includes('pgrst') ||
    msgLower.includes('relation') ||
    msgLower.includes('column') ||
    msgLower.includes('syntax error') ||
    msgLower.includes('violates') ||
    msgLower.includes('check constraint') ||
    msgLower.includes('duplicate key') ||
    msgLower.includes('jwt') ||
    msgLower.includes('bearer')
  ) {
    return {
      title: 'Something went wrong',
      message: 'Unable to complete request right now. Please try again.',
      category: ERROR_CATEGORIES.DATABASE,
      isNetwork: false,
    };
  }

  // 7. Fallback Default
  return {
    title: 'Something went wrong',
    message: rawMsg && rawMsg.length < 80 && !rawMsg.includes('{') && !rawMsg.includes('(')
      ? rawMsg
      : 'Something went wrong. Please try again.',
    category: ERROR_CATEGORIES.UNKNOWN,
    isNetwork: false,
  };
}

export function normalizeError(error, context = 'general') {
  const res = resolveNormalizedError(error, context);
  return {
    ...res,
    userMessage: res.message,
  };
}
