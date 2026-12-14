import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { logger } from '../utils/logger';
import { isGoogleAvatar, sanitizeAvatar } from '../utils/avatarUtils';
import { safeStorageGet } from '../utils/safeStorage';

const profileCache = new Map();
const inFlightProfileReq = new Map();
const PROFILE_CACHE_TTL_MS = 300000;
const SAFE_PROFILE_SELECT = 'id, full_name, department, year_of_study, avatar_url, is_suspended, created_at, updated_at';

function cacheProfile(key, entry) {
  if (profileCache.size >= 100 && !profileCache.has(key)) {
    profileCache.delete(profileCache.keys().next().value);
  }
  profileCache.set(key, entry);
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUUID = (val) => typeof val === 'string' && UUID_REGEX.test(val.trim());

/**
 * Standard email validator:
 * Validates presence of '@', valid recipient name, domain name, dot '.',
 * and at least a 2-character top-level domain (e.g. .com, .in, .edu, .org).
 * Prevents consecutive dots, leading/trailing dots, spaces, and length overflow (>254).
 */
export function isValidEmail(email) {
  if (!email || typeof email !== 'string') return false;
  const trimmed = email.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed.length > 254) return false;
  if (trimmed.includes('..') || trimmed.startsWith('.') || trimmed.endsWith('.')) return false;
  const regex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.[a-zA-Z]{2,}$/;
  return regex.test(trimmed);
}

export { isGoogleAvatar, sanitizeAvatar };

/**
 * Helper: Map raw Supabase auth errors to friendly user-facing messages
 */
export function formatAuthError(error) {
  if (!error) return 'An unexpected authentication error occurred.';
  logger.error('Supabase Auth error:', error?.message || error);

  const msg = error.message || error.error_description || String(error);
  const msgLower = msg.toLowerCase();
  const status = Number(error.status || error.statusCode || 0);

  // Offline / Network / Timeout
  if (
    (typeof navigator !== 'undefined' && navigator.onLine === false) ||
    msgLower.includes('failed to fetch') ||
    msgLower.includes('network') ||
    msgLower.includes('load failed') ||
    msgLower.includes('timeout') ||
    msgLower.includes('timed out') ||
    msgLower.includes('aborted') ||
    msgLower.includes('econnrefused') ||
    msgLower.includes('etimedout')
  ) {
    return 'No internet connection or network timeout. Please check your Wi-Fi or mobile data and try again.';
  }

  // Server 5xx Errors
  if (status >= 500 || msgLower.includes('internal server error') || msgLower.includes('bad gateway') || msgLower.includes('service unavailable')) {
    return 'Authentication service is temporarily busy. Please try again in a moment.';
  }

  // Rate Limiting (HTTP 429 or text)
  if (
    status === 429 ||
    msgLower.includes('rate limit') ||
    msgLower.includes('over_email_send_rate_limit') ||
    msgLower.includes('over_request_rate_limit') ||
    msgLower.includes('security purposes') ||
    msgLower.includes('too many requests')
  ) {
    return 'Too many requests, try again after some time.';
  }

  // Invalid Credentials
  if (msg.includes('Invalid login credentials') || msg.includes('invalid_credentials')) {
    return 'Incorrect email or password. Please double-check your credentials and try again.';
  }

  // Account Existence / Duplicate
  if (msg.includes('User already registered') || msg.includes('user_already_exists')) {
    return 'An account with this email address already exists. Try signing in instead.';
  }

  // Password Requirements
  if (
    msg.includes('different') ||
    msg.includes('same_password') ||
    msg.includes('same as old') ||
    msg.includes('should be different') ||
    msg.includes('new password should')
  ) {
    return 'New password must be different from your old password.';
  }
  if (msg.includes('Password should be at least')) {
    return 'Password must be at least 6 characters long.';
  }
  if (msg.includes('weak_password') || msg.includes('Password is too weak') || msg.includes('pwned')) {
    return 'Password is too weak. Please use at least 6 characters with a combination of letters and numbers.';
  }

  // Email Validation
  if (
    msg.includes('Unable to validate email address') ||
    msg.includes('invalid_email') ||
    msg.includes('invalid email')
  ) {
    return 'Please enter a valid email address format (e.g. user@gmail.com).';
  }

  // User Not Found
  if (msg.includes('User not found') || msg.includes('user_not_found')) {
    return 'No account was found with this email address. Please check the spelling or sign up.';
  }

  // Email Confirmation
  if (msg.includes('Email not confirmed')) {
    return 'Email address is not confirmed. Please check your inbox for the confirmation email.';
  }

  // OAuth / Google Providers (Must be checked BEFORE recovery token checks)
  if (
    msg.includes('google') ||
    msg.includes('id_token') ||
    msg.includes('audience') ||
    msg.includes('provider') ||
    msg.includes('Unsupported provider') ||
    msg.includes('provider_not_enabled') ||
    msg.includes('OAuth')
  ) {
    return 'Google Sign-In could not be completed. Please try signing in again.';
  }

  // Token / OTP / Recovery Link Expiration (strictly for password recovery)
  if (
    msg.includes('otp') ||
    msg.includes('recovery') ||
    msg.includes('reset link') ||
    msg.includes('reset password')
  ) {
    return 'Your password reset link has expired or is invalid. Please request a new one.';
  }

  // General session / auth token expiration
  if (
    status === 401 ||
    msgLower.includes('token has expired') ||
    msgLower.includes('token is expired') ||
    msgLower.includes('invalid_token') ||
    msgLower.includes('bad_jwt') ||
    msgLower.includes('jwt expired') ||
    msgLower.includes('invalid jwt') ||
    msgLower.includes('token is invalid') ||
    msgLower.includes('auth session missing') ||
    msgLower.includes('session missing')
  ) {
    return 'Your session has expired. Please sign in again.';
  }

  // Sanitize raw database / SQL / schema / token leaks
  if (
    msg.includes('syntax error') ||
    msg.includes('relation') ||
    msg.includes('column') ||
    msg.includes('violates foreign key') ||
    msg.includes('violates not-null') ||
    msg.includes('violates check constraint') ||
    msg.includes('duplicate key value') ||
    msg.includes('JWT') ||
    msg.includes('bearer') ||
    msg.includes('apikey') ||
    msg.includes('postgresql') ||
    msg.includes('Postgres') ||
    msg.includes('PGRST') ||
    msg.includes('Error:') ||
    msg.includes('stack') ||
    /\n\s+at\s+/.test(msg) ||
    msg.includes('{') ||
    msg.includes('}') ||
    msg.length > 120
  ) {
    return 'An unexpected error occurred. Please try again.';
  }

  return msg;
}

export const authService = {
  /**
   * Helper: Retrieve active authenticated user from Supabase
   */
  async getCurrentUser() {
    if (!isSupabaseConfigured) return null;
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (sessionData?.session?.user) {
        return sessionData.session.user;
      }
      const { data: { user }, error } = await supabase.auth.getUser();
      if (error) throw error;
      return user || null;
    } catch (e) {
      return null;
    }
  },

  /**
   * Helper: Check if email/client is currently rate-limited by server
   */
  async checkLoginRateLimit(email) {
    if (!email || !isSupabaseConfigured) return;
    try {
      const cleanEmail = email.trim().toLowerCase();
      const { data, error } = await supabase.rpc('check_login_rate_limit', {
        p_email: cleanEmail,
      });
      if (!error && data && data.allowed === false) {
        const rateErr = new Error(data.message || 'Too many failed login attempts. Please wait before trying again.');
        rateErr.isRateLimited = true;
        throw rateErr;
      }
    } catch (e) {
      if (e.isRateLimited || e.message?.includes('Too many failed login attempts')) throw e;
      // Fail open if RPC is not yet deployed so valid logins are never blocked
      console.warn('Login rate limit check notice:', e.message);
    }
  },

  /**
   * Helper: Record login outcome to server-side rate limit table
   */
  async recordLoginAttempt(email, success) {
    if (!email || !isSupabaseConfigured) return;
    try {
      const cleanEmail = email.trim().toLowerCase();
      await supabase.rpc('record_login_attempt', {
        p_email: cleanEmail,
        p_success: Boolean(success),
      });
    } catch (e) {
      console.warn('Record login attempt notice:', e.message);
    }
  },

  _suspendedEmailsSupported: null,

  /**
   * Check if an email is suspended from registration or platform usage
   */
  async isEmailSuspended(email) {
    if (!email || !isSupabaseConfigured) return false;
    if (this._suspendedEmailsSupported === false) return false;
    try {
      const rpcMissingAt = typeof sessionStorage !== 'undefined' ? Number(sessionStorage.getItem('srmart_suspended_rpc_missing_at') || 0) : 0;
      if (rpcMissingAt && Date.now() - rpcMissingAt < 3600000) {
        this._suspendedEmailsSupported = false;
        return false;
      }
    } catch (e) { }

    const cleanEmail = email.trim().toLowerCase();
    try {
      const cached = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(`srmart_suspended_${cleanEmail}`) : null;
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && typeof parsed.suspended === 'boolean' && Date.now() - parsed.timestamp < 900000) {
          return parsed.suspended;
        }
      }
    } catch (e) { }

    try {
      const { data, error } = await supabase.rpc('is_email_suspended', {
        p_email: cleanEmail,
      });
      if (!error && typeof data === 'boolean') {
        this._suspendedEmailsSupported = true;
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(`srmart_suspended_${cleanEmail}`, JSON.stringify({ suspended: data, timestamp: Date.now() }));
          }
        } catch (e) { }
        return data;
      }
      if (error && (error.code === '42P01' || error.code === '42883' || error.code === 'PGRST202' || error.status === 404 || error.message?.includes('does not exist') || error.message?.includes('schema cache'))) {
        this._suspendedEmailsSupported = false;
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem('srmart_suspended_rpc_missing_at', String(Date.now()));
          }
        } catch (e) { }
        return false;
      }
    } catch (e) { }

    return false;
  },

  /**
   * Register new account with email and password
   */
  async signUp({ name, email, department, yearOfStudy, phone, password }) {
    if (!isSupabaseConfigured) {
      throw new Error('Registration service is unavailable. Please check your connection.');
    }

    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail) {
      throw new Error('Please enter your email address.');
    }
    if (!isValidEmail(cleanEmail)) {
      throw new Error('Please enter a valid email address (e.g. user@gmail.com).');
    }

    // Check if email has been suspended from creating new accounts
    const isSuspended = await this.isEmailSuspended(cleanEmail);
    if (isSuspended) {
      throw new Error('This email address has been suspended for violating community guidelines and cannot be used to create a new account.');
    }

    // Enforce 3 verification emails per hour limit on registration across all devices
    const rateStatus = await fetchServerRateLimit(cleanEmail, 'verification');
    if (rateStatus.isLimited) {
      throw new Error(`Hourly limit reached: 3 verification emails have already been sent to ${cleanEmail} in the last hour. Please check your inbox (and spam folder) or try again in ${rateStatus.minutesLeft} minute${rateStatus.minutesLeft > 1 ? 's' : ''}.`);
    }

    const { data, error } = await supabase.auth.signUp({
      email: cleanEmail,
      password,
      options: {
        data: {
          full_name: name,
          department: department || 'Engineering',
          year_of_study: yearOfStudy || 'Student',
          phone: phone || null,
        },
      },
    });

    if (error) throw new Error(formatAuthError(error));

    // Check if user already exists (Supabase returns empty identities array when email confirmation is active)
    const isExistingUser = data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0;
    if (isExistingUser) {
      throw new Error('An account with this email address already exists. Please log in.');
    }

    const isEmailConfirmed = Boolean(data.user?.email_confirmed_at || data.user?.confirmed_at);
    const requiresConfirmation = !data.session || !isEmailConfirmed;

    // If confirmation is required, ensure no session remains active
    if (requiresConfirmation && data.session) {
      try {
        await supabase.auth.signOut({ scope: 'global' });
      } catch (e) {
        try { await supabase.auth.signOut(); } catch (err) { }
      }
    }

    if (requiresConfirmation) {
      await recordServerRateLimit(cleanEmail, 'verification');
    }

    // Ensure profile entry exists
    if (data.user) {
      try {
        await this.ensureProfile(data.user, {
          name,
          department,
          yearOfStudy,
          phone,
        });
      } catch (profErr) {
        console.warn('Profile ensure notice during signup:', profErr);
      }
    }

    return {
      user: data.user,
      session: requiresConfirmation ? null : data.session,
      requiresConfirmation,
    };
  },

  /**
   * Resend signup verification / confirmation email
   */
  async resendVerificationEmail(email) {
    if (!isSupabaseConfigured) {
      throw new Error('Authentication service is unavailable. Please check your connection.');
    }

    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail) {
      throw new Error('Please enter your email address.');
    }
    if (!isValidEmail(cleanEmail)) {
      throw new Error('Please enter a valid email address (e.g. user@gmail.com).');
    }

    // Check server rate limit across devices
    const rateStatus = await fetchServerRateLimit(cleanEmail, 'verification');
    if (rateStatus.isLimited) {
      throw new Error(`Hourly limit reached: 3 verification emails have already been sent to ${cleanEmail} in the last hour. Please check your Spam / Junk folder or try again in ${rateStatus.minutesLeft} minute${rateStatus.minutesLeft > 1 ? 's' : ''}.`);
    }

    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: cleanEmail,
      options: {
        emailRedirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
      },
    });

    if (error) {
      const msg = error.message || error.error_description || String(error);
      if (msg.includes('rate limit') || msg.includes('Too many requests') || msg.includes('over_email_send_rate_limit') || msg.includes('security purposes')) {
        throw new Error('Please wait 60 seconds before requesting another email.');
      }
      throw new Error(formatAuthError(error));
    }

    // Record rate limit attempt only after successful send
    try {
      await recordServerRateLimit(cleanEmail, 'verification');
    } catch (e) {
      console.warn('Failed to record verification rate limit:', e);
    }

    return {
      success: true,
      message: `A new activation link has been sent to ${cleanEmail}. Please check your inbox and spam folder.`,
    };
  },

  /**
   * Log in with email and password (with security rate-limiting and audit)
   */
  async signIn({ email, password }) {
    if (!isSupabaseConfigured) {
      throw new Error('Authentication service is unavailable. Please check your configuration.');
    }

    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail) {
      throw new Error('Please enter your email address.');
    }
    if (!isValidEmail(cleanEmail)) {
      throw new Error('Please enter a valid email address (e.g. user@gmail.com).');
    }
    if (!password) {
      throw new Error('Please enter your password.');
    }

    // Security: Check if user is locked out due to repeated failed attempts
    await this.checkLoginRateLimit(cleanEmail);

    // Check if email has been suspended
    const isSuspended = await this.isEmailSuspended(cleanEmail);
    if (isSuspended) {
      try { await supabase.auth.signOut({ scope: 'global' }); } catch (e) { }
      throw new Error('Your account has been suspended for violating community guidelines. Please contact campus support.');
    }

    logger.debug('AuthService: Attempting sign in');

    const { data, error } = await supabase.auth.signInWithPassword({
      email: cleanEmail,
      password,
    });

    if (error) {
      await this.recordLoginAttempt(cleanEmail, false);
      logger.warn('AuthService: Sign in error:', error?.message || 'Invalid credentials');
      const msg = error.message || error.error_description || String(error);
      const lower = msg.toLowerCase();
      if (
        lower.includes('email not confirmed') ||
        lower.includes('email_not_confirmed') ||
        lower.includes('not confirmed') ||
        lower.includes('unconfirmed') ||
        lower.includes('email address not confirmed')
      ) {
        const confErr = new Error('Your email address has not been confirmed yet. Please click the activation link sent to your email before signing in.');
        confErr.requiresEmailConfirmation = true;
        confErr.unconfirmedEmail = cleanEmail;
        throw confErr;
      }
      if (msg.includes('Password should be at least') || msg.includes('Invalid login credentials') || msg.includes('invalid_credentials')) {
        throw new Error('Incorrect email or password. Please try again.');
      }
      throw new Error(formatAuthError(error));
    }

    // Enforce email confirmation even if Supabase returned a session
    const isConfirmed = Boolean(data.user?.email_confirmed_at || data.user?.confirmed_at);
    if (!isConfirmed) {
      try {
        await supabase.auth.signOut({ scope: 'global' });
      } catch (e) {
        try { await supabase.auth.signOut(); } catch (err) { }
      }
      const confErr = new Error('Your email address has not been confirmed yet. Please click the activation link sent to your email before signing in.');
      confErr.requiresEmailConfirmation = true;
      confErr.unconfirmedEmail = cleanEmail;
      throw confErr;
    }

    // Success: clear failed attempts
    await this.recordLoginAttempt(cleanEmail, true);

    logger.info('AuthService: Sign in successful');
    return data.user;
  },

  /**
   * Sign in with Google OAuth (Browser Redirect Fallback)
   */
  async signInWithGoogle() {
    if (!isSupabaseConfigured) return null;

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin,
      },
    });

    if (error) throw new Error(formatAuthError(error));
    return data;
  },

  /**
   * Sign in with Google ID Token (Native In-Page Sign-In, hides supabase.co)
   */
  async signInWithGoogleIdToken(idToken) {
    if (!isSupabaseConfigured) return null;
    if (!idToken) throw new Error('Missing Google credentials.');

    const { data, error } = await supabase.auth.signInWithIdToken({
      provider: 'google',
      token: idToken,
    });

    if (error) throw new Error(formatAuthError(error));

    if (data?.user) {
      const cleanEmail = (data.user.email || '').trim().toLowerCase();
      const isSuspended = await this.isEmailSuspended(cleanEmail);
      if (isSuspended) {
        try { await supabase.auth.signOut({ scope: 'global' }); } catch (e) { }
        throw new Error('Your account has been suspended for violating community guidelines. Please contact campus support.');
      }
      try {
        await this.ensureProfile(data.user);
      } catch (e) {
        console.warn('Profile sync notice on ID token sign-in:', e);
      }
    }

    return data;
  },

  /**
   * Sign out current user
   * Defaults to scope: 'local' so only the current device/browser is signed out,
   * keeping sessions on other devices (e.g. mobile) active.
   */
  async signOut(options = { scope: 'local' }) {
    if (!isSupabaseConfigured) return;
    const { error } = await supabase.auth.signOut(options);
    if (error) throw new Error(formatAuthError(error));
  },

  /**
   * Get active authenticated user session
   */
  async getSession() {
    if (!isSupabaseConfigured) return null;
    const { data } = await supabase.auth.getSession();
    return data.session;
  },

  /**
   * Invalidate local profile cache
   */
  invalidateProfileCache(userId = null) {
    if (!userId) {
      profileCache.clear();
      return;
    }
    profileCache.delete(String(userId));
  },

  /**
   * Fetch profile for a user ID
   */
  async getProfile(userId) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId))) return null;

    const userKey = String(userId);
    const cached = profileCache.get(userKey);
    if (cached && (Date.now() - cached.timestamp < PROFILE_CACHE_TTL_MS)) {
      return cached.data;
    }
    try {
      const sessRaw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(`srmart_profile_${userKey}`) : null;
      if (sessRaw) {
        const sessParsed = JSON.parse(sessRaw);
        if (sessParsed && sessParsed.data && (Date.now() - sessParsed.timestamp < PROFILE_CACHE_TTL_MS)) {
          cacheProfile(userKey, sessParsed);
          return sessParsed.data;
        }
      }
    } catch (e) { }

    if (inFlightProfileReq.has(userKey)) {
      return inFlightProfileReq.get(userKey);
    }

    const fetchPromise = (async () => {
      try {
        let data = null;
        const { data: profileRow, error: pErr } = await supabase
          .from('profiles')
          .select(SAFE_PROFILE_SELECT)
          .eq('id', userId)
          .maybeSingle();

        if (pErr && pErr.code !== 'PGRST116') {
          console.warn('Profile fetch notice:', pErr.message);
        }
        data = profileRow || null;

        if (data && data.avatar_url && isGoogleAvatar(data.avatar_url)) {
          data.avatar_url = null;
          // Proactively purge from database table so it never persists
          supabase
            .from('profiles')
            .update({ avatar_url: null, updated_at: new Date().toISOString() })
            .eq('id', userId)
            .then(() => { })
            .catch(() => { });
        }

        if (data) {
          cacheProfile(userKey, { timestamp: Date.now(), data });
        }
        return data;
      } finally {
        inFlightProfileReq.delete(userKey);
      }
    })();

    inFlightProfileReq.set(userKey, fetchPromise);
    return fetchPromise;
  },

  /**
   * Ensure profile exists for auth user (Idempotent)
   */
  async ensureProfile(authUser, extraMetaData = {}) {
    if (!isSupabaseConfigured || !authUser || !authUser.id || !isUUID(String(authUser.id))) return null;

    let name = extraMetaData.name || authUser.user_metadata?.full_name || (authUser.email ? authUser.email.split('@')[0] : 'Student');
    if (!name || name.trim().length < 2) {
      name = (name || 'Student') + ' User';
    }
    const department = (extraMetaData.department || authUser.user_metadata?.department || 'Engineering').trim() || 'Engineering';
    const yearOfStudy = (extraMetaData.yearOfStudy || authUser.user_metadata?.year_of_study || 'Student').trim() || 'Student';
    // Do NOT auto-fetch profile picture from Google OAuth; start with default profile badge
    let avatarUrl = sanitizeAvatar(extraMetaData.avatar_url);

    const safeSelect = SAFE_PROFILE_SELECT;

    // 1. Check if profile already exists using granted columns
    try {
      const { data: existing, error: fetchErr } = await supabase
        .from('profiles')
        .select(safeSelect)
        .eq('id', authUser.id)
        .maybeSingle();

      if (existing?.id) {
        // Profile already exists: respect explicit avatar update (including removal to null)
        let preservedAvatar = 'avatar_url' in extraMetaData
          ? sanitizeAvatar(extraMetaData.avatar_url)
          : ('avatar' in extraMetaData
            ? sanitizeAvatar(extraMetaData.avatar)
            : sanitizeAvatar(existing.avatar_url));

        if (existing.avatar_url && isGoogleAvatar(existing.avatar_url)) {
          supabase
            .from('profiles')
            .update({ avatar_url: null, updated_at: new Date().toISOString() })
            .eq('id', authUser.id)
            .then(() => { })
            .catch(() => { });
        }

        // Preserve existing customized department and year of study so returning users do not lose their settings (avoid NULL on NOT NULL columns)
        const preservedDepartment = (existing.department && existing.department !== 'Engineering')
          ? existing.department
          : (extraMetaData.department || authUser.user_metadata?.department || existing.department || 'Engineering');

        const preservedYear = (existing.year_of_study && existing.year_of_study !== 'Student')
          ? existing.year_of_study
          : (extraMetaData.yearOfStudy || authUser.user_metadata?.year_of_study || existing.year_of_study || 'Student');

        const preservedName = existing.full_name || name;

        const hasProfileChanges =
          preservedName !== existing.full_name ||
          preservedDepartment !== existing.department ||
          preservedYear !== existing.year_of_study ||
          preservedAvatar !== (existing.avatar_url || null);

        if (!hasProfileChanges) {
          return existing;
        }

        const { data: updated, error: updateErr } = await supabase
          .from('profiles')
          .update({
            full_name: preservedName,
            department: preservedDepartment,
            year_of_study: preservedYear,
            avatar_url: preservedAvatar,
            updated_at: new Date().toISOString(),
          })
          .eq('id', authUser.id)
          .select(safeSelect)
          .maybeSingle();

        if (!updateErr && updated) {
          if (updated.avatar_url && isGoogleAvatar(updated.avatar_url)) {
            updated.avatar_url = null;
          }
          return updated;
        }
        return {
          ...existing,
          avatar_url: preservedAvatar,
        };
      }
    } catch (e) {
      logger.warn('[AUTH] ensureProfile existing check notice:', e?.message || e);
    }

    // 2. Profile does not exist yet: INSERT new row with NULL avatar (default profile badge)
    const cleanEmail = (authUser.email || `${authUser.id}@user.srmart.campus`).trim().toLowerCase();
    try {
      const { data: inserted, error: insertErr } = await supabase
        .from('profiles')
        .insert({
          id: authUser.id,
          full_name: name,
          email: cleanEmail,
          department: department,
          year_of_study: yearOfStudy,
          avatar_url: null,
        })
        .select(safeSelect)
        .maybeSingle();

      if (!insertErr && inserted) {
        return inserted;
      }

      logger.warn('[AUTH] ensureProfile insert notice:', insertErr?.message || insertErr);

      // Re-fetch in case of concurrent insert
      const { data: fallbackProf } = await supabase
        .from('profiles')
        .select(safeSelect)
        .eq('id', authUser.id)
        .maybeSingle();

      if (fallbackProf?.id) {
        if (fallbackProf.avatar_url && isGoogleAvatar(fallbackProf.avatar_url)) {
          fallbackProf.avatar_url = null;
        }
        return fallbackProf;
      }
    } catch (e) {
      logger.warn('[AUTH] ensureProfile insert error:', e?.message || e);
    }

    return null;
  },

  /**
   * Update profile information in database & auth metadata
   */
  async updateProfile(userId, profileData) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId))) return null;

    const safeSelect = 'id, full_name, department, year_of_study, avatar_url, created_at, updated_at';
    const payload = {
      ...profileData,
      updated_at: new Date().toISOString(),
    };
    // Strip sensitive / non-updatable columns to satisfy Postgres RLS
    delete payload.email;
    delete payload.id;
    delete payload.created_at;

    // Proactively sanitize any avatar_url in the payload
    if ('avatar_url' in payload) {
      payload.avatar_url = sanitizeAvatar(payload.avatar_url);
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('No internet connection. Please check your Wi-Fi or mobile data and try again.');
    }

    // 1. Try UPDATE on public.profiles PostgreSQL table
    let { data, error } = await supabase
      .from('profiles')
      .update(payload)
      .eq('id', userId)
      .select(safeSelect)
      .maybeSingle();

    if (error) {
      console.error('Supabase database profile update error:', error);
      throw new Error(formatAuthError(error));
    }

    if (!data) {
      // Only when no row existed yet (not on DB error), try ensuring profile row exists
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const authUser = sessionData?.session?.user;
        if (authUser && authUser.id === userId) {
          data = await this.ensureProfile(authUser, profileData);
        }
      } catch (upsertError) {
        console.error('Supabase database profile ensure error:', upsertError);
        throw new Error(formatAuthError(upsertError));
      }
      if (!data) {
        throw new Error('Unable to save profile changes right now. Please try again.');
      }
    }

    // If the database profile still contains a Google avatar URL, strip and purge it immediately
    if (data && data.avatar_url && isGoogleAvatar(data.avatar_url)) {
      data.avatar_url = null;
      try {
        await supabase
          .from('profiles')
          .update({ avatar_url: null, updated_at: new Date().toISOString() })
          .eq('id', userId);
      } catch (purgeErr) {
        console.warn('Purge google avatar from db notice:', purgeErr);
      }
    }

    // 2. Sync to Supabase Auth User Metadata & permanently wipe Google picture
    try {
      const metaUpdates = {};
      if (profileData.full_name !== undefined) metaUpdates.full_name = profileData.full_name;
      if (profileData.department !== undefined) metaUpdates.department = profileData.department;
      if (profileData.year_of_study !== undefined) metaUpdates.year_of_study = profileData.year_of_study;
      if ('avatar_url' in profileData) {
        metaUpdates.avatar_url = sanitizeAvatar(profileData.avatar_url);
      } else {
        metaUpdates.avatar_url = sanitizeAvatar(data?.avatar_url) || null;
      }
      metaUpdates.picture = null;

      await supabase.auth.updateUser({
        data: metaUpdates,
      });
    } catch (metaErr) {
      console.warn('Auth metadata update notice:', metaErr);
    }

    this.invalidateProfileCache(userId);
    return data;
  },

  /**
   * Broadcast real-time profile update event across WebSocket channel and local tabs
   */
  broadcastProfileUpdate(userId, profileData, conversations = []) {
    if (!userId) return;

    const payload = {
      userId: String(userId),
      id: String(userId),
      name: profileData.full_name || profileData.name || '',
      full_name: profileData.full_name || profileData.name || '',
      avatar: profileData.avatar_url !== undefined ? profileData.avatar_url : profileData.avatar,
      avatar_url: profileData.avatar_url !== undefined ? profileData.avatar_url : profileData.avatar,
      department: profileData.department || '',
      year: profileData.year_of_study || profileData.year || '',
      year_of_study: profileData.year_of_study || profileData.year || '',
      updated_at: new Date().toISOString(),
    };

    // 1. Cross-tab instant local sync (0ms)
    try {
      if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
        const bc = new BroadcastChannel('srmart_chat_sync_channel');
        bc.postMessage({
          type: 'PROFILE_UPDATED',
          ...payload,
        });
        bc.close();
      }
    } catch (e) { }

    if (!isSupabaseConfigured) return;

    // 2. Broadcast on marketplace channel (reaches all active browsing users across devices)
    try {
      const allChannels = typeof supabase.getChannels === 'function' ? supabase.getChannels() : [];
      const existingListings = allChannels.find(
        (c) => c.topic === 'realtime:marketplace_live_feed' || c.topic === 'marketplace_live_feed'
      );
      const listingsChannel = existingListings || supabase.channel('marketplace_live_feed', {
        config: { private: true },
      });
      if (listingsChannel) {
        const sendProfileBroadcast = () => {
          listingsChannel.send({
            type: 'broadcast',
            event: 'profile_updated',
            payload,
          }).catch((err) => {
            logger.warn('[REALTIME] listingsChannel broadcastProfileUpdate notice:', err?.message || err);
          }).finally(() => {
            if (!existingListings && typeof supabase.removeChannel === 'function') {
              setTimeout(() => {
                try { supabase.removeChannel(listingsChannel); } catch (e) { }
              }, 2000);
            }
          });
        };
        if (listingsChannel.state === 'joined' || listingsChannel.state === 'subscribed') {
          sendProfileBroadcast();
        } else {
          listingsChannel.subscribe((status) => {
            if (status === 'SUBSCRIBED') {
              sendProfileBroadcast();
            } else if ((status === 'CHANNEL_ERROR' || status === 'CLOSED') && !existingListings && typeof supabase.removeChannel === 'function') {
              try { supabase.removeChannel(listingsChannel); } catch (e) { }
            }
          });
        }
      }
    } catch (err) {
      logger.warn('[REALTIME] listingsChannel broadcastProfileUpdate notice:', err?.message || err);
    }

    // 3. Broadcast to all active chat counterparties via their user_inbox_${counterpartyId}
    try {
      const counterpartyIds = new Set();
      if (Array.isArray(conversations)) {
        conversations.forEach((conv) => {
          const sId = conv.sellerId || conv.seller?.id;
          const bId = conv.buyerId || conv.buyer?.id;
          if (sId && String(sId) !== String(userId)) counterpartyIds.add(String(sId));
          if (bId && String(bId) !== String(userId)) counterpartyIds.add(String(bId));
        });
      }

      counterpartyIds.forEach((cpId) => {
        try {
          const userChannelName = `user_inbox_${cpId}`;
          const all = typeof supabase.getChannels === 'function' ? supabase.getChannels() : [];
          const existing = all.find(
            (c) => c.topic === `realtime:${userChannelName}` || c.topic === userChannelName
          );
          const userChannel = existing || supabase.channel(userChannelName, {
            config: {
              private: true,
              broadcast: { self: false },
            },
          });

          const cleanupIfTemp = () => {
            if (!existing && userChannel && typeof supabase.removeChannel === 'function') {
              setTimeout(() => {
                try {
                  supabase.removeChannel(userChannel);
                } catch (e) { }
              }, 3000);
            }
          };

          if (userChannel) {
            if (userChannel.state === 'joined' || userChannel.state === 'subscribed') {
              userChannel.send({
                type: 'broadcast',
                event: 'profile_updated',
                payload,
              }).then(cleanupIfTemp).catch(cleanupIfTemp);
            } else {
              userChannel.subscribe((status) => {
                if (status === 'SUBSCRIBED') {
                  userChannel.send({
                    type: 'broadcast',
                    event: 'profile_updated',
                    payload,
                  }).then(cleanupIfTemp).catch(cleanupIfTemp);
                } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
                  cleanupIfTemp();
                }
              });
            }
          }
        } catch (e) { }
      });
    } catch (err) {
      logger.warn('[REALTIME] Counterparties broadcastProfileUpdate notice:', err?.message || err);
    }
  },

  /**
   * Send password recovery email via Supabase Auth
   */
  async sendPasswordRecovery(email) {
    if (!isSupabaseConfigured) {
      throw new Error('Supabase is not configured.');
    }

    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail) {
      throw new Error('Please enter your registered email address.');
    }
    if (!isValidEmail(cleanEmail)) {
      throw new Error('Please enter a valid email address (e.g. user@gmail.com).');
    }

    const isSuspended = await this.isEmailSuspended(cleanEmail);
    if (isSuspended) {
      throw new Error('Your account has been suspended for violating community guidelines. Please contact campus support.');
    }

    // Check strict per-email hourly limit (max 3 per email per hour across all devices)
    let status = await fetchServerRateLimit(cleanEmail, 'recovery');
    if (status.isLimited || status.count >= 3) {
      const waitTime = status.formattedTimeLeft || `${status.minutesLeft || 60}m`;
      throw new Error(`Hourly limit reached: 3 password reset links have already been sent to ${cleanEmail} in the last hour. Please check your Spam / Junk folder or try again in ${waitTime}.`);
    }

    const countBefore = status?.count || 0;



    // Determine redirect origin: prioritize current domain, defaulting to live production domain
    const isLocal = typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    const origin = isLocal ? window.location.origin : (typeof window !== 'undefined' && window.location.origin ? window.location.origin : 'https://srmart.pages.dev');

    const reqTimestamp = Date.now();
    const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
      redirectTo: `${origin}/login?type=recovery&req_t=${reqTimestamp}`,
    });

    if (!error) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(`srmart_recovery_requested_${cleanEmail}`, String(reqTimestamp));
          localStorage.setItem('srmart_latest_recovery_request_time', String(reqTimestamp));
        }
      } catch (e) { }
    }

    if (error) {
      const msg = error.message || error.error_description || String(error);
      const isRateLimit = error.status === 429 ||
        error.code === 'over_email_send_rate_limit' ||
        msg.includes('rate limit') ||
        msg.includes('wait') ||
        msg.includes('once every') ||
        msg.includes('security purposes');

      if (isRateLimit) {
        throw new Error('Please wait 60 seconds before requesting another recovery email.');
      }

      // Security: never disclose whether an email address exists or not
      if (msg.includes('User not found') || msg.includes('user_not_found')) {
        try {
          await recordServerRateLimit(cleanEmail, 'recovery');
        } catch (e) { }
        return {
          success: true,
          message: 'If an account exists with this email, a password recovery link has been sent to your inbox.',
        };
      }

      throw new Error(formatAuthError(error));
    }

    let recordResult = null;
    const statusAfter = await fetchServerRateLimit(cleanEmail, 'recovery');
    if (statusAfter && typeof statusAfter.count === 'number' && statusAfter.count > countBefore) {
      // Database trigger on auth.users already recorded this attempt on the server
      recordResult = statusAfter;
    } else {
      try {
        recordResult = await recordServerRateLimit(cleanEmail, 'recovery');
      } catch (e) {
        try {
          recordResult = await recordServerRateLimit(cleanEmail, 'recovery');
        } catch (err2) { }
      }
    }

    return {
      success: true,
      message: 'If an account exists with this email, a password recovery link has been sent to your inbox.',
      rateLimit: recordResult,
    };
  },

  /**
   * Verify 6-digit recovery OTP token sent by Supabase Auth to user's email
   * Establishes a verified Supabase recovery session.
   */
  async verifyRecoveryOtp(email, token) {
    if (!isSupabaseConfigured) {
      throw new Error('Supabase is not configured.');
    }

    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanToken = (token || '').trim();

    if (!cleanToken) {
      throw new Error('Please enter the 6-digit verification code sent to your email.');
    }

    let { data, error } = await supabase.auth.verifyOtp({
      email: cleanEmail,
      token: cleanToken,
      type: 'recovery',
    });

    if (error) {
      const emailRes = await supabase.auth.verifyOtp({
        email: cleanEmail,
        token: cleanToken,
        type: 'email',
      });
      if (emailRes.error) {
        throw new Error(formatAuthError(error));
      }
      data = emailRes.data;
    }

    if (!data?.session) {
      throw new Error('Could not establish recovery session. The code may be expired or invalid.');
    }

    return data.session;
  },

  /**
   * Update password for user with active Supabase recovery session
   * Strictly enforces single-use (cannot be used twice) and max 1-hour validity window.
   */
  async updatePassword(newPassword) {
    if (!isSupabaseConfigured) {
      throw new Error('Supabase is not configured.');
    }

    if (!newPassword || newPassword.length < 6) {
      throw new Error('New password must be at least 6 characters long.');
    }

    // 1. Verify active session exists
    const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
    const session = sessionData?.session;
    if (sessionErr || !session || !session.user) {
      throw new Error('Your password reset link has expired or has already been used. Please request a new one.');
    }

    const userId = session.user.id;
    const userEmail = (session.user.email || '').toLowerCase();

    // 2. Strict 1-hour expiration check (3600 seconds)
    const nowSec = Math.floor(Date.now() / 1000);
    if (session.expires_at && nowSec > session.expires_at) {
      throw new Error('Your password reset link has expired (valid for 1 hour only). Please request a new one.');
    }

    const jwtPayload = decodeJwtPayload(session.access_token);
    if (jwtPayload?.iat && (nowSec - jwtPayload.iat > 3600)) {
      throw new Error('Your password reset link has expired (valid for 1 hour only). Please request a new one.');
    }

    if (userEmail) {
      const reqTime = safeStorageGet(typeof localStorage !== 'undefined' ? localStorage : null, `srmart_recovery_requested_${userEmail}`);
      if (reqTime && Date.now() - Number(reqTime) > 60 * 60 * 1000) {
        throw new Error('Your password reset link has expired (valid for 1 hour only). Please request a new one.');
      }
    }

    // 3. Single-use enforcement: check if this recovery token was already consumed
    const tokenSig = getTokenSignature(session.access_token);
    const tokenIdentifier = tokenSig || session.expires_at || session.access_token?.slice(-16) || 'active';
    const usedTokenKey = `srmart_used_recovery_${tokenIdentifier}`;
    if (safeStorageGet(typeof localStorage !== 'undefined' ? localStorage : null, usedTokenKey)) {
      throw new Error('This password reset link has already been used. Please request a new one.');
    }

    // 4. Update the password
    const { data, error } = await supabase.auth.updateUser({
      password: newPassword,
    });

    if (error) {
      throw new Error(formatAuthError(error));
    }

    // 5. Permanently lock this token as consumed (prevents any second usage)
    try {
      const nowMs = Date.now();
      localStorage.setItem(usedTokenKey, String(nowMs));
      localStorage.setItem(`srmart_last_password_reset_${userId}`, String(nowMs));
      localStorage.setItem('srmart_last_password_reset_time', String(nowMs));
      if (userEmail) {
        localStorage.setItem('srmart_last_password_reset_email', userEmail);
        localStorage.removeItem(`srmart_recovery_requested_${userEmail}`);
      }
      localStorage.removeItem('srmart_active_recovery_token');
      localStorage.removeItem('srmart_active_recovery_session');
    } catch (e) { }

    // 6. Global session revocation: terminate the recovery session globally and locally on Supabase
    try {
      await supabase.auth.signOut({ scope: 'global' });
    } catch (e) {
      try {
        await supabase.auth.signOut({ scope: 'local' });
      } catch (err) {
        try { await supabase.auth.signOut(); } catch (err2) { }
      }
    }
    try {
      if (typeof localStorage !== 'undefined') {
        Object.keys(localStorage).forEach((key) => {
          if (key.startsWith('sb-') && key.endsWith('-auth-token')) {
            localStorage.removeItem(key);
          }
        });
      }
    } catch (e) { }

    return data.user;
  },

  /**
   * Check whether a session is an unconfirmed/quarantined password recovery session
   */
  isRecoverySession(session) {
    return isRecoverySession(session);
  },
  getRecoveryInProgress,
  setRecoveryInProgress,
  clearRecoveryInProgress,
};

export function getRecoveryInProgress() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem('srmart_recovery_in_progress');
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (data?.timestamp && (Date.now() - data.timestamp > 3600000)) {
      localStorage.removeItem('srmart_recovery_in_progress');
      return null;
    }
    return data;
  } catch (e) {
    return null;
  }
}

export function setRecoveryInProgress(data) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('srmart_recovery_in_progress', JSON.stringify({
        ...data,
        timestamp: Date.now(),
      }));
    }
  } catch (e) { }
}

export function clearRecoveryInProgress() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('srmart_recovery_in_progress');
    }
  } catch (e) { }
}

export function isRecoverySession(session) {
  if (!session || !session.access_token) return false;
  try {
    // 0. Strict Exclusion: Google / OAuth sessions are NEVER recovery sessions!
    const provider = session.user?.app_metadata?.provider;
    if (provider === 'google' || provider === 'oauth') return false;
    const hasGoogleIdentity = session.user?.identities?.some((id) => id.provider === 'google');
    if (hasGoogleIdentity && provider !== 'email') return false;

    const jwt = decodeJwtPayload(session.access_token);

    // 1. Strict Exclusion: OAuth (Google, etc.) or regular authentication is NEVER a recovery session!
    if (jwt?.amr && Array.isArray(jwt.amr)) {
      const hasOAuth = jwt.amr.some((entry) => (typeof entry === 'object' && entry?.method === 'oauth') || entry === 'oauth');
      if (hasOAuth) {
        return false;
      }
      const hasPassword = jwt.amr.some((entry) => (typeof entry === 'object' && entry?.method === 'password') || entry === 'password');
      if (hasPassword) {
        return false;
      }
      const hasRecovery = jwt.amr.some((entry) => {
        const method = typeof entry === 'object' ? entry?.method : entry;
        return method === 'recovery' || method === 'otp' || method === 'magiclink';
      });
      if (hasRecovery) {
        const tokenSig = getTokenSignature(session.access_token);
        const tokenIdentifier = tokenSig || session.expires_at || session.access_token?.slice(-16) || 'active';
        const usedTokenKey = `srmart_used_recovery_${tokenIdentifier}`;
        if (typeof localStorage !== 'undefined' && localStorage.getItem(usedTokenKey)) {
          return false;
        }
        return true;
      }
    }

    // 2. Strict consumed check: If this recovery token was already used, it is NOT an active recovery session
    const tokenSig = getTokenSignature(session.access_token);
    const tokenIdentifier = tokenSig || session.expires_at || session.access_token?.slice(-16) || 'active';
    const usedTokenKey = `srmart_used_recovery_${tokenIdentifier}`;
    if (typeof localStorage !== 'undefined' && localStorage.getItem(usedTokenKey)) {
      return false;
    }

    if (typeof sessionStorage !== 'undefined' && (
      sessionStorage.getItem('isPasswordRecovery') === 'true' ||
      sessionStorage.getItem('isRecoveryTabOwner') === 'true'
    )) {
      return true;
    }

    if (typeof window !== 'undefined') {
      const hash = window.location.hash || '';
      const search = window.location.search || '';
      if (hash.includes('type=recovery') || search.includes('type=recovery')) {
        return true;
      }
    }
    const recoveryProgress = getRecoveryInProgress();
    if (recoveryProgress) {
      if (recoveryProgress.tokenSig && tokenSig && recoveryProgress.tokenSig === tokenSig) {
        return true;
      }
      if (recoveryProgress.userId && session?.user?.id && recoveryProgress.userId === session.user.id) {
        return true;
      }
      if (recoveryProgress.email && session?.user?.email && recoveryProgress.email.toLowerCase() === (session.user.email || '').toLowerCase()) {
        return true;
      }
      return true;
    }
    if (typeof localStorage !== 'undefined' && (
      localStorage.getItem('srmart_active_recovery_token') ||
      localStorage.getItem('srmart_active_recovery_session')
    )) {
      return true;
    }
  } catch (e) { }
  return false;
}

export function getTokenSignature(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length >= 3 && parts[2]) {
    return parts[2];
  }
  return token.slice(-32);
}

export function decodeJwtPayload(token) {
  try {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length < 2) return null;
    const base64Url = parts[1];
    let base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const padLength = (4 - (base64.length % 4)) % 4;
    if (padLength > 0) {
      base64 += '='.repeat(padLength);
    }
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    return JSON.parse(jsonPayload);
  } catch (e) {
    return null;
  }
}

function split_name(email) {
  if (!email) return 'Student';
  const prefix = email.split('@')[0];
  return prefix.charAt(0).toUpperCase() + prefix.slice(1);
}

export const RECOVERY_LIMITS = {
  MAX_PER_EMAIL_PER_HOUR: 3,
  WINDOW_MS: 60 * 60 * 1000, // 1 hour
};

function normalizeRateLimitEmailKey(email) {
  const raw = String(email || '').trim().toLowerCase();
  const atIdx = raw.lastIndexOf('@');
  if (atIdx <= 0) return raw;
  let local = raw.slice(0, atIdx);
  const domain = raw.slice(atIdx + 1);
  const plusIdx = local.indexOf('+');
  if (plusIdx > 0) {
    local = local.slice(0, plusIdx);
  }
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replace(/\./g, '');
  }
  return `${local}@${domain}`;
}

export function getRecoveryRateLimitStatus(email) {
  // Always purge legacy device-wide global limit keys so they NEVER block accounts in this browser
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      localStorage.removeItem('srmart_recovery_global_history');
      localStorage.removeItem('srmart_latest_recovery_email');
    } catch (e) { }
  }

  const cleanEmail = normalizeRateLimitEmailKey(email);
  if (!cleanEmail || typeof window === 'undefined' || !window.localStorage) {
    return {
      isLimited: false,
      email: cleanEmail,
      count: 0,
      max: RECOVERY_LIMITS.MAX_PER_EMAIL_PER_HOUR,
      remainingAttempts: RECOVERY_LIMITS.MAX_PER_EMAIL_PER_HOUR,
      minutesLeft: 0,
      secondsLeft: 0,
      formattedTimeLeft: '',
    };
  }

  const now = Date.now();
  let emailHistory = [];
  try {
    const raw = localStorage.getItem(`srmart_recovery_history_${cleanEmail}`);
    if (raw) emailHistory = JSON.parse(raw);
  } catch (e) { }

  emailHistory = (Array.isArray(emailHistory) ? emailHistory : []).filter(
    (t) => typeof t === 'number' && now - t < RECOVERY_LIMITS.WINDOW_MS
  );

  // Deduplicate timestamps within 10 seconds of each other
  emailHistory.sort((a, b) => a - b);
  const deduped = [];
  for (const t of emailHistory) {
    if (deduped.length === 0 || t - deduped[deduped.length - 1] > 10000) {
      deduped.push(t);
    }
  }
  if (deduped.length !== emailHistory.length) {
    try {
      localStorage.setItem(`srmart_recovery_history_${cleanEmail}`, JSON.stringify(deduped));
    } catch (e) { }
    emailHistory = deduped;
  }

  const count = Math.min(RECOVERY_LIMITS.MAX_PER_EMAIL_PER_HOUR, emailHistory.length);
  const remainingAttempts = Math.max(0, RECOVERY_LIMITS.MAX_PER_EMAIL_PER_HOUR - count);

  if (count >= RECOVERY_LIMITS.MAX_PER_EMAIL_PER_HOUR) {
    const oldest = Math.min(...emailHistory);
    const msLeft = Math.max(0, (oldest + RECOVERY_LIMITS.WINDOW_MS) - now);
    const totalSeconds = Math.ceil(msLeft / 1000);
    if (totalSeconds <= 0) {
      // 1 hour window has expired for the oldest request! Clean up and reset
      emailHistory = emailHistory.filter((t) => now - t < RECOVERY_LIMITS.WINDOW_MS);
      try {
        localStorage.setItem(`srmart_recovery_history_${cleanEmail}`, JSON.stringify(emailHistory));
        localStorage.removeItem(`srmart_synced_status_recovery_${cleanEmail}`);
      } catch (e) { }
      const freshCount = Math.min(RECOVERY_LIMITS.MAX_PER_EMAIL_PER_HOUR, emailHistory.length);
      return {
        isLimited: false,
        email: cleanEmail,
        count: freshCount,
        max: RECOVERY_LIMITS.MAX_PER_EMAIL_PER_HOUR,
        remainingAttempts: Math.max(0, RECOVERY_LIMITS.MAX_PER_EMAIL_PER_HOUR - freshCount),
        minutesLeft: 0,
        secondsLeft: 0,
        formattedTimeLeft: '',
      };
    }
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    const formattedTimeLeft = m > 0 ? `${m}m ${s}s` : `${s}s`;
    return {
      isLimited: true,
      email: cleanEmail,
      count,
      max: RECOVERY_LIMITS.MAX_PER_EMAIL_PER_HOUR,
      remainingAttempts: 0,
      minutesLeft: Math.ceil(totalSeconds / 60),
      secondsLeft: totalSeconds,
      formattedTimeLeft,
    };
  }

  return {
    isLimited: false,
    email: cleanEmail,
    count,
    max: RECOVERY_LIMITS.MAX_PER_EMAIL_PER_HOUR,
    remainingAttempts,
    minutesLeft: 0,
    secondsLeft: 0,
    formattedTimeLeft: '',
  };
}

export const VERIFICATION_LIMITS = {
  MAX_PER_EMAIL_PER_HOUR: 3,
  WINDOW_MS: 60 * 60 * 1000, // 1 hour
};

export function getVerificationRateLimitStatus(email) {
  const cleanEmail = normalizeRateLimitEmailKey(email);
  if (!cleanEmail || typeof window === 'undefined' || !window.localStorage) {
    return {
      isLimited: false,
      email: cleanEmail,
      count: 0,
      max: VERIFICATION_LIMITS.MAX_PER_EMAIL_PER_HOUR,
      remainingAttempts: VERIFICATION_LIMITS.MAX_PER_EMAIL_PER_HOUR,
      minutesLeft: 0,
    };
  }

  const now = Date.now();
  let emailHistory = [];
  try {
    const raw = localStorage.getItem(`srmart_verification_history_${cleanEmail}`);
    if (raw) emailHistory = JSON.parse(raw);
  } catch (e) { }

  emailHistory = (Array.isArray(emailHistory) ? emailHistory : []).filter(
    (t) => now - t < VERIFICATION_LIMITS.WINDOW_MS
  );

  // Deduplicate timestamps within 30 seconds of each other
  emailHistory.sort((a, b) => a - b);
  const deduped = [];
  for (const t of emailHistory) {
    if (deduped.length === 0 || t - deduped[deduped.length - 1] > 10000) {
      deduped.push(t);
    }
  }
  if (deduped.length !== emailHistory.length) {
    try {
      localStorage.setItem(`srmart_verification_history_${cleanEmail}`, JSON.stringify(deduped));
    } catch (e) { }
    emailHistory = deduped;
  }

  const count = Math.min(VERIFICATION_LIMITS.MAX_PER_EMAIL_PER_HOUR, emailHistory.length);
  const remainingAttempts = Math.max(0, VERIFICATION_LIMITS.MAX_PER_EMAIL_PER_HOUR - count);

  if (count >= VERIFICATION_LIMITS.MAX_PER_EMAIL_PER_HOUR) {
    const oldest = Math.min(...emailHistory);
    const msLeft = Math.max(0, (oldest + VERIFICATION_LIMITS.WINDOW_MS) - now);
    const totalSeconds = Math.ceil(msLeft / 1000);
    if (totalSeconds <= 0) {
      // 1 hour window has expired for the oldest request! Clean up and reset
      emailHistory = emailHistory.filter((t) => now - t < VERIFICATION_LIMITS.WINDOW_MS);
      try {
        localStorage.setItem(`srmart_verification_history_${cleanEmail}`, JSON.stringify(emailHistory));
        localStorage.removeItem(`srmart_synced_status_verification_${cleanEmail}`);
      } catch (e) { }
      const freshCount = Math.min(VERIFICATION_LIMITS.MAX_PER_EMAIL_PER_HOUR, emailHistory.length);
      return {
        isLimited: false,
        email: cleanEmail,
        count: freshCount,
        max: VERIFICATION_LIMITS.MAX_PER_EMAIL_PER_HOUR,
        remainingAttempts: Math.max(0, VERIFICATION_LIMITS.MAX_PER_EMAIL_PER_HOUR - freshCount),
        minutesLeft: 0,
        secondsLeft: 0,
        formattedTimeLeft: '',
      };
    }
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    const formattedTimeLeft = m > 0 ? `${m}m ${s}s` : `${s}s`;
    return {
      isLimited: true,
      email: cleanEmail,
      count,
      max: VERIFICATION_LIMITS.MAX_PER_EMAIL_PER_HOUR,
      remainingAttempts: 0,
      minutesLeft: Math.ceil(totalSeconds / 60),
      secondsLeft: totalSeconds,
      formattedTimeLeft,
    };
  }

  return {
    isLimited: false,
    email: cleanEmail,
    count,
    max: VERIFICATION_LIMITS.MAX_PER_EMAIL_PER_HOUR,
    remainingAttempts,
    minutesLeft: 0,
  };
}

export function recordRecoveryEmailSent(email) {
  const cleanEmail = normalizeRateLimitEmailKey(email);
  if (!cleanEmail || typeof window === 'undefined' || !window.localStorage) return;
  const now = Date.now();
  let emailHistory = [];
  try {
    const raw = localStorage.getItem(`srmart_recovery_history_${cleanEmail}`);
    if (raw) emailHistory = JSON.parse(raw);
  } catch (e) { }

  emailHistory = (Array.isArray(emailHistory) ? emailHistory : []).filter(
    (t) => typeof t === 'number' && now - t < RECOVERY_LIMITS.WINDOW_MS
  );
  const latestTime = emailHistory.length > 0 ? Math.max(...emailHistory) : 0;
  if (now - latestTime > 10000) {
    emailHistory.push(now);
    try {
      localStorage.setItem(`srmart_recovery_history_${cleanEmail}`, JSON.stringify(emailHistory));
      localStorage.setItem(`srmart_recovery_requested_${cleanEmail}`, String(now));
    } catch (e) { }
  }
}

export function recordVerificationEmailSent(email) {
  const cleanEmail = normalizeRateLimitEmailKey(email);
  if (!cleanEmail || typeof window === 'undefined' || !window.localStorage) return;
  const now = Date.now();
  let emailHistory = [];
  try {
    const raw = localStorage.getItem(`srmart_verification_history_${cleanEmail}`);
    if (raw) emailHistory = JSON.parse(raw);
  } catch (e) { }

  emailHistory = (Array.isArray(emailHistory) ? emailHistory : []).filter(
    (t) => now - t < VERIFICATION_LIMITS.WINDOW_MS
  );
  const latestTime = emailHistory.length > 0 ? Math.max(...emailHistory) : 0;
  if (now - latestTime > 10000) {
    emailHistory.push(now);
    try {
      localStorage.setItem(`srmart_verification_history_${cleanEmail}`, JSON.stringify(emailHistory));
    } catch (e) { }
  }
}

/**
 * Reset local rate limit history for a specific email (useful after manual db cleanup)
 */
export function resetLocalRateLimit(email) {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const cleanEmail = normalizeRateLimitEmailKey(email);
  if (!cleanEmail) return;
  try {
    localStorage.removeItem(`srmart_recovery_history_${cleanEmail}`);
    localStorage.removeItem(`srmart_synced_status_recovery_${cleanEmail}`);
    localStorage.removeItem(`srmart_verification_history_${cleanEmail}`);
    localStorage.removeItem(`srmart_synced_status_verification_${cleanEmail}`);
  } catch (e) { }
}

if (typeof window !== 'undefined' && import.meta.env.DEV) {
  window.resetEmailRateLimit = resetLocalRateLimit;
}

/**
 * Synchronize local storage rate limit history with server response
 */
export function applyServerRateLimitToLocal(email, type, data) {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const cleanEmail = normalizeRateLimitEmailKey(email);
  if (!cleanEmail || !data) return;

  const storageKey = type === 'verification'
    ? `srmart_verification_history_${cleanEmail}`
    : `srmart_recovery_history_${cleanEmail}`;

  const now = Date.now();
  let emailHistory = [];
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) emailHistory = JSON.parse(raw);
  } catch (e) { }
  emailHistory = (Array.isArray(emailHistory) ? emailHistory : []).filter((t) => typeof t === 'number' && now - t < 60 * 60 * 1000);

  const rawServerCount = typeof data.count === 'number' ? data.count : (Number(data.count) || 0);
  const count = Math.min(3, Math.max(0, rawServerCount));
  const remainingAttempts = data.remaining_attempts !== undefined
    ? Number(data.remaining_attempts)
    : Math.max(0, 3 - count);
  const isLimited = Boolean(data.is_limited || count >= 3 || remainingAttempts <= 0);
  const minutesLeft = Number(data.minutes_left) || (count >= 3 ? 60 : 0);

  // If server indicates 0 attempts, ensure local history is cleared
  if (count === 0) {
    emailHistory = [];
    try {
      localStorage.setItem(storageKey, JSON.stringify(emailHistory));
    } catch (e) { }
  }

  try {
    // Persist exact authoritative server state for instant sync across tabs & components
    localStorage.setItem(`srmart_synced_status_${type}_${cleanEmail}`, JSON.stringify({
      count,
      max: 3,
      isLimited,
      remainingAttempts,
      minutesLeft,
      updatedAt: now,
    }));
  } catch (e) { }
}

/**
 * Synchronous accessor for the authoritative rate limit status (cache-first + real-time synced)
 */
export function getSyncedRateLimitStatus(email, type = 'recovery') {
  const cleanEmail = normalizeRateLimitEmailKey(email);
  if (!cleanEmail) {
    return { isLimited: false, count: 0, max: 3, remainingAttempts: 3, minutesLeft: 0, secondsLeft: 0, formattedTimeLeft: '', email: '' };
  }

  const localStatus = type === 'verification'
    ? getVerificationRateLimitStatus(cleanEmail)
    : getRecoveryRateLimitStatus(cleanEmail);

  let parsed = null;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = localStorage.getItem(`srmart_synced_status_${type}_${cleanEmail}`);
      if (raw) {
        parsed = JSON.parse(raw);
      }
    } catch (e) { }
  }

  const now = Date.now();
  const elapsedMs = parsed && parsed.updatedAt ? now - parsed.updatedAt : Infinity;
  const isServerFresh = elapsedMs < 60 * 60 * 1000;

  const serverCount = (isServerFresh && parsed && typeof parsed.count === 'number')
    ? Math.min(3, Math.max(0, Number(parsed.count) || 0))
    : 0;
  const serverIsLimited = Boolean(isServerFresh && parsed && (parsed.isLimited || serverCount >= 3));

  const localCount = Math.min(3, Math.max(0, Number(localStatus.count) || 0));
  const localIsLimited = Boolean(localStatus.isLimited || localCount >= 3);

  // Calculate remaining seconds for lockout countdown
  const serverBaseSeconds = parsed && parsed.minutesLeft ? parsed.minutesLeft * 60 : 3600;
  const serverSecondsLeft = isServerFresh ? Math.max(0, Math.ceil(serverBaseSeconds - (elapsedMs / 1000))) : 0;
  const effectiveSecondsLeft = localStatus.secondsLeft > 0 ? localStatus.secondsLeft : serverSecondsLeft;

  // If 1-hour window expired on both server and local, clean up and reset
  if (effectiveSecondsLeft <= 0 && (serverIsLimited || localIsLimited)) {
    if (typeof window !== 'undefined' && window.localStorage) {
      try { localStorage.removeItem(`srmart_synced_status_${type}_${cleanEmail}`); } catch (e) { }
    }
    return {
      isLimited: false,
      count: 0,
      max: 3,
      remainingAttempts: 3,
      minutesLeft: 0,
      secondsLeft: 0,
      formattedTimeLeft: '',
      email: cleanEmail,
    };
  }

  // Effective count is the maximum of server and local counts (capped at 3)
  const isLimited = Boolean((serverIsLimited || localIsLimited || serverCount >= 3 || localCount >= 3) && effectiveSecondsLeft > 0);
  const effectiveCount = isLimited ? 3 : Math.min(3, Math.max(serverCount, localCount));
  const remainingAttempts = isLimited ? 0 : Math.max(0, 3 - effectiveCount);

  const m = Math.floor(effectiveSecondsLeft / 60);
  const s = effectiveSecondsLeft % 60;
  const formattedTimeLeft = isLimited ? (localStatus.formattedTimeLeft || (m > 0 ? `${m}m ${s}s` : `${s}s`)) : '';

  return {
    isLimited,
    count: effectiveCount,
    max: 3,
    remainingAttempts,
    minutesLeft: isLimited ? Math.ceil(effectiveSecondsLeft / 60) : 0,
    secondsLeft: isLimited ? effectiveSecondsLeft : 0,
    formattedTimeLeft,
    email: cleanEmail,
  };
}

/**
 * Fetch authoritative cross-device rate limit status from Supabase
 */
export async function fetchServerRateLimit(email, type = 'recovery') {
  const cleanEmail = normalizeRateLimitEmailKey(email);
  if (!cleanEmail) {
    return { isLimited: false, count: 0, max: 3, remainingAttempts: 3, minutesLeft: 0 };
  }

  const localStatus = type === 'verification'
    ? getVerificationRateLimitStatus(cleanEmail)
    : getRecoveryRateLimitStatus(cleanEmail);

  if (!isSupabaseConfigured || !supabase) {
    return localStatus;
  }

  try {
    const { data, error } = await supabase.rpc('check_email_rate_limit', {
      p_email: cleanEmail,
      p_type: type,
    });

    if (error) throw error;
    if (data && typeof data === 'object') {
      applyServerRateLimitToLocal(cleanEmail, type, data);
      const isLimited = Boolean(data.is_limited || data.allowed === false);
      const count = Number(data.count) || 0;
      const remainingAttempts = data.remaining_attempts !== undefined ? Number(data.remaining_attempts) : Math.max(0, 3 - count);
      return {
        isLimited,
        email: cleanEmail,
        count,
        max: data.max || 3,
        remainingAttempts,
        minutesLeft: data.minutes_left || 0,
      };
    }
    if (error) {
      throw error;
    }
  } catch (e) {
    try {
      if (type === 'recovery') {
        const { data: recData, error: recError } = await supabase.rpc('check_recovery_rate_limit', {
          p_email: cleanEmail,
        });
        if (!recError && recData && typeof recData === 'object') {
          applyServerRateLimitToLocal(cleanEmail, type, recData);
          const isLimited = Boolean(recData.is_limited || recData.allowed === false);
          const count = Number(recData.count) || 0;
          return {
            isLimited,
            email: cleanEmail,
            count,
            max: recData.max || 3,
            remainingAttempts: recData.remaining_attempts !== undefined ? Number(recData.remaining_attempts) : Math.max(0, 3 - count),
            minutesLeft: recData.minutes_left || 0,
          };
        }
      }
    } catch (e2) { }
  }

  return localStatus;
}

/**
 * Record an email send attempt on the server and broadcast real-time update to all active devices
 */
export async function recordServerRateLimit(email, type = 'recovery') {
  const cleanEmail = normalizeRateLimitEmailKey(email);
  if (!cleanEmail) return { allowed: false, count: 0, isLimited: true, minutesLeft: 60 };

  // 1. Immediately record in local storage
  if (type === 'verification') {
    recordVerificationEmailSent(cleanEmail);
  } else {
    recordRecoveryEmailSent(cleanEmail);
  }

  if (!isSupabaseConfigured || !supabase) {
    const local = type === 'verification' ? getVerificationRateLimitStatus(cleanEmail) : getRecoveryRateLimitStatus(cleanEmail);
    return {
      allowed: !local.isLimited,
      isLimited: local.isLimited,
      count: local.count,
      max: local.max || 3,
      remainingAttempts: local.remainingAttempts,
      minutesLeft: local.minutesLeft,
    };
  }

  // 2. Record on server
  let result = null;
  try {
    const { data, error } = await supabase.rpc('record_email_rate_limit', {
      p_email: cleanEmail,
      p_type: type,
    });
    if (error) throw error;
    if (data && typeof data === 'object') {
      applyServerRateLimitToLocal(cleanEmail, type, data);
      const count = Math.min(3, Math.max(0, Number(data.count) || 0));
      const remainingAttempts = data.remaining_attempts !== undefined ? Number(data.remaining_attempts) : Math.max(0, 3 - count);
      const isLimited = Boolean(data.is_limited || data.allowed === false || count >= 3 || remainingAttempts <= 0);
      result = {
        allowed: data.allowed !== false && !isLimited,
        isLimited,
        count,
        max: data.max || 3,
        remainingAttempts,
        minutesLeft: data.minutes_left || 0,
      };
    }
  } catch (e) {
    try {
      if (type === 'recovery') {
        await supabase.rpc('record_recovery_attempt', { p_email: cleanEmail });
      }
    } catch (e2) { }
  }

  if (!result) {
    const local = type === 'verification' ? getVerificationRateLimitStatus(cleanEmail) : getRecoveryRateLimitStatus(cleanEmail);
    result = {
      allowed: !local.isLimited,
      isLimited: local.isLimited,
      count: local.count,
      max: local.max || 3,
      remainingAttempts: local.remainingAttempts,
      minutesLeft: local.minutesLeft,
    };
  }

  // 3. Broadcast real-time event across devices (mobile <-> PC)
  try {
    const cleanChanName = `rate_sync_${cleanEmail.replace(/[^a-zA-Z0-9]/g, '_')}`;
    const broadcastChan = supabase.channel(cleanChanName, { config: { broadcast: { self: false } } });
    let cleanedUp = false;
    const cleanupRateChan = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      try {
        if (typeof supabase.removeChannel === 'function') {
          supabase.removeChannel(broadcastChan);
        } else {
          broadcastChan.unsubscribe();
        }
      } catch (e) { }
    };
    const safetyTimer = setTimeout(cleanupRateChan, 5000);
    broadcastChan.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        broadcastChan.send({
          type: 'broadcast',
          event: 'email_sent',
          payload: { email: cleanEmail, rateType: type, timestamp: Date.now(), status: result },
        }).catch(() => {}).finally(() => {
          clearTimeout(safetyTimer);
          setTimeout(cleanupRateChan, 1500);
        });
      } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        clearTimeout(safetyTimer);
        cleanupRateChan();
      }
    });
  } catch (e) { }

  return result;
}

/**
 * No-op client rollback stub (server rate limit cancellation is restricted to service_role).
 */
export async function cancelServerRateLimit() {
  return;
}


