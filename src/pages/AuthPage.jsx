import React, { useState, useEffect, useRef } from 'react';
import { useMarketplace } from '../context/MarketplaceContext';
import { useSEO } from '../hooks/useSEO';
import { normalizeError } from '../utils/errorHandler';
import { isGoogleAvatar } from '../utils/avatarUtils';
import { supabase } from '../lib/supabaseClient';
import { decodeJwtPayload, getTokenSignature, getRecoveryRateLimitStatus, getVerificationRateLimitStatus, getSyncedRateLimitStatus, applyServerRateLimitToLocal, fetchServerRateLimit, isRecoverySession, recordRecoveryEmailSent, isValidEmail } from '../services/authService';

let gsiInitializedClientId = null;
let activeGsiHandler = null;

const safeStorage = {
  getItem: (key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key, val) => {
    try {
      localStorage.setItem(key, val);
    } catch {}
  },
  removeItem: (key) => {
    try {
      localStorage.removeItem(key);
    } catch {}
  },
};

const safeSession = {
  getItem: (key) => {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key, val) => {
    try {
      sessionStorage.setItem(key, val);
    } catch {}
  },
  removeItem: (key) => {
    try {
      sessionStorage.removeItem(key);
    } catch {}
  },
};

const purgeAllRecoveryFlags = () => {
  safeSession.removeItem('srmart_initial_recovery_token');
  safeSession.removeItem('isRecoveryTabOwner');
  safeSession.removeItem('isPasswordRecovery');
  safeSession.removeItem('recoveryEmail');
  safeSession.removeItem('srmart_login_flash_success');
  safeSession.removeItem('srmart_login_flash_error');
  safeSession.removeItem('srmart_recovery_stage');
  safeSession.removeItem('srmart_is_forgot_password');
  safeSession.removeItem('srmart_forgot_email');
  safeSession.removeItem('srmart_prevent_auto_login_after_reset');
  safeStorage.removeItem('srmart_active_recovery_token');
  safeStorage.removeItem('srmart_active_recovery_session');
  safeStorage.removeItem('srmart_recovery_in_progress');
};

export default function AuthPage({ currentPath, onNavigate }) {
  const isInitialRegister = currentPath === '/register' || currentPath === '/signup';
  const [isRegister, setIsRegister] = useState(isInitialRegister);
  const [showPassword, setShowPassword] = useState(false);
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [showRegConfirmPassword, setShowRegConfirmPassword] = useState(false);

  // Password Recovery States (Clean Supabase Auth Recovery Flow)
  const isRecoveryIncoming = typeof window !== 'undefined' && (
    (currentPath && currentPath.includes('type=recovery')) ||
    window.location.search.includes('type=recovery') ||
    window.location.hash.includes('type=recovery') ||
    (typeof sessionStorage !== 'undefined' && (sessionStorage.getItem('isPasswordRecovery') === 'true' || sessionStorage.getItem('isRecoveryTabOwner') === 'true'))
  );

  const isTokenAlreadyUsedSync = (() => {
    if (typeof window === 'undefined') return false;
    try {
      const hash = window.location.hash || '';
      const search = window.location.search || '';
      const urlParams = new URLSearchParams(search);
      const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.substring(1) : hash);

      // CRITICAL: A used/expired recovery error can ONLY appear if a recovery link was actually clicked / visited in the URL!
      const hasRecoveryInUrl =
        (currentPath && currentPath.includes('type=recovery')) ||
        search.includes('type=recovery') ||
        hash.includes('type=recovery') ||
        search.includes('access_token') ||
        hash.includes('access_token') ||
        urlParams.get('error_code') === 'otp_expired' ||
        hashParams.get('error_code') === 'otp_expired';

      if (!hasRecoveryInUrl) {
        return false;
      }

      const rawToken = hashParams.get('access_token') || urlParams.get('access_token') || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('srmart_initial_recovery_token') : null);
      if (rawToken) {
        const tokenSig = getTokenSignature(rawToken);
        const usedKey = `srmart_used_recovery_${tokenSig}`;
        if (localStorage.getItem(usedKey)) {
          return true;
        }
      }

      // Check if this recovery link was superseded by a newer recovery request
      const reqParam = urlParams.get('req_t') || hashParams.get('req_t') || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('srmart_recovery_link_timestamp') : null);
      const latestReqTime = Number(localStorage.getItem('srmart_latest_recovery_request_time') || 0);
      if (reqParam && latestReqTime > 0) {
        const linkReqTime = Number(reqParam);
        if (linkReqTime > 0 && linkReqTime < latestReqTime - 45000) {
          return true;
        }
      }

      if (rawToken) {
        const jwt = decodeJwtPayload(rawToken);
        const nowSec = Math.floor(Date.now() / 1000);
        if (jwt?.exp && nowSec > jwt.exp) {
          return true;
        }
        if (jwt?.iat) {
          if (nowSec - jwt.iat > 3600) {
            return true;
          }
        }
      }

      const hasUrlError = Boolean(
        urlParams.get('error') || hashParams.get('error') ||
        urlParams.get('error_code') || hashParams.get('error_code')
      );
      const isRecoveryContext =
        search.includes('type=recovery') || hash.includes('type=recovery') ||
        urlParams.get('error_code') === 'otp_expired' || hashParams.get('error_code') === 'otp_expired' ||
        (hashParams.get('error_description') || urlParams.get('error_description') || '').toLowerCase().includes('otp');

      if (hasUrlError && isRecoveryContext) {
        return true;
      }
    } catch (e) {}
    return false;
  })();

  const [isForgotPassword, setIsForgotPassword] = useState(() => {
    if (isTokenAlreadyUsedSync) return false;
    const savedStage = safeSession.getItem('srmart_recovery_stage');
    if (savedStage === 'confirm' && safeSession.getItem('srmart_forgot_email')) {
      return true;
    }
    if (currentPath === '/forgot-password') return true;
    if ((currentPath && currentPath.includes('type=recovery')) || currentPath === '/login' || currentPath === '/register' || currentPath === '/signup') {
      return Boolean(isRecoveryIncoming);
    }
    return Boolean(isRecoveryIncoming);
  });
  const [recoveryStage, setRecoveryStage] = useState(() => {
    if (isTokenAlreadyUsedSync) return 'request';
    if (isRecoveryIncoming) return 'reset';
    const savedStage = safeSession.getItem('srmart_recovery_stage');
    if (savedStage === 'confirm' && safeSession.getItem('srmart_forgot_email')) {
      return 'confirm';
    }
    if (currentPath === '/forgot-password') {
      return savedStage === 'confirm' ? 'confirm' : 'request';
    }
    if (currentPath && currentPath.includes('type=recovery')) return isRecoveryIncoming ? 'reset' : 'request';
    if ((currentPath === '/login' || currentPath === '/register') && !isRecoveryIncoming) return 'request';
    return isRecoveryIncoming ? 'reset' : 'request';
  });
  const [forgotEmail, setForgotEmail] = useState(() => {
    return safeSession.getItem('srmart_forgot_email') || '';
  });
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const getEmailCooldown = (email, type = 'recovery') => {
    if (!email || typeof window === 'undefined') return 0;
    try {
      const clean = email.trim().toLowerCase();
      const lastReq = Number(
        localStorage.getItem(`srmart_${type}_requested_${clean}`) || 0
      );
      if (lastReq > 0) {
        const elapsed = Math.floor((Date.now() - lastReq) / 1000);
        if (elapsed < 60) {
          return 60 - elapsed;
        }
      }
    } catch (e) {}
    return 0;
  };

  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingAuthRef = useRef(false);
  const isResendingVerificationRef = useRef(false);
  const isUpdatingPasswordRef = useRef(false);
  const authRedirectTimerRef = useRef(null);
  useEffect(() => {
    return () => {
      if (authRedirectTimerRef.current) {
        clearTimeout(authRedirectTimerRef.current);
      }
    };
  }, []);
  const isSubmittingRecoveryRef = useRef(false);
  const isCancellingRecoveryRef = useRef(false);
  const hasShownSessionEstablishedToastRef = useRef(false);

  // Synchronize recovery input state with sessionStorage so reloads & tab switching keep current view
  useEffect(() => {
    if (forgotEmail) {
      safeSession.setItem('srmart_forgot_email', forgotEmail);
    }
  }, [forgotEmail]);

  useEffect(() => {
    if (recoveryStage === 'confirm') {
      safeSession.setItem('srmart_recovery_stage', 'confirm');
      safeSession.setItem('srmart_is_forgot_password', 'true');
    }
  }, [recoveryStage]);

  // Guarantee auth page always renders at the very top scroll position (0,0) when entering the page
  useEffect(() => {
    const scrollToTop = () => {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      if (document.documentElement) document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
      const root = document.getElementById('root');
      if (root) root.scrollTop = 0;
    };

    try {
      sessionStorage.removeItem('srmart_scroll_/login');
      sessionStorage.removeItem('srmart_scroll_/register');
      sessionStorage.removeItem('srmart_scroll_/forgot-password');
    } catch (e) {}

    scrollToTop();
    const rAF = requestAnimationFrame(scrollToTop);
    const t1 = setTimeout(scrollToTop, 40);
    const t2 = setTimeout(scrollToTop, 120);

    return () => {
      cancelAnimationFrame(rAF);
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [currentPath, isForgotPassword]);

  const getSafeInitialPage = () => {
    const candidates = [
      safeSession.getItem('authRedirectUrl'),
      safeSession.getItem('srmart_auth_entry_path'),
      safeSession.getItem('srmart_prev_path'),
      safeSession.getItem('srmart_initial_open_page'),
    ];
    for (const cand of candidates) {
      if (cand && typeof cand === 'string') {
        const cleanStored = cand.split('?')[0];
        const isStoredAuth = cleanStored === '/login' || cleanStored === '/register' || cleanStored === '/signup' || cleanStored === '/auth' || cleanStored === '/forgot-password';
        if (!isStoredAuth && cand.startsWith('/') && !cand.startsWith('//') && !cand.includes('://')) {
          return cand;
        }
      }
    }
    return '/';
  };

  const handleNav = (path, e, options = {}) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (typeof onNavigate === 'function') {
      onNavigate(path, options);
    } else if (typeof window !== 'undefined') {
      if (options && options.replace) {
        window.history.replaceState({}, '', path);
      } else {
        window.history.pushState({}, '', path);
      }
      window.dispatchEvent(new Event('popstate'));
    }
  };



  const { loginUser, registerUser, resendVerificationEmail, loginWithGoogle, loginWithGoogleIdToken, logoutUser, currentUser, isSupabaseConfigured, sendPasswordResetEmail, updateUserPassword, cancelPasswordRecovery, isPasswordRecoveryMode, setIsPasswordRecoveryMode, showToast } = useMarketplace();

  useSEO({
    title: (recoveryStage === 'reset' || isPasswordRecoveryMode)
      ? 'Reset Password — Srmart'
      : isForgotPassword
        ? 'Forgot Password — Srmart'
        : isRegister
          ? 'Create Account — Srmart'
          : 'Sign In — Srmart',
    canonicalPath: isForgotPassword ? '/forgot-password' : (currentPath || '/login'),
    noindex: true,
  });

  // Form states
  const [loginEmail, setLoginEmail] = useState(() => {
    return safeSession.getItem('srmart_last_recovery_email') || '';
  });
  const [loginPassword, setLoginPassword] = useState('');

  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regDepartment, setRegDepartment] = useState('CTech Department');
  const [regYear, setRegYear] = useState('1st Year');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');

  const [errorMessage, setErrorMessage] = useState(() => {
    const hash = typeof window !== 'undefined' ? window.location.hash || '' : '';
    const search = typeof window !== 'undefined' ? window.location.search || '' : '';
    const hasRecoveryInUrl =
      (currentPath && currentPath.includes('type=recovery')) ||
      search.includes('type=recovery') ||
      hash.includes('type=recovery') ||
      search.includes('access_token') ||
      hash.includes('access_token');

    // If an incoming recovery URL is detected and it is not already used/invalid:
    // Any prior login flash error from previous attempts is stale and must be discarded!
    if (hasRecoveryInUrl && !isTokenAlreadyUsedSync) {
      safeSession.removeItem('srmart_login_flash_error');
      safeSession.removeItem('srmart_has_exited_set_password');
      return '';
    }

    if (hasRecoveryInUrl && isTokenAlreadyUsedSync) {
      const urlParams = new URLSearchParams(search);
      const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.substring(1) : hash);
      const reqParam = urlParams.get('req_t') || hashParams.get('req_t') || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('srmart_recovery_link_timestamp') : null);
      const latestReqTime = Number(localStorage.getItem('srmart_latest_recovery_request_time') || 0);
      const rawToken = hashParams.get('access_token') || urlParams.get('access_token') || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('srmart_initial_recovery_token') : null);
      let isSupersededOrExpired = false;
      if (reqParam && latestReqTime > 0 && Number(reqParam) < latestReqTime - 45000) {
        isSupersededOrExpired = true;
      }
      if (rawToken) {
        const jwt = decodeJwtPayload(rawToken);
        const nowSec = Math.floor(Date.now() / 1000);
        if (jwt?.iat && (nowSec - jwt.iat > 3600)) {
          isSupersededOrExpired = true;
        }
      }
      const isOtpExp =
        isSupersededOrExpired ||
        hashParams.get('error_code') === 'otp_expired' ||
        urlParams.get('error_code') === 'otp_expired' ||
        (hashParams.get('error_description') || urlParams.get('error_description') || '').toLowerCase().includes('expired');
      if (isOtpExp) {
        return 'Your password reset link has expired (valid for 1 hour only). Please request a new one.';
      }
      return 'This password reset link has already been used or is no longer valid. Please sign in or request a new one.';
    }

    const flash = safeSession.getItem('srmart_login_flash_error');
    if (flash) {
      safeSession.removeItem('srmart_login_flash_error');
      return flash;
    }
    return '';
  });
  const [errorShakeKey, setErrorShakeKey] = useState(0);
  const [successMessage, setSuccessMessage] = useState(() => {
    if (isTokenAlreadyUsedSync) return '';
    const flash = safeSession.getItem('srmart_login_flash_success');
    if (flash) {
      safeSession.removeItem('srmart_login_flash_success');
      return flash;
    }
    const savedStage = safeSession.getItem('srmart_recovery_stage');
    if (savedStage === 'confirm') {
      return safeSession.getItem('srmart_recovery_success_msg') || 'If an account exists with this email, a password recovery link has been sent to your inbox.';
    }
    if ((isRecoveryIncoming || safeSession.getItem('isPasswordRecovery') === 'true') && !isTokenAlreadyUsedSync) {
      return 'Secure recovery session established. Please set your new password below.';
    }
    return '';
  });
  const [unconfirmedEmailPending, setUnconfirmedEmailPending] = useState(() => {
    return safeSession.getItem('srmart_unconfirmed_email') || null;
  });
  const verificationEmail = (unconfirmedEmailPending || (isRegister ? regEmail : loginEmail) || '').trim().toLowerCase();
  const resendCooldown = getEmailCooldown(verificationEmail, 'verification');
  const startVerificationCooldown = email => {
    try { localStorage.setItem(`srmart_verification_requested_${email}`, String(Date.now())); } catch {}
  };
  const [isResendingVerification, setIsResendingVerification] = useState(false);
  const [resendNotice, setResendNotice] = useState('');
  const [rateLimitSyncTick, setRateLimitSyncTick] = useState(0);
  const [clockTick, setClockTick] = useState(0);
  const needsCountdownTick = Boolean(isForgotPassword || unconfirmedEmailPending || isRegister);
  useEffect(() => {
    if (!needsCountdownTick) return;
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        setClockTick((t) => (t + 1) % 1000000);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [needsCountdownTick]);


  // Cross-device synchronization for resend / recovery limits between mobile and PC (debounced to avoid egress spam while typing)
  useEffect(() => {
    const activeEmail = (
      (isForgotPassword ? forgotEmail : null) ||
      unconfirmedEmailPending ||
      (isRegister ? regEmail : loginEmail) ||
      forgotEmail ||
      ''
    ).trim().toLowerCase();

    if (!activeEmail || !isValidEmail(activeEmail)) return;

    let isMounted = true;
    let channel = null;

    const timer = setTimeout(() => {
      const syncType = isForgotPassword ? 'recovery' : 'verification';

      // 1. Fetch live authoritative rate limit from server
      fetchServerRateLimit(activeEmail, syncType).then((res) => {
        if (isMounted && res) {
          setRateLimitSyncTick((prev) => prev + 1);
        }
      }).catch(() => {});

      // 2. Real-time multi-device sync: if another device sends a link, update immediately
      try {
        if (supabase && typeof supabase.channel === 'function') {
          const cleanChanName = `rate_sync_${activeEmail.replace(/[^a-zA-Z0-9]/g, '_')}`;
          channel = supabase.channel(cleanChanName, { config: { broadcast: { self: false } } });
          channel.on('broadcast', { event: 'email_sent' }, (payload) => {
            if (!isMounted) return;
            if (payload?.payload?.status) {
              applyServerRateLimitToLocal(activeEmail, syncType, payload.payload.status);
              setRateLimitSyncTick((prev) => prev + 1);
            }
            fetchServerRateLimit(activeEmail, syncType).then(() => {
              if (isMounted) setRateLimitSyncTick((prev) => prev + 1);
            }).catch(() => {});
          }).subscribe();
        }
      } catch (e) {}
    }, 400);

    return () => {
      isMounted = false;
      clearTimeout(timer);
      if (channel) {
        try {
          if (typeof supabase.removeChannel === 'function') {
            supabase.removeChannel(channel);
          } else {
            channel.unsubscribe();
          }
        } catch (e) {}
      }
    };
  }, [forgotEmail, unconfirmedEmailPending, loginEmail, regEmail, recoveryStage, isForgotPassword, isRegister]);

  // When an active hourly limit countdown hits 0s, automatically re-sync with server and reset UI
  const wasHourlyLimitedRef = useRef(false);
  useEffect(() => {
    const targetEmail = (
      (isForgotPassword ? forgotEmail : null) ||
      unconfirmedEmailPending ||
      (isRegister ? regEmail : loginEmail) ||
      ''
    ).trim().toLowerCase();
    if (!targetEmail || !isValidEmail(targetEmail)) return;

    const status = getSyncedRateLimitStatus(targetEmail, isForgotPassword ? 'recovery' : 'verification');
    if (status.isLimited && (status.secondsLeft > 0 || status.minutesLeft > 0)) {
      wasHourlyLimitedRef.current = true;
    } else if (wasHourlyLimitedRef.current && (!status.isLimited || status.secondsLeft <= 0)) {
      wasHourlyLimitedRef.current = false;
      fetchServerRateLimit(targetEmail, isForgotPassword ? 'recovery' : 'verification').then(() => {
        setRateLimitSyncTick((prev) => prev + 1);
      }).catch(() => {});
    }
  }, [clockTick, forgotEmail, isForgotPassword, isRegister, loginEmail, regEmail, unconfirmedEmailPending]);

  const handleResendVerification = async () => {
    if (isResendingVerificationRef.current || isResendingVerification) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showError("You're offline. Please check your internet connection.");
      return;
    }
    const targetEmail = verificationEmail;
    if (!targetEmail) {
      showError('Please enter your email address to resend the activation link.');
      return;
    }
    if (!isValidEmail(targetEmail)) {
      showError('Please enter a valid email address (e.g. user@gmail.com).');
      return;
    }
    if (resendCooldown > 0) {
      showError(`Please wait ${resendCooldown} seconds before requesting another activation link.`);
      return;
    }

    isResendingVerificationRef.current = true;
    try {
      setIsResendingVerification(true);
      const status = await fetchServerRateLimit(targetEmail, 'verification');
      if (status.isLimited) {
        showError(`Hourly limit reached: 3 verification emails have already been sent to ${targetEmail} in the last hour. Please check your Spam / Junk folder or try again in ${status.minutesLeft} minute${status.minutesLeft > 1 ? 's' : ''}.`);
        setRateLimitSyncTick((prev) => prev + 1);
        return;
      }

      setErrorMessage('');
      setResendNotice('');
      const res = await resendVerificationEmail(targetEmail);
      startVerificationCooldown(targetEmail);
      setResendNotice('Fresh activation link sent! Check your inbox & spam.');
      setRateLimitSyncTick((prev) => prev + 1);
      if (showToast) {
        showToast({
          type: 'success',
          title: 'Activation Link Sent',
          message: `Activation link sent to ${targetEmail}`,
        });
      }
    } catch (err) {
      const norm = normalizeError(err, 'auth');
      if (!norm.isNetwork && !norm.message?.toLowerCase().includes('offline')) {
        startVerificationCooldown(targetEmail);
      }
      showError(norm.userMessage || norm.message || String(err?.message || err));
    } finally {
      isResendingVerificationRef.current = false;
      setIsResendingVerification(false);
    }
  };

  const showError = (msg) => {
    if (!msg) return;
    const cleanMsg = typeof msg === 'string' ? msg : msg?.userMessage || msg?.message || String(msg);
    setErrorMessage(cleanMsg);
    setSuccessMessage('');
    safeSession.removeItem('srmart_recovery_success_msg');
    setErrorShakeKey((prev) => prev + 1);
  };

  useEffect(() => {
    const hash = typeof window !== 'undefined' ? window.location.hash || '' : '';
    const search = typeof window !== 'undefined' ? window.location.search || '' : '';
    const isRecoveryFlow =
      Boolean(isPasswordRecoveryMode && !isTokenAlreadyUsedSync) ||
      recoveryStage === 'reset' ||
      recoveryStage === 'confirm' ||
      Boolean(currentPath && currentPath.includes('type=recovery')) ||
      Boolean((search.includes('type=recovery') || hash.includes('type=recovery')) && !isTokenAlreadyUsedSync) ||
      safeSession.getItem('isPasswordRecovery') === 'true' ||
      safeSession.getItem('isRecoveryTabOwner') === 'true';

    const isLoginFlash = safeSession.getItem('srmart_login_flash_success');
    const isGoogleAuth =
      safeSession.getItem('srmart_pending_google_auth') === 'true' ||
      currentUser?.app_metadata?.provider === 'google' ||
      currentUser?.identities?.some((id) => id.provider === 'google');

    if (currentUser && !isRecoveryFlow && !isLoginFlash) {
      const isProfileIncomplete =
        !currentUser.department ||
        currentUser.department === 'Engineering' ||
        currentUser.department === '—' ||
        !currentUser.year ||
        currentUser.year === 'Student' ||
        currentUser.year === '—';

      if (isGoogleAuth && isProfileIncomplete) {
        safeSession.removeItem('srmart_pending_google_auth');
        handleNav('/myspace?edit=true', null, { replace: true });
      } else {
        const dest = getSafeInitialPage();
        handleNav(dest, null, { replace: true });
      }
    }
  }, [currentUser, isForgotPassword, recoveryStage, isPasswordRecoveryMode, currentPath, isTokenAlreadyUsedSync, onNavigate]);

  useEffect(() => {
    const isReg = currentPath === '/register' || currentPath === '/signup';
    setIsRegister(isReg);

    const hash = window.location.hash || '';
    const search = window.location.search || '';
    const hasIncomingRecoveryToken =
      (hash.includes('type=recovery') || search.includes('type=recovery') || (currentPath && currentPath.includes('type=recovery')) || safeSession.getItem('isRecoveryTabOwner') === 'true') &&
      !isTokenAlreadyUsedSync;

    const isRecoveryActive =
      isPasswordRecoveryMode ||
      recoveryStage === 'reset' ||
      safeSession.getItem('isPasswordRecovery') === 'true' ||
      safeSession.getItem('isRecoveryTabOwner') === 'true';

    const hasActiveConfirmSession =
      recoveryStage === 'confirm' ||
      (safeSession.getItem('srmart_recovery_stage') === 'confirm' && Boolean(safeSession.getItem('srmart_forgot_email')));

    if (currentPath && currentPath.includes('type=recovery')) {
      if (!isTokenAlreadyUsedSync && !isCancellingRecoveryRef.current) {
        setIsForgotPassword(true);
        setRecoveryStage('reset');
        safeSession.setItem('isPasswordRecovery', 'true');
        safeSession.setItem('isRecoveryTabOwner', 'true');
        safeSession.removeItem('srmart_has_exited_set_password');
        if (setIsPasswordRecoveryMode) {
          setIsPasswordRecoveryMode(true);
        }
        setErrorMessage('');
        safeSession.removeItem('srmart_login_flash_error');
        setSuccessMessage('Secure recovery session established. Please set your new password below.');
      }
    } else if (currentPath === '/forgot-password') {
      setIsForgotPassword(true);
      const savedStage = safeSession.getItem('srmart_recovery_stage');
      if (savedStage === 'confirm') {
        setRecoveryStage('confirm');
      }
    } else if (currentPath === '/login' && !hasIncomingRecoveryToken && !isRecoveryActive && !hasActiveConfirmSession) {
      safeSession.removeItem('srmart_is_forgot_password');
      safeSession.removeItem('srmart_recovery_stage');
      safeSession.removeItem('srmart_forgot_email');
      safeSession.removeItem('isPasswordRecovery');
      safeSession.removeItem('recoveryEmail');
      safeStorage.removeItem('srmart_active_recovery_token');
      safeStorage.removeItem('srmart_active_recovery_session');
      if (setIsPasswordRecoveryMode) {
        setIsPasswordRecoveryMode(false);
      }
      setIsForgotPassword(false);
      setRecoveryStage('request');
      setIsRegister(false);
      const flashErr = safeSession.getItem('srmart_login_flash_error');
      if (flashErr) {
        safeSession.removeItem('srmart_login_flash_error');
        showError(flashErr);
      }
      const flash = safeSession.getItem('srmart_login_flash_success');
      if (flash) {
        safeSession.removeItem('srmart_login_flash_success');
        setSuccessMessage(flash);
      } else {
        setSuccessMessage((prev) =>
          prev && (prev.includes('recovery') || prev.includes('password below')) ? '' : prev
        );
      }
    } else if (currentPath === '/login' && hasActiveConfirmSession) {
      safeSession.removeItem('srmart_is_forgot_password');
      safeSession.removeItem('srmart_recovery_stage');
      safeSession.removeItem('srmart_forgot_email');
      setIsForgotPassword(false);
      setRecoveryStage('request');
      setIsRegister(false);
    } else if (isReg) {
      if (!hasActiveConfirmSession && !hasIncomingRecoveryToken && !isRecoveryActive) {
        safeSession.removeItem('srmart_is_forgot_password');
        safeSession.removeItem('srmart_recovery_stage');
        safeSession.removeItem('srmart_forgot_email');
        safeSession.removeItem('isPasswordRecovery');
        safeSession.removeItem('recoveryEmail');
        safeStorage.removeItem('srmart_active_recovery_token');
        safeStorage.removeItem('srmart_active_recovery_session');
        if (setIsPasswordRecoveryMode) {
          setIsPasswordRecoveryMode(false);
        }
        setIsForgotPassword(false);
        setRecoveryStage('request');
      } else {
        setIsForgotPassword(false);
      }
    }

    if (isUpdatingPasswordRef.current || recoveryStage === 'success') {
      return;
    }

    // A normally authenticated logged-in user must NEVER have their session wiped by recovery error checks!
    if (currentUser && !isPasswordRecoveryMode && safeSession.getItem('isPasswordRecovery') !== 'true') {
      return;
    }

    // Check for Supabase error returned in URL hash or search (e.g. otp_expired, access_denied)
    const urlParams = new URLSearchParams(search);
    const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.substring(1) : hash);
    const errorParam = urlParams.get('error') || hashParams.get('error');
    const errorCode = urlParams.get('error_code') || hashParams.get('error_code');
    const errorDesc = urlParams.get('error_description') || hashParams.get('error_description');

    if (errorParam || errorCode || errorDesc) {
      const isRecoveryContext =
        search.includes('type=recovery') || hash.includes('type=recovery') ||
        errorCode === 'otp_expired' ||
        (errorDesc || '').toLowerCase().includes('otp') ||
        (errorDesc || '').toLowerCase().includes('recovery');

      if (isRecoveryContext) {
        const now = Date.now();
        const reqParam = urlParams.get('req_t') || hashParams.get('req_t') || safeSession.getItem('srmart_recovery_link_timestamp');
        const reqTime = Number(reqParam || 0);
        const latestReqTime = Number(safeStorage.getItem('srmart_latest_recovery_request_time') || 0);

        // If requested over 1 hour ago or superseded by a newer request, it is expired.
        const isExpiredByTime = reqTime > 0 && (now - reqTime > 3600 * 1000);
        const isSuperseded = Boolean(latestReqTime > 0 && reqTime > 0 && reqTime < latestReqTime - 45000);
        const isOtpExp =
          errorCode === 'otp_expired' ||
          (errorDesc || '').toLowerCase().includes('expired') ||
          isExpiredByTime ||
          isSuperseded;

        if (isOtpExp) {
          showError('Your password reset link has expired (valid for 1 hour only). Please request a new one.');
        } else {
          showError('This password reset link has already been used. Please request a new one.');
        }
      } else {
        const cleanOauthMsg = errorDesc || errorParam || 'Authentication was cancelled or could not be completed. Please try again.';
        showError(cleanOauthMsg);
      }

      window.history.replaceState(null, '', '/login');
      setIsForgotPassword(false);
      setRecoveryStage('request');
      safeSession.removeItem('isPasswordRecovery');
      safeSession.removeItem('recoveryEmail');
      safeStorage.removeItem('srmart_active_recovery_token');
      safeStorage.removeItem('srmart_active_recovery_session');
      if (cancelPasswordRecovery) {
        cancelPasswordRecovery().catch(() => {});
      } else {
        if (setIsPasswordRecoveryMode) setIsPasswordRecoveryMode(false);
        try { supabase.auth.signOut({ scope: 'local' }); } catch (e) {}
        if (logoutUser) logoutUser();
      }
      return;
    }

    // Direct check of token signature from incoming URL hash or search
    const rawToken = hashParams.get('access_token') || urlParams.get('access_token');
    if (rawToken) {
      const tokenSig = getTokenSignature(rawToken);
      const usedKey = `srmart_used_recovery_${tokenSig}`;
      const isTokenUsed = safeStorage.getItem(usedKey);

      if (isTokenUsed) {
        window.history.replaceState(null, '', '/login');
        safeSession.removeItem('isPasswordRecovery');
        safeSession.removeItem('recoveryEmail');
        safeStorage.removeItem('srmart_active_recovery_token');
        safeStorage.removeItem('srmart_active_recovery_session');
        if (cancelPasswordRecovery) {
          cancelPasswordRecovery().catch(() => {});
        } else {
          if (setIsPasswordRecoveryMode) setIsPasswordRecoveryMode(false);
          try { supabase.auth.signOut({ scope: 'local' }); } catch (e) {}
          if (logoutUser) logoutUser();
        }
        setIsForgotPassword(false);
        setRecoveryStage('request');
        showError('This password reset link has already been used. Please request a new one.');
        return;
      }
    }

    const hasRecoveryInUrl =
      (currentPath && currentPath.includes('type=recovery')) ||
      search.includes('type=recovery') ||
      hash.includes('type=recovery') ||
      search.includes('access_token') ||
      hash.includes('access_token');

    const hasRecoveryIntent =
      !isCancellingRecoveryRef.current && (
        hash.includes('type=recovery') ||
        search.includes('type=recovery') ||
        (currentPath && currentPath.includes('type=recovery')) ||
        isPasswordRecoveryMode ||
        safeSession.getItem('isRecoveryTabOwner') === 'true' ||
        safeSession.getItem('isPasswordRecovery') === 'true'
      );

    if (hasRecoveryIntent) {
      let isCancelled = false;

      const verifySession = async () => {
        try {
          // If token was already used:
          if (isTokenAlreadyUsedSync && hasRecoveryInUrl) {
            if (handleNav) {
              handleNav('/login', null, { replace: true });
            } else {
              window.history.replaceState(null, '', '/login');
            }
            safeSession.removeItem('isPasswordRecovery');
            safeSession.removeItem('recoveryEmail');
            setIsForgotPassword(false);
            setRecoveryStage('request');
            showError(
              errorMessage && errorMessage.includes('expired (valid for 1 hour only)')
                ? errorMessage
                : 'This password reset link has already been used or is no longer valid. Please sign in or request a new one.'
            );
            return;
          }

          // Poll up to 6 times (300ms intervals = 1.8 seconds max) to allow Supabase GoTrue to complete session setup from URL hash
          let session = null;
          let sessionErr = null;
          for (let attempt = 0; attempt < 6; attempt++) {
            if (isCancelled || isUpdatingPasswordRef.current) return;
            const { data: sessionData, error: err } = await supabase.auth.getSession();
            session = sessionData?.session;
            sessionErr = err;
            if (session?.user) break;
            await new Promise((r) => setTimeout(r, 300));
          }

          if (isCancelled || isUpdatingPasswordRef.current) return;

          // Google / OAuth users must NEVER be processed as recovery sessions
          if (
            session?.user?.app_metadata?.provider === 'google' ||
            session?.user?.identities?.some((id) => id.provider === 'google')
          ) {
            return;
          }

          if (sessionErr || !session || !session.user) {
            const now = Date.now();
            const reqParam = urlParams.get('req_t') || hashParams.get('req_t') || safeSession.getItem('srmart_recovery_link_timestamp');
            const reqTime = Number(reqParam || 0);
            const latestReqTime = Number(safeStorage.getItem('srmart_latest_recovery_request_time') || 0);
            const isExpiredByTime = reqTime > 0 && (now - reqTime > 3600 * 1000);
            const isSuperseded = Boolean(latestReqTime > 0 && reqTime > 0 && reqTime < latestReqTime - 45000);
            const isExplicitOtpExpired =
              hashParams.get('error_code') === 'otp_expired' ||
              urlParams.get('error_code') === 'otp_expired' ||
              (hashParams.get('error_description') || urlParams.get('error_description') || '').toLowerCase().includes('expired');

            if (isExplicitOtpExpired || isExpiredByTime || isSuperseded) {
              window.history.replaceState(null, '', '/login');
              safeSession.removeItem('isPasswordRecovery');
              safeSession.removeItem('recoveryEmail');
              if (setIsPasswordRecoveryMode) setIsPasswordRecoveryMode(false);
              setIsForgotPassword(false);
              setRecoveryStage('request');
              setSuccessMessage('');
              const errorText = 'Your password reset link has expired (valid for 1 hour only). Please request a new one.';
              if (hasRecoveryInUrl) {
                safeSession.setItem('srmart_login_flash_error', errorText);
                showError(errorText);
              }
              return;
            }

            // If there's active recovery intent, DO NOT immediately kick user to /login
            if (safeSession.getItem('isRecoveryTabOwner') === 'true' || (currentPath && currentPath.includes('type=recovery'))) {
              setIsForgotPassword(true);
              setRecoveryStage('reset');
              return;
            }

            window.history.replaceState(null, '', '/login');
            safeSession.removeItem('isPasswordRecovery');
            safeSession.removeItem('recoveryEmail');
            if (setIsPasswordRecoveryMode) setIsPasswordRecoveryMode(false);
            setIsForgotPassword(false);
            setRecoveryStage('request');
            if (hasRecoveryInUrl) {
              showError('This password reset link has already been used or is no longer valid. Please sign in or request a new one.');
            }
            return;
          }

          // CRITICAL SECURITY CHECK: The active session MUST be a genuine recovery session!
          const isGenuineRecovery = isRecoverySession(session);
          if (!isGenuineRecovery) {
            window.history.replaceState(null, '', '/login');
            safeSession.removeItem('isPasswordRecovery');
            safeSession.removeItem('recoveryEmail');
            if (setIsPasswordRecoveryMode) setIsPasswordRecoveryMode(false);
            setIsForgotPassword(false);
            setRecoveryStage('request');
            if (hasRecoveryInUrl) {
              try { await supabase.auth.signOut({ scope: 'local' }); } catch (e) {}
              showError('No active password recovery session found. Please sign in or request a new reset link.');
            }
            return;
          }

          const userId = session.user.id;
          const userEmail = (session.user.email || '').toLowerCase();
          const nowSec = Math.floor(Date.now() / 1000);

          // 1. Strict 1-hour expiration check (3600 seconds) & superseded check
          let isExpired = false;
          if (session.expires_at && nowSec > session.expires_at) {
            isExpired = true;
          }
          const jwt = decodeJwtPayload(session.access_token);
          if (jwt?.iat && (nowSec - jwt.iat > 3600)) {
            isExpired = true;
          }
          const reqParam = urlParams.get('req_t') || hashParams.get('req_t') || safeSession.getItem('srmart_recovery_link_timestamp');
          const linkReqTime = Number(reqParam || 0);
          const latestReqTime = Number(
            (userEmail && safeStorage.getItem(`srmart_recovery_requested_${userEmail}`)) ||
            safeStorage.getItem('srmart_latest_recovery_request_time') ||
            0
          );
          if (userEmail) {
            const reqTime = safeStorage.getItem(`srmart_recovery_requested_${userEmail}`);
            if (reqTime && Date.now() - Number(reqTime) > 60 * 60 * 1000) {
              isExpired = true;
            }
          }
          // If this link was requested before the latest request, it has been superseded and is expired!
          if (latestReqTime > 0 && linkReqTime > 0 && linkReqTime < latestReqTime - 45000) {
            isExpired = true;
          }

          if (isExpired) {
            window.history.replaceState(null, '', '/login');
            safeSession.removeItem('isPasswordRecovery');
            safeSession.removeItem('recoveryEmail');
            safeStorage.removeItem('srmart_active_recovery_token');
            safeStorage.removeItem('srmart_active_recovery_session');
            if (cancelPasswordRecovery) {
              cancelPasswordRecovery().catch(() => {});
            } else {
              if (setIsPasswordRecoveryMode) setIsPasswordRecoveryMode(false);
              try { await supabase.auth.signOut({ scope: 'local' }); } catch (e) {}
              if (logoutUser) logoutUser();
            }
            const expMsg = 'Your password reset link has expired (valid for 1 hour only). Please request a new one.';
            if (hasRecoveryInUrl) {
              safeSession.setItem('srmart_login_flash_error', expMsg);
              showError(expMsg);
            }
            setSuccessMessage('');
            setIsForgotPassword(false);
            setRecoveryStage('request');
            return;
          }

          // 2. Strict single-use (one-time only) check
          const tokenSig = getTokenSignature(session.access_token);
          const tokenIdentifier = tokenSig || session.expires_at || session.access_token?.slice(-16) || 'active';
          const usedTokenKey = `srmart_used_recovery_${tokenIdentifier}`;
          const isConsumed = Boolean(safeStorage.getItem(usedTokenKey));

          if (isConsumed) {
            window.history.replaceState(null, '', '/login');
            safeSession.removeItem('isPasswordRecovery');
            safeSession.removeItem('recoveryEmail');
            safeStorage.removeItem('srmart_active_recovery_token');
            safeStorage.removeItem('srmart_active_recovery_session');
            if (cancelPasswordRecovery) {
              cancelPasswordRecovery().catch(() => {});
            } else {
              if (setIsPasswordRecoveryMode) setIsPasswordRecoveryMode(false);
              try { await supabase.auth.signOut({ scope: 'local' }); } catch (e) {}
              if (logoutUser) logoutUser();
            }
            if (hasRecoveryInUrl) {
              showError('This password reset link has already been used. Please request a new one.');
            }
            setIsForgotPassword(false);
            setRecoveryStage('request');
            return;
          }

          // 3. Valid unconsumed recovery session
          const recEmail = session.user.email || safeSession.getItem('recoveryEmail') || '';
          if (recEmail) {
            setForgotEmail(recEmail);
            setLoginEmail(recEmail);
          }
          safeSession.setItem('isRecoveryTabOwner', 'true');
          safeSession.setItem('isPasswordRecovery', 'true');
          if (setIsPasswordRecoveryMode) setIsPasswordRecoveryMode(true);
          setIsForgotPassword(true);
          setRecoveryStage('reset');
          setErrorMessage('');
          safeSession.removeItem('srmart_login_flash_error');
          const establishedMsg = 'Secure recovery session established. Please set your new password below.';
          setSuccessMessage(establishedMsg);
          safeSession.setItem('srmart_recovery_success_msg', establishedMsg);
          if (!hasShownSessionEstablishedToastRef.current) {
            hasShownSessionEstablishedToastRef.current = true;
            if (showToast) {
              showToast({
                type: 'success',
                title: 'Security Session Established',
                message: establishedMsg,
              });
            }
          }
        } catch (e) {
          if (!isCancelled && !isUpdatingPasswordRef.current) {
            window.history.replaceState(null, '', '/login');
            safeSession.removeItem('isPasswordRecovery');
            safeSession.removeItem('recoveryEmail');
            safeStorage.removeItem('srmart_active_recovery_token');
            safeStorage.removeItem('srmart_active_recovery_session');
            if (cancelPasswordRecovery) {
              cancelPasswordRecovery().catch(() => {});
            } else {
              if (setIsPasswordRecoveryMode) setIsPasswordRecoveryMode(false);
            }
            showError('Could not verify password reset session. Please request a new link.');
            setIsForgotPassword(false);
            setRecoveryStage('request');
          }
        }
      };

      verifySession();

      return () => {
        isCancelled = true;
      };
    } else if (currentPath === '/forgot-password') {
      setIsForgotPassword(true);
      const savedStage = safeSession.getItem('srmart_recovery_stage');
      setRecoveryStage(savedStage === 'confirm' ? 'confirm' : 'request');
    }
  }, [currentPath, isPasswordRecoveryMode]);

  const isInRecoveryResetRef = useRef(false);
  isInRecoveryResetRef.current = Boolean(recoveryStage === 'reset' || isPasswordRecoveryMode);

  useEffect(() => {
    return () => {
      if (isInRecoveryResetRef.current) {
        safeSession.removeItem('srmart_initial_recovery_token');
        safeSession.removeItem('isPasswordRecovery');
        safeSession.removeItem('isRecoveryTabOwner');
        safeSession.removeItem('recoveryEmail');
      }
    };
  }, []);

  const handleTabSwitch = (toRegister) => {
    isCancellingRecoveryRef.current = true;
    hasShownSessionEstablishedToastRef.current = false;
    const isRecoveryActive =
      isPasswordRecoveryMode ||
      recoveryStage === 'reset' ||
      safeSession.getItem('isPasswordRecovery') === 'true' ;

    if (isRecoveryActive) {
      safeSession.removeItem('srmart_initial_recovery_token');
      safeSession.removeItem('isPasswordRecovery');
      safeSession.removeItem('isRecoveryTabOwner');
      safeSession.removeItem('recoveryEmail');
      safeStorage.removeItem('srmart_active_recovery_token');
      safeStorage.removeItem('srmart_active_recovery_session');
      safeStorage.removeItem('srmart_auth_session');
      if (setIsPasswordRecoveryMode) setIsPasswordRecoveryMode(false);
      if (cancelPasswordRecovery) {
        cancelPasswordRecovery().catch(() => {});
      } else {
        try { supabase.auth.signOut({ scope: 'local' }); } catch (e) {}
      }
    }
    safeSession.removeItem('srmart_is_forgot_password');
    safeSession.removeItem('srmart_recovery_stage');
    safeSession.removeItem('srmart_forgot_email');
    setIsForgotPassword(false);
    setRecoveryStage('request');
    setIsRegister(toRegister);
    setErrorMessage('');
    setSuccessMessage('');
    safeSession.removeItem('srmart_recovery_success_msg');
    const targetPath = toRegister ? '/register' : '/login';
    window.history.replaceState(null, '', targetPath);
    handleNav(targetPath, null, { replace: true });

    setTimeout(() => {
      isCancellingRecoveryRef.current = false;
    }, 1000);
  };

  const finishAuthAndRedirect = () => {
    safeSession.removeItem('srmart_unconfirmed_email');
    safeSession.removeItem('srmart_recovery_stage');
    safeSession.removeItem('srmart_is_forgot_password');
    safeSession.removeItem('srmart_forgot_email');
    let redirectUrl = '/';
    const stored = safeSession.getItem('authRedirectUrl') || safeSession.getItem('srmart_auth_entry_path') || safeSession.getItem('srmart_prev_path') || safeSession.getItem('srmart_initial_open_page');
    if (stored && typeof stored === 'string') {
      safeSession.removeItem('authRedirectUrl');
      safeSession.removeItem('srmart_auth_entry_path');
      safeSession.removeItem('srmart_prev_path');
      safeSession.removeItem('srmart_initial_open_page');
      const cleanStored = stored.split('?')[0];
      const isStoredAuth = cleanStored === '/login' || cleanStored === '/register' || cleanStored === '/signup' || cleanStored === '/auth' || cleanStored === '/forgot-password';
      // Anti-Open-Redirect: only allow safe internal non-auth paths starting with '/'
      if (!isStoredAuth && stored.startsWith('/') && !stored.startsWith('//') && !stored.includes('://')) {
        redirectUrl = stored;
      }
    }
    handleNav(redirectUrl, null, { replace: true });
  };

  const googleClientId = (
    import.meta.env.VITE_GOOGLE_CLIENT_ID ||
    '528346645735-o1umh4as9puh1evfrt869nf138s5etg5.apps.googleusercontent.com'
  ).trim();
  const [isGoogleGsiReady, setIsGoogleGsiReady] = useState(false);
  const googleLoginBtnRef = useRef(null);
  const googleRegisterBtnRef = useRef(null);
  const gsiCredentialHandlerRef = useRef(null);

  gsiCredentialHandlerRef.current = async (response) => {
    if (!response?.credential) return;
    setIsSubmitting(true);
    setErrorMessage('');
    setSuccessMessage('');
    purgeAllRecoveryFlags();
    safeSession.setItem('srmart_pending_google_auth', 'true');
    try {
      const res = await loginWithGoogleIdToken(response.credential);
      const userObj = res?.user || res?.data?.session?.user || currentUser;
      if (userObj) {
        setSuccessMessage('Successfully signed in with Google!');
        const isProfileIncomplete =
          !userObj?.department ||
          userObj?.department === 'Engineering' ||
          userObj?.department === '—' ||
          !userObj?.year ||
          userObj?.year === 'Student' ||
          userObj?.year === '—';
        authRedirectTimerRef.current = setTimeout(() => {
          if (isProfileIncomplete) {
            handleNav('/myspace?edit=true');
          } else {
            finishAuthAndRedirect();
          }
        }, 600);
      } else if (res?.error) {
        const norm = normalizeError(res.error, 'auth');
        showError(norm.userMessage || norm.message || 'Google sign-in could not be completed. Please try again.');
      }
    } catch (err) {
      try {
        const { data: curSess } = await supabase.auth.getSession();
        if (curSess?.session?.user) {
          const meta = curSess.session.user.user_metadata || {};
          const incomplete = !meta.department || !meta.year_of_study;
          setSuccessMessage('Successfully signed in with Google!');
          authRedirectTimerRef.current = setTimeout(() => {
            if (incomplete) {
              safeSession.removeItem('authRedirectUrl');
              handleNav('/myspace?edit=true', null, { replace: true });
            } else {
              finishAuthAndRedirect();
            }
          }, 600);
          return;
        }
      } catch (e) {}
      const norm = normalizeError(err, 'auth');
      showError(norm.userMessage || norm.message || 'Google sign-in could not be completed. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  useEffect(() => {
    if (!googleClientId || isForgotPassword || isPasswordRecoveryMode || unconfirmedEmailPending) return;
    if (!googleLoginBtnRef.current && !googleRegisterBtnRef.current) return;
    activeGsiHandler = gsiCredentialHandlerRef;

    const initGoogleGsi = () => {
      if (typeof window === 'undefined' || !window.google?.accounts?.id) return false;

      try {
        if (gsiInitializedClientId !== googleClientId) {
          window.google.accounts.id.initialize({
            client_id: googleClientId,
            callback: (response) => activeGsiHandler?.current?.(response),
            auto_select: false,
            cancel_on_tap_outside: true,
          });
          gsiInitializedClientId = googleClientId;
        }

        if (googleLoginBtnRef.current && googleLoginBtnRef.current.childElementCount === 0) {
          window.google.accounts.id.renderButton(googleLoginBtnRef.current, {
            theme: 'outline',
            size: 'large',
            text: 'continue_with',
            shape: 'rectangular',
            logo_alignment: 'left',
            width: Math.min(googleLoginBtnRef.current.offsetWidth || 340, 380),
          });
        }

        if (googleRegisterBtnRef.current && googleRegisterBtnRef.current.childElementCount === 0) {
          window.google.accounts.id.renderButton(googleRegisterBtnRef.current, {
            theme: 'outline',
            size: 'large',
            text: 'signup_with',
            shape: 'rectangular',
            logo_alignment: 'left',
            width: Math.min(googleRegisterBtnRef.current.offsetWidth || 340, 380),
          });
        }

        setIsGoogleGsiReady(true);
        return true;
      } catch (err) {
        console.warn('Google Identity Services init notice:', err);
        return false;
      }
    };

    const releaseHandler = () => { if (activeGsiHandler === gsiCredentialHandlerRef) activeGsiHandler = null; };
    if (initGoogleGsi()) return releaseHandler;
    let script = document.getElementById('srmart-google-gsi');
    if (!script) {
      script = document.createElement('script');
      script.id = 'srmart-google-gsi';
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      document.head.appendChild(script);
    }
    const handleLoad = () => initGoogleGsi();
    const handleError = () => { script.remove(); setIsGoogleGsiReady(false); };
    script.addEventListener('load', handleLoad);
    script.addEventListener('error', handleError);
    return () => {
      script.removeEventListener('load', handleLoad);
      script.removeEventListener('error', handleError);
      releaseHandler();
    };
  }, [googleClientId, isForgotPassword, recoveryStage, isPasswordRecoveryMode, unconfirmedEmailPending, isRegister]);

  const handleGoogleSignIn = async () => {
    if (isSubmitting) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showError("You're offline. Please check your internet connection.");
      return;
    }
    setErrorMessage('');
    setSuccessMessage('');
    safeSession.removeItem('srmart_recovery_success_msg');
    purgeAllRecoveryFlags();

    const triggerOAuthRedirectFallback = async () => {
      if (typeof loginWithGoogle === 'function') {
        try {
          setIsSubmitting(true);
          const { error } = await loginWithGoogle();
          if (error) {
            showError(error?.message || 'Could not start Google Sign-In. Please try signing in with email.');
          }
          return;
        } catch (oauthErr) {
          showError(oauthErr?.message || 'Could not start Google Sign-In. Please try signing in with email.');
          return;
        } finally {
          setIsSubmitting(false);
        }
      }
      showError('Google Sign-In popup was blocked by the browser. Please allow popups or sign in with email.');
    };

    // Trigger Google Identity Services (GSI) native in-page prompt, with OAuth redirect fallback
    if (typeof window !== 'undefined' && window.google?.accounts?.id) {
      try {
        window.google.accounts.id.prompt((notification) => {
          try {
            if (notification?.isNotDisplayed?.() || notification?.isSkippedMoment?.()) {
              triggerOAuthRedirectFallback();
            }
          } catch {}
        });
      } catch (e) {
        console.warn('Google GSI prompt notice:', e);
        triggerOAuthRedirectFallback();
      }
      return;
    }

    await triggerOAuthRedirectFallback();
  };

  const handleLoginSubmit = async (e) => {
    e.preventDefault();
    if (isSubmittingAuthRef.current || isSubmitting) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showError("You're offline. Please check your internet connection.");
      return;
    }
    setErrorMessage('');
    setSuccessMessage('');
    safeSession.removeItem('srmart_recovery_success_msg');
    safeSession.removeItem('srmart_login_flash_success');

    // Basic validation
    if (!loginEmail.trim()) {
      showError('Please enter your email address.');
      return;
    }
    if (!isValidEmail(loginEmail)) {
      showError('Please enter a valid email address (e.g. user@gmail.com).');
      return;
    }
    if (!loginPassword) {
      showError('Please enter your password.');
      return;
    }

    isSubmittingAuthRef.current = true;
    try {
      setIsSubmitting(true);
      const res = await loginUser(loginEmail.trim(), loginPassword);

      if (res?.error) {
        if (res?.requiresEmailConfirmation) {
          const email = res.unconfirmedEmail || loginEmail.trim().toLowerCase();
          setUnconfirmedEmailPending(email);
          safeSession.setItem('srmart_unconfirmed_email', email);
          setSuccessMessage('');
          setResendNotice('');
          showError('Your email address has not been confirmed yet. Please verify your email before signing in.');
          return;
        }
        const norm = normalizeError(res.error, 'auth');
        showError(norm.userMessage || norm.message || String(res.error));
        return;
      }

      if (res?.user) {
        setSuccessMessage('Welcome back! Logging you in...');
        authRedirectTimerRef.current = setTimeout(() => finishAuthAndRedirect(), 900);
      }
    } catch (err) {
      if (err?.requiresEmailConfirmation || err?.message?.toLowerCase()?.includes('email not confirmed')) {
        const email = err?.unconfirmedEmail || loginEmail.trim().toLowerCase();
        setUnconfirmedEmailPending(email);
        safeSession.setItem('srmart_unconfirmed_email', email);
        setSuccessMessage('');
        setResendNotice('');
        showError('Your email address has not been confirmed yet. Please verify your email before signing in.');
        return;
      }
      const norm = normalizeError(err, 'auth');
      showError(norm.userMessage || norm.message || String(err?.message || err));
    } finally {
      isSubmittingAuthRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleRegisterSubmit = async (e) => {
    e.preventDefault();
    if (isSubmittingAuthRef.current || isSubmitting) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showError("You're offline. Please check your internet connection.");
      return;
    }
    setErrorMessage('');
    setSuccessMessage('');
    safeSession.removeItem('srmart_recovery_success_msg');

    if (!regName.trim()) {
      showError('Please enter your full name.');
      return;
    }
    if (regName.trim().length < 2) {
      showError('Full name must be at least 2 characters long.');
      return;
    }
    if (regName.trim().length > 100) {
      showError('Full name cannot exceed 100 characters.');
      return;
    }
    if (!regEmail.trim()) {
      showError('Please enter your email address.');
      return;
    }
    if (!isValidEmail(regEmail)) {
      showError('Please enter a valid email address (e.g. user@gmail.com).');
      return;
    }
    if (!regDepartment.trim()) {
      showError('Please select your academic department.');
      return;
    }
    if (!regPassword) {
      showError('Please enter a password.');
      return;
    }
    if (regPassword.length < 6) {
      showError('Password must be at least 6 characters long.');
      return;
    }
    if (regPassword !== regConfirmPassword) {
      showError('Passwords do not match. Please re-enter matching passwords.');
      return;
    }

    const cleanRegEmail = regEmail.trim().toLowerCase();

    isSubmittingAuthRef.current = true;
    try {
      setIsSubmitting(true);
      const rateStatus = await fetchServerRateLimit(cleanRegEmail, 'verification');
      if (rateStatus.isLimited) {
        showError(`Hourly limit reached: 3 verification emails have already been sent to ${cleanRegEmail} in the last hour. Please check your inbox (and spam folder) or try again in ${rateStatus.minutesLeft} minute${rateStatus.minutesLeft > 1 ? 's' : ''}.`);
        return;
      }
      const res = await registerUser(regName.trim(), cleanRegEmail, regDepartment, regYear, regPassword);
      if (res && res.error) {
        const norm = normalizeError(res.error, 'auth');
        showError(norm.userMessage || norm.message || String(res.error));
        return;
      }

      if (res?.requiresConfirmation) {
        const confirmedEmail = cleanRegEmail;
        setUnconfirmedEmailPending(confirmedEmail);
        safeSession.setItem('srmart_unconfirmed_email', confirmedEmail);
        setLoginEmail(confirmedEmail);
        setErrorMessage('');
        setSuccessMessage('');
        setResendNotice('');
        startVerificationCooldown(confirmedEmail);
        setIsRegister(false);
        handleNav('/login', null, { replace: true });
      } else {
        setSuccessMessage(`Account created for ${regName.trim()} (${regYear} · ${regDepartment})! Welcome to SRMART.`);
        authRedirectTimerRef.current = setTimeout(() => {
          finishAuthAndRedirect();
        }, 900);
      }
    } catch (err) {
      const norm = normalizeError(err, 'auth');
      showError(norm.userMessage || norm.message || String(err?.message || err));
    } finally {
      isSubmittingAuthRef.current = false;
      setIsSubmitting(false);
    }
  };

  // Password Recovery Handlers (Link-based Supabase Auth Flow)
  const handleSendRecoveryEmail = async (e) => {
    if (e) e.preventDefault();
    if (isSubmittingRecoveryRef.current || isSubmitting) return;
    isSubmittingRecoveryRef.current = true;
    setIsSubmitting(true);

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showError("You're offline. Please check your internet connection.");
      isSubmittingRecoveryRef.current = false;
      setIsSubmitting(false);
      return;
    }
    setErrorMessage('');
    setSuccessMessage('');
    safeSession.removeItem('srmart_recovery_success_msg');

    const email = (forgotEmail || '').trim().toLowerCase();
    if (!email) {
      showError('Please enter your registered email address.');
      isSubmittingRecoveryRef.current = false;
      setIsSubmitting(false);
      return;
    }
    if (!isValidEmail(email)) {
      showError('Please enter a valid email address (e.g. user@gmail.com).');
      isSubmittingRecoveryRef.current = false;
      setIsSubmitting(false);
      return;
    }

    const currentEmailCooldown = getEmailCooldown(email);
    if (currentEmailCooldown > 0) {
      showError(`Please wait ${currentEmailCooldown}s before requesting another email.`);
      isSubmittingRecoveryRef.current = false;
      setIsSubmitting(false);
      return;
    }

    try {
      const rateStatus = await fetchServerRateLimit(email, 'recovery');
      if (rateStatus.isLimited || rateStatus.count >= 3) {
        const waitTime = rateStatus.formattedTimeLeft || `${rateStatus.minutesLeft || 60}m`;
        showError(`Hourly limit reached: 3 password reset links have already been sent to ${email} in the last hour. Please check your Spam / Junk folder or try again in ${waitTime}.`);
        setRateLimitSyncTick((prev) => prev + 1);
        return;
      }

      const result = await sendPasswordResetEmail(email);
      setRateLimitSyncTick((prev) => prev + 1);
      if (!result.success) {
        showError(result.error || 'Failed to send reset email. Please try again later.');
        return;
      }

      // Record per-email cooldown and rate limit on SUCCESS
      const now = Date.now();
      localStorage.setItem(`srmart_recovery_requested_${email}`, String(now));
      recordRecoveryEmailSent(email);
      const currentSends = rateStatus?.count || 0;
      const nextSends = Math.min(3, currentSends + 1);
      const serverCount = result?.rateLimit?.count;
      const finalSends = typeof serverCount === 'number' && serverCount > 0
        ? Math.min(3, Math.max(nextSends, serverCount))
        : nextSends;

      applyServerRateLimitToLocal(email, 'recovery', {
        count: finalSends,
        remaining_attempts: Math.max(0, 3 - finalSends),
        allowed: finalSends < 3,
        is_limited: finalSends >= 3,
      });

      const msg = result.message || 'If an account exists with this email, a password recovery link has been sent to your inbox.';
      setRecoveryStage('confirm');
      safeSession.setItem('srmart_recovery_stage', 'confirm');
      safeSession.setItem('srmart_forgot_email', email);
      safeSession.setItem('srmart_is_forgot_password', 'true');
      safeSession.setItem('srmart_recovery_success_msg', msg);

      setIsForgotPassword(true);
      handleNav('/forgot-password', null, { replace: true });

      setRateLimitSyncTick((prev) => prev + 1);
      setSuccessMessage(msg);
    } catch (err) {
      const norm = normalizeError(err, 'auth');
      showError(norm.userMessage || norm.message || 'Failed to send reset email. Please try again later.');
    } finally {
      isSubmittingRecoveryRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleResendRecoveryEmail = async () => {
    if (isSubmittingRecoveryRef.current || isSubmitting) return;
    isSubmittingRecoveryRef.current = true;
    setIsSubmitting(true);

    const email = (forgotEmail || '').trim().toLowerCase();
    if (!email) {
      showError('Please enter your registered email address.');
      isSubmittingRecoveryRef.current = false;
      setIsSubmitting(false);
      return;
    }
    if (!isValidEmail(email)) {
      showError('Please enter a valid email address (e.g. user@gmail.com).');
      isSubmittingRecoveryRef.current = false;
      setIsSubmitting(false);
      return;
    }

    const currentEmailCooldown = getEmailCooldown(email);
    if (currentEmailCooldown > 0) {
      showError(`Please wait ${currentEmailCooldown}s before requesting another email.`);
      isSubmittingRecoveryRef.current = false;
      setIsSubmitting(false);
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showError("You're offline. Please check your internet connection.");
      isSubmittingRecoveryRef.current = false;
      setIsSubmitting(false);
      return;
    }

    try {
      const currentStatus = await fetchServerRateLimit(email, 'recovery');
      if (currentStatus.isLimited || currentStatus.count >= 3) {
        const waitTime = currentStatus.formattedTimeLeft || `${currentStatus.minutesLeft || 60}m`;
        showError(`Hourly limit reached: 3 password reset links have already been sent to ${email} in the last hour. Please try again in ${waitTime}.`);
        return;
      }

      setErrorMessage('');
      setSuccessMessage('');
      safeSession.removeItem('srmart_recovery_success_msg');

      const result = await sendPasswordResetEmail(email);
      setRateLimitSyncTick((prev) => prev + 1);
      if (!result.success) {
        showError(result.error || 'Failed to send reset email. Please try again later.');
        return;
      }

      // Record per-email cooldown and rate limit on SUCCESS
      const now = Date.now();
      localStorage.setItem(`srmart_recovery_requested_${email}`, String(now));
      recordRecoveryEmailSent(email);
      const currentSends = currentStatus?.count || 0;
      const nextSends = Math.min(3, currentSends + 1);
      const serverCount = result?.rateLimit?.count;
      const finalSends = typeof serverCount === 'number' && serverCount > 0
        ? Math.min(3, Math.max(nextSends, serverCount))
        : nextSends;

      applyServerRateLimitToLocal(email, 'recovery', {
        count: finalSends,
        remaining_attempts: Math.max(0, 3 - finalSends),
        allowed: finalSends < 3,
        is_limited: finalSends >= 3,
      });

      const msg = result.message || 'A fresh password reset link has been dispatched to your email.';
      safeSession.setItem('srmart_recovery_success_msg', msg);
      setRateLimitSyncTick((prev) => prev + 1);
      setSuccessMessage(msg);
    } catch (err) {
      const norm = normalizeError(err, 'auth');
      showError(norm.userMessage || norm.message || 'Failed to send reset email. Please try again later.');
    } finally {
      isSubmittingRecoveryRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleUpdatePassword = async (e) => {
    e.preventDefault();
    if (isSubmitting || isUpdatingPasswordRef.current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showError("You're offline. Please check your internet connection.");
      return;
    }
    setErrorMessage('');
    setSuccessMessage('');
    safeSession.removeItem('srmart_recovery_success_msg');

    if (!newPassword || newPassword.length < 6) {
      showError('New password must be at least 6 characters long.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      showError('Passwords do not match. Please re-enter matching passwords.');
      return;
    }

    try {
      setIsSubmitting(true);
      isUpdatingPasswordRef.current = true;

      await updateUserPassword(newPassword);

      // Clean recovery state
      safeSession.removeItem('srmart_initial_recovery_token');
      safeSession.removeItem('isRecoveryTabOwner');
      safeSession.removeItem('isPasswordRecovery');
      safeSession.removeItem('recoveryEmail');
      safeStorage.removeItem('srmart_active_recovery_token');
      safeStorage.removeItem('srmart_active_recovery_session');
      safeStorage.removeItem('srmart_auth_session');
      if (setIsPasswordRecoveryMode) {
        setIsPasswordRecoveryMode(false);
      }

      // Preserve email for easy sign-in
      const userEmail = (forgotEmail || '').trim() || (loginEmail || '').trim();
      if (userEmail) {
        setLoginEmail(userEmail);
      }

      const userEmailTarget = userEmail || (forgotEmail || '').trim() || (loginEmail || '').trim() || safeSession.getItem('recoveryEmail') || '';
      if (userEmailTarget) {
        setLoginEmail(userEmailTarget);
        safeSession.setItem('srmart_last_recovery_email', userEmailTarget);
      }

      safeSession.removeItem('srmart_is_forgot_password');
      safeSession.removeItem('srmart_recovery_stage');
      safeSession.removeItem('srmart_forgot_email');
      safeSession.setItem('srmart_has_exited_set_password', 'true');

      const updateNotice = 'Password updated successfully! Kindly login with your new one.';
      safeSession.setItem('srmart_login_flash_success', updateNotice);
      setSuccessMessage(updateNotice);
      setErrorMessage('');
      setIsForgotPassword(false);
      setRecoveryStage('request');
      setIsRegister(false);
      setNewPassword('');
      setConfirmNewPassword('');

      showToast({
        type: 'success',
        title: 'Password Updated',
        message: updateNotice,
      });

      window.history.replaceState(null, '', '/login');
      handleNav('/login', null, { replace: true });
    } catch (err) {
      safeSession.removeItem('srmart_login_flash_success');
      const errLower = (err?.message || '').toLowerCase();

      const isDifferentPasswordErr =
        errLower.includes('different') ||
        errLower.includes('same_password') ||
        errLower.includes('same as old') ||
        errLower.includes('should be different') ||
        errLower.includes('new password should');

      const isWeakPasswordErr =
        errLower.includes('weak') ||
        errLower.includes('least 6') ||
        errLower.includes('characters') ||
        errLower.includes('pwned');

      const isTokenExpired =
        !isDifferentPasswordErr &&
        !isWeakPasswordErr &&
        (errLower.includes('expired') ||
          errLower.includes('otp') ||
          errLower.includes('already been used') ||
          errLower.includes('no longer valid') ||
          errLower.includes('claim'));

      let displayErr = 'Failed to update password. Please try again.';
      if (isDifferentPasswordErr) {
        displayErr = 'New password must be different from your old password.';
      } else if (isWeakPasswordErr) {
        displayErr = 'Password is too weak. Please use at least 6 characters.';
      } else if (isTokenExpired) {
        displayErr = 'Your password reset link has expired (valid for 1 hour only). Please request a new one.';
      } else {
        const norm = normalizeError(err, 'recovery');
        displayErr = norm.userMessage || norm.message || displayErr;
      }

      // DO NOT kick the user out to /login! Keep the user right on the Update Password form!
      showError(displayErr);

      // Only if the token itself is expired do we clean the recovery tab flags
      if (isTokenExpired) {
        safeSession.removeItem('isRecoveryTabOwner');
        safeSession.removeItem('isPasswordRecovery');
        safeSession.removeItem('recoveryEmail');
        if (setIsPasswordRecoveryMode) setIsPasswordRecoveryMode(false);
      }
    } finally {
      setIsSubmitting(false);
      isUpdatingPasswordRef.current = false;
    }
  };

  const handleReturnToLogin = (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    isCancellingRecoveryRef.current = true;
    hasShownSessionEstablishedToastRef.current = false;

    // 1. Synchronously purge all recovery flags immediately
    safeSession.setItem('srmart_has_exited_set_password', 'true');
    safeSession.removeItem('srmart_initial_recovery_token');
    safeSession.removeItem('srmart_recovery_stage');
    safeSession.removeItem('srmart_is_forgot_password');
    safeSession.removeItem('srmart_forgot_email');
    safeSession.removeItem('srmart_recovery_success_msg');
    safeSession.removeItem('isRecoveryTabOwner');
    safeSession.removeItem('isPasswordRecovery');
    safeSession.removeItem('recoveryEmail');
    safeStorage.removeItem('srmart_latest_recovery_email');
    safeStorage.removeItem('srmart_active_recovery_token');
    safeStorage.removeItem('srmart_active_recovery_session');

    // 2. Synchronously clear form states
    setIsForgotPassword(false);
    setRecoveryStage('request');
    setIsRegister(false);
    if (setIsPasswordRecoveryMode) {
      setIsPasswordRecoveryMode(false);
    }
    setForgotEmail('');
    setNewPassword('');
    setConfirmNewPassword('');
    setErrorMessage('');
    setSuccessMessage('');
    safeSession.removeItem('srmart_recovery_success_msg');

    // 3. Synchronously update URL and navigate so currentPath updates instantly with zero glitch
    window.history.replaceState(null, '', '/login');
    handleNav('/login', null, { replace: true });

    // 4. Background sign-out and channel notification (non-blocking)
    if (cancelPasswordRecovery) {
      cancelPasswordRecovery().catch(() => {});
    } else {
      try { supabase.auth.signOut({ scope: 'local' }); } catch (err) {}
    }

    setTimeout(() => {
      isCancellingRecoveryRef.current = false;
    }, 1000);
  };

  if (currentUser && recoveryStage !== 'reset' && !isPasswordRecoveryMode) {
    return null;
  }

  return (
    <div className="min-h-screen bg-off-white text-black flex flex-col justify-between items-center selection:bg-[#70D100]/30 font-supreme">
      
      {/* Top Header Bar (Exact Homepage Logo & Styling) */}
      <header className="w-full max-w-6xl px-6 sm:px-10 py-6 pt-safe-top flex items-center justify-between">
        {recoveryStage === 'reset' || isPasswordRecoveryMode ? (
          <div className="flex items-center gap-2.5 select-none cursor-default" title="SRMART">
            <img 
              src="/images/logo-icon.png?v=restore-2" 
              alt="SRMART Logo" 
              onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.style.display = 'none'; }}
              className="w-8 h-8 object-contain select-none" 
            />
            <span className="font-unica text-2xl sm:text-[26px] leading-none text-black tracking-wider uppercase font-normal select-none">
              SR<span className="text-[#70D100]">MART</span>
            </span>
          </div>
        ) : (
          <a 
            href="/" 
            onClick={(e) => {
              if (e) e.preventDefault();
              handleNav('/');
            }} 
            className="flex items-center gap-2.5 group cursor-pointer"
          >
            <img 
              src="/images/logo-icon.png?v=restore-2" 
              alt="SRMART Logo" 
              onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.style.display = 'none'; }}
              className="w-8 h-8 object-contain transition-transform group-hover:scale-105" 
            />
            <span className="font-unica text-2xl sm:text-[26px] leading-none text-black tracking-wider uppercase font-normal">
              SR<span className="text-[#70D100]">MART</span>
            </span>
          </a>
        )}

        {!(recoveryStage === 'reset' || isPasswordRecoveryMode) && (
          <button 
            onClick={async () => {
              try {
                if (isPasswordRecoveryMode || safeSession.getItem('isPasswordRecovery') === 'true') {
                  if (cancelPasswordRecovery) await cancelPasswordRecovery();
                }
              } catch (e) {
                console.warn('Cancel recovery notice:', e);
              } finally {
                safeSession.removeItem('srmart_is_forgot_password');
                safeSession.removeItem('srmart_recovery_stage');
                const returnTarget = getSafeInitialPage();
                handleNav(returnTarget, null, { replace: true });
              }
            }}
            className="text-xs font-semibold text-black bg-white/90 hover:bg-white px-4 py-2 rounded-full border border-black/10 shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
          >
            <span>← Back to {
              (() => {
                const target = getSafeInitialPage();
                if (target.startsWith('/product/')) return 'Listing';
                if (target.startsWith('/browse')) return 'Browse';
                if (target.startsWith('/myspace')) return 'MySpace';
                if (target.startsWith('/publish')) return 'Sell';
                return 'Marketplace';
              })()
            }</span>
          </button>
        )}
      </header>

      {/* Main Container - Spacious Glass Floating Card */}
      <main className="w-full max-w-2xl px-4 py-6 my-auto">
        
        <div className="bg-white/95 backdrop-blur-[16px] rounded-3xl p-5 sm:p-7 border border-white/80 shadow-[0_10px_35px_rgba(0,0,0,0.06)] relative">
          
          {/* Horizontal Slider Tab Switcher with SOLID BLACK Active Indicator - Hidden during Password Update */}
          {recoveryStage !== 'reset' && !isPasswordRecoveryMode && (
            <div className="relative bg-gray-100 p-1.5 rounded-2xl flex items-center mb-4 sm:mb-5 border border-black/5 shadow-inner max-w-xs mx-auto select-none">
              <div 
                className={`absolute top-1.5 bottom-1.5 w-[calc(50%-6px)] bg-black rounded-xl shadow-md transition-all duration-300 ease-out will-change-[left] ${
                  isRegister ? 'left-[calc(50%+3px)]' : 'left-1.5'
                }`}
              />
              <button
                type="button"
                onClick={() => handleTabSwitch(false)}
                className={`relative z-10 w-1/2 py-2 text-xs sm:text-sm font-bold rounded-xl transition-colors cursor-pointer text-center ${
                  !isRegister ? 'text-white' : 'text-gray-600 hover:text-black'
                }`}
              >
                Log In
              </button>
              <button
                type="button"
                onClick={() => handleTabSwitch(true)}
                className={`relative z-10 w-1/2 py-2 text-xs sm:text-sm font-bold rounded-xl transition-colors cursor-pointer text-center ${
                  isRegister ? 'text-white' : 'text-gray-600 hover:text-black'
                }`}
              >
                Sign Up
              </button>
            </div>
          )}


          {/* Overflow Container for Horizontal Sliding Pages */}
          <div className="overflow-hidden w-full">
            <div 
              className={`flex w-[200%] transition-transform duration-300 ease-out will-change-transform transform-gpu ${
                isRegister ? '-translate-x-1/2' : 'translate-x-0'
              }`}
            >
              {/* PANEL 1: LOG IN / FORGOT PASSWORD / CHECK EMAIL */}
              <div className="w-1/2 px-1 sm:px-4" inert={isRegister}>
                <div className="max-w-md mx-auto space-y-3.5">
                  {isForgotPassword ? (
                    <div className="p-2 animate-fadeIn max-w-md mx-auto">

              {recoveryStage === 'request' && (
                <div className="space-y-5">
                  <div className="text-center mb-6">
                    <h2 className="font-unica text-3xl sm:text-4xl font-bold text-black tracking-tight">Forgot Password</h2>
                    <p className="text-sm text-gray-500 mt-1.5">Enter your registered email address to receive password reset instructions.</p>
                  </div>

                  <form onSubmit={handleSendRecoveryEmail} className="space-y-4">
                    <div>
                      <label className="block text-sm font-semibold text-gray-800 mb-1.5">
                        Email Address
                      </label>
                      <input
                        type="email"
                        autoComplete="email"
                        value={forgotEmail}
                        onChange={(e) => setForgotEmail(e.target.value)}
                        placeholder="your@email.com"
                        required
                        className="w-full bg-gray-50 border border-gray-300 focus:border-black focus:bg-white rounded-2xl px-4 py-3.5 text-sm font-medium text-black placeholder:text-gray-400 outline-none transition-all"
                      />
                    </div>

                    {/* High-Visibility Error/Success Banner directly above Send Recovery Button */}
                    {errorMessage && isForgotPassword ? (
                      <div 
                        key={errorShakeKey}
                        role="alert" 
                        className="p-2.5 bg-red-50 border-2 border-red-300 text-red-700 rounded-xl text-xs sm:text-sm font-semibold animate-shake flex items-center gap-2 shadow-xs"
                      >
                        <svg className="w-4 h-4 shrink-0 text-red-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <circle cx="12" cy="12" r="10" />
                          <line x1="12" y1="8" x2="12" y2="12" />
                          <line x1="12" y1="16" x2="12.01" y2="16" />
                        </svg>
                        <span>{errorMessage}</span>
                      </div>
                    ) : successMessage && isForgotPassword && recoveryStage === 'request' && !successMessage.includes('recovery session established') && !successMessage.includes('password below') ? (
                      <div role="status" className="p-2.5 bg-[#70D100]/15 border border-[#70D100]/60 text-emerald-800 rounded-xl text-xs sm:text-sm font-semibold animate-fadeIn flex items-center gap-2 shadow-xs">
                        <span className="text-base flex-shrink-0">✓</span>
                        <span>{successMessage}</span>
                      </div>
                    ) : null}

                    {(() => {
                      const cleanEmail = (forgotEmail || '').trim().toLowerCase();
                      const status = (cleanEmail && isValidEmail(cleanEmail))
                        ? getSyncedRateLimitStatus(cleanEmail, 'recovery')
                        : { isLimited: false, minutesLeft: 0, secondsLeft: 0, formattedTimeLeft: '', count: 0, remainingAttempts: 3 };
                      const forgotCooldown = (cleanEmail && isValidEmail(cleanEmail)) ? getEmailCooldown(cleanEmail, 'recovery') : 0;
                      const isLimitedActive = Boolean(status.isLimited && (status.secondsLeft > 0 || status.minutesLeft > 0));
                      const isBlocked = isSubmitting || isLimitedActive || forgotCooldown > 0;
                      const waitTime = status.formattedTimeLeft || `${status.minutesLeft || 60}m`;
                      return (
                        <>
                          {isLimitedActive && (
                            <div className="p-3 bg-red-50 border border-red-200 text-red-800 text-xs rounded-xl text-left space-y-1 animate-fadeIn">
                              <p className="font-semibold flex items-center gap-1.5 text-red-900">
                                <span>🛑</span> Hourly limit reached for this email (3 of 3 sent)
                              </p>
                              <p className="text-[11px] text-red-700 leading-relaxed">
                                You have already requested 3 password reset links for <strong className="text-red-900">{cleanEmail}</strong> in the last hour. Please check your inbox (including Spam/Junk) or try again in {waitTime}.
                              </p>
                            </div>
                          )}

                          <button
                            type="submit"
                            disabled={isBlocked}
                            className={`w-full py-3 bg-black text-white font-bold rounded-xl text-sm transition-all shadow-md mt-1 ${
                              isBlocked ? 'opacity-60 cursor-not-allowed' : 'hover:bg-black/85 cursor-pointer'
                            }`}
                          >
                            {isSubmitting
                              ? 'Sending Recovery Email...'
                              : isLimitedActive
                              ? `Hourly limit reached (${waitTime} left)`
                              : forgotCooldown > 0
                              ? `Wait ${forgotCooldown}s to resend`
                              : 'Send Recovery Email'}
                          </button>
                        </>
                      );
                    })()}

                    <div className="text-center pt-2">
                      <button
                        type="button"
                        onClick={handleReturnToLogin}
                        className="text-xs font-semibold text-gray-500 hover:text-black cursor-pointer"
                      >
                        ← Back to Sign In
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {recoveryStage === 'confirm' && (
                <div className="space-y-4 text-center">
                  <h2 className="font-unica text-3xl font-bold text-black tracking-tight">Check your email</h2>
                  <p className="text-sm text-gray-600 mt-1 leading-relaxed">
                    We've sent a password reset link to <span className="font-semibold text-black">{forgotEmail}</span>.
                  </p>
                  <p className="text-xs text-gray-500">
                    Click the link in your email to reset your password.
                  </p>

                  {/* Resend Error Alert if any */}
                  {errorMessage && (
                    <div 
                      key={errorShakeKey}
                      role="alert" 
                      className="p-2.5 bg-red-50 border-2 border-red-300 text-red-700 rounded-xl text-xs sm:text-sm font-semibold animate-shake flex items-center gap-2 shadow-xs text-left"
                    >
                      <svg className="w-4 h-4 shrink-0 text-red-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="10" />
                        <line x1="12" y1="8" x2="12" y2="12" />
                        <line x1="12" y1="16" x2="12.01" y2="16" />
                      </svg>
                      <span>{errorMessage}</span>
                    </div>
                  )}

                  {(() => {
                    const cleanEmail = (forgotEmail || '').trim().toLowerCase();
                    const status = getSyncedRateLimitStatus(cleanEmail, 'recovery');
                    const cooldown = getEmailCooldown(cleanEmail);
                    const isExhausted = Boolean(status.isLimited || Number(status.count) >= 3 || status.remainingAttempts <= 0);
                    const count = isExhausted ? 3 : Math.min(3, Math.max(1, Number(status.count) || 1));
                    const remaining = isExhausted ? 0 : (status.remainingAttempts !== undefined ? status.remainingAttempts : Math.max(0, 3 - count));
                    const waitTime = status.formattedTimeLeft || `${status.minutesLeft || 60}m`;
                    return (
                      <>
                        {/* Resend Success Alert - strictly hidden when red error is active */}
                        {!errorMessage && (successMessage || safeSession.getItem('srmart_recovery_success_msg')) && (
                          <div 
                            role="status" 
                            className="p-2.5 bg-[#70D100]/15 border border-[#70D100]/60 text-emerald-800 rounded-xl text-xs sm:text-sm font-semibold animate-fadeIn flex items-center gap-2 shadow-xs text-left"
                          >
                            <span className="text-base flex-shrink-0">✅</span>
                            <span>{successMessage || safeSession.getItem('srmart_recovery_success_msg') || 'If an account exists with this email, a password recovery link has been sent to your inbox.'}</span>
                          </div>
                        )}

                        <div className="p-3.5 bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-xl text-left space-y-1.5 shadow-xs">
                          <p className="font-semibold flex items-center gap-1.5 text-amber-900">
                            <span>💡</span> Didn't see the email yet?
                          </p>
                          <ul className="list-disc list-inside text-amber-800 space-y-1 text-[11px] leading-relaxed">
                            <li>Check your <strong>Spam / Junk</strong> folder (automated emails often land there).</li>
                            <li>Make sure your account was already registered with <strong className="text-amber-900">{forgotEmail}</strong>.</li>
                            <li>Mails may take 1–2 minutes to process incoming messages.</li>
                          </ul>
                        </div>

                        <div className="flex flex-col gap-2 pt-3 border-t border-gray-100">
                          <button
                            type="button"
                            disabled={isExhausted || cooldown > 0 || isSubmitting}
                            onClick={handleResendRecoveryEmail}
                            className={`text-xs font-semibold py-2.5 px-4 rounded-xl transition-all ${
                              isExhausted || cooldown > 0
                                ? 'text-gray-400 bg-gray-100 cursor-not-allowed opacity-80'
                                : 'text-black bg-gray-100 hover:bg-gray-200 cursor-pointer active:scale-98'
                            }`}
                          >
                            {isSubmitting
                              ? 'Sending Reset Link...'
                              : isExhausted
                              ? `Hourly limit reached (3/3 sent) • Try again in ${waitTime}`
                              : cooldown > 0
                              ? `Resend link in ${cooldown}s (${remaining} left)`
                              : `Didn't receive email? Resend link (${remaining} left)`}
                          </button>

                          <button
                            type="button"
                            onClick={handleReturnToLogin}
                            className="text-xs text-gray-500 hover:text-black cursor-pointer pt-1"
                          >
                            ← Back to Sign In
                          </button>
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}

              {recoveryStage === 'reset' && (
                <div className="space-y-5">
                  <div className="text-center mb-6">
                    <h2 className="font-unica text-3xl sm:text-4xl font-bold text-black tracking-tight">Set New Password</h2>
                    <p className="text-sm text-gray-500 mt-1.5">Please choose a new password of at least 6 characters.</p>
                  </div>

                  <form onSubmit={handleUpdatePassword} className="space-y-4">
                    <div>
                      <label className="block text-sm font-semibold text-gray-800 mb-1.5">
                        New Password
                      </label>
                      <div className="relative">
                        <input
                          type={showNewPassword ? 'text' : 'password'}
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="••••••••"
                          required
                          maxLength={72}
                          autoComplete="new-password"
                          className="w-full bg-gray-50 border border-gray-300 focus:border-black focus:bg-white rounded-2xl px-4 py-3.5 pr-12 text-sm font-medium text-black placeholder:text-gray-400 outline-none transition-all"
                        />
                        <button
                          type="button"
                          onClick={() => setShowNewPassword(!showNewPassword)}
                          className="absolute right-3.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-black cursor-pointer p-1.5 rounded-lg transition-colors flex items-center justify-center"
                          aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                        >
                          {showNewPassword ? (
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                              <line x1="1" y1="1" x2="23" y2="23" />
                            </svg>
                          ) : (
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                              <circle cx="12" cy="12" r="3" />
                            </svg>
                          )}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="block text-sm font-semibold text-gray-800 mb-1.5">
                        Confirm New Password
                      </label>
                      <div className="relative">
                        <input
                          type={showConfirmPassword ? 'text' : 'password'}
                          value={confirmNewPassword}
                          onChange={(e) => setConfirmNewPassword(e.target.value)}
                          placeholder="••••••••"
                          required
                          maxLength={72}
                          autoComplete="new-password"
                          className="w-full bg-gray-50 border border-gray-300 focus:border-black focus:bg-white rounded-2xl px-4 py-3.5 pr-12 text-sm font-medium text-black placeholder:text-gray-400 outline-none transition-all"
                        />
                        <button
                          type="button"
                          onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                          className="absolute right-3.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-black cursor-pointer p-1.5 rounded-lg transition-colors flex items-center justify-center"
                          aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                        >
                          {showConfirmPassword ? (
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                              <line x1="1" y1="1" x2="23" y2="23" />
                            </svg>
                          ) : (
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                              <circle cx="12" cy="12" r="3" />
                            </svg>
                          )}
                        </button>
                      </div>
                    </div>

                    {/* High-Visibility Error/Success Banner directly above Update Password Button */}
                    {errorMessage ? (
                      <div 
                        key={errorShakeKey}
                        role="alert" 
                        className="p-3 bg-red-50 border-2 border-red-300 text-red-700 rounded-xl text-xs sm:text-sm font-semibold animate-shake flex items-center gap-2 shadow-xs text-left"
                      >
                        <svg className="w-4 h-4 shrink-0 text-red-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <circle cx="12" cy="12" r="10" />
                          <line x1="12" y1="8" x2="12" y2="12" />
                          <line x1="12" y1="16" x2="12.01" y2="16" />
                        </svg>
                        <span>{errorMessage}</span>
                      </div>
                    ) : successMessage ? (
                      <div role="status" className="p-2.5 bg-[#70D100]/15 border border-[#70D100]/60 text-emerald-800 rounded-xl text-xs sm:text-sm font-semibold animate-fadeIn flex items-center gap-2 shadow-xs text-left">
                        <span className="text-base flex-shrink-0">✓</span>
                        <span>{successMessage}</span>
                      </div>
                    ) : null}

                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className={`w-full py-3 bg-black text-white font-bold rounded-xl text-sm transition-all shadow-md mt-1 ${
                        isSubmitting ? 'opacity-60 cursor-not-allowed' : 'hover:bg-black/85 cursor-pointer'
                      }`}
                    >
                      {isSubmitting ? 'Updating Password...' : 'Update Password'}
                    </button>

                    <div className="text-center pt-2">
                      <button
                        type="button"
                        onClick={handleReturnToLogin}
                        className="text-xs font-semibold text-gray-500 hover:text-black cursor-pointer"
                      >
                        ← Cancel and back to Sign In
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {recoveryStage === 'success' && (
                <div className="text-center space-y-5 py-4">
                  <div className="w-14 h-14 rounded-full bg-[#70D100]/20 text-[#70D100] border border-[#70D100]/40 flex items-center justify-center mx-auto text-2xl font-bold shadow-sm">
                    ✓
                  </div>

                  <div>
                    <h2 className="font-unica text-3xl font-bold text-black tracking-tight">Password Updated!</h2>
                    <p className="text-sm text-gray-600 mt-2 max-w-sm mx-auto leading-relaxed">
                      Your password has been changed successfully. Redirecting you to login...
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleReturnToLogin}
                    className="w-full py-3.5 bg-black hover:bg-black/85 text-white font-bold rounded-2xl text-sm transition-all cursor-pointer shadow-md"
                  >
                    Go to Login Now →
                  </button>
                </div>
              )}
                    </div>
                  ) : (
                    <>
                    <div className="text-center mb-3 sm:mb-4">
                      <h2 className="font-unica text-2xl sm:text-3xl font-bold text-black tracking-tight">Welcome back</h2>
                      <p className="text-xs sm:text-sm text-gray-500 mt-1">Sign in to manage your campus listings on SRMART</p>
                    </div>

                    {/* Google Sign In Container (Exact Previous UI + Direct In-Page Auth) */}
                    <div className="relative w-full flex items-center justify-center overflow-hidden rounded-xl group border border-gray-300 bg-white hover:bg-gray-50 transition-all shadow-xs mb-1">
                      <div className="w-full flex items-center justify-center gap-2.5 py-2.5 px-4 text-xs sm:text-sm font-semibold text-gray-800 transition-all pointer-events-none select-none">
                        <svg width="18" height="18" viewBox="0 0 24 24">
                          <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                          <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                          <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                          <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                        </svg>
                        <span>Continue with Google</span>
                      </div>
                      <div 
                        ref={googleLoginBtnRef} 
                        className="absolute inset-0 opacity-[0.001] cursor-pointer flex items-center justify-center [&>div]:!w-full [&>div]:!h-full [&_iframe]:!w-full [&_iframe]:!h-full [&_iframe]:!scale-[1.3]"
                        onClick={() => {
                          if (!isGoogleGsiReady || !googleLoginBtnRef.current || googleLoginBtnRef.current.childElementCount === 0) {
                            handleGoogleSignIn();
                          }
                        }}
                      />
                    </div>

                    <div className="relative flex items-center justify-center my-3 sm:my-3.5">
                      <div className="border-t border-gray-200 w-full" />
                      <span className="bg-white px-3 text-[11px] font-semibold text-gray-400 absolute">or</span>
                    </div>

                    <form onSubmit={handleLoginSubmit} className="space-y-3">
                      <div>
                        <label htmlFor="login-email" className="block text-xs font-semibold text-gray-800 mb-1">
                          Email
                        </label>
                        <input
                          id="login-email"
                          type="email"
                          autoComplete="email"
                          value={loginEmail}
                          onChange={(e) => setLoginEmail(e.target.value)}
                          placeholder="your@email.com"
                          required
                          className="w-full bg-gray-50 border border-gray-300 focus:border-black focus:bg-white rounded-xl px-3.5 py-2.5 text-sm font-medium text-black placeholder:text-gray-400 outline-none transition-all"
                        />
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label htmlFor="login-password" className="block text-xs font-semibold text-gray-800">
                            Password
                          </label>
                          <button
                            type="button"
                            onClick={() => {
                              setIsForgotPassword(true);
                              setRecoveryStage('request');
                              const prefill = (loginEmail || '').trim().toLowerCase();
                              setForgotEmail(prefill);
                              safeSession.setItem('srmart_forgot_email', prefill);
                              setErrorMessage('');
                              setSuccessMessage('');
                              window.history.replaceState(null, '', '/forgot-password');
                              handleNav('/forgot-password', null, { replace: true });
                            }}
                            className="text-xs font-semibold text-black hover:underline cursor-pointer"
                          >
                            Forgot password?
                          </button>
                        </div>
                        <div className="relative">
                          <input
                            id="login-password"
                            type={showPassword ? 'text' : 'password'}
                            autoComplete="current-password"
                            value={loginPassword}
                            onChange={(e) => setLoginPassword(e.target.value)}
                            placeholder="••••••••"
                            required
                            maxLength={72}
                            className="w-full bg-gray-50 border border-gray-300 focus:border-black focus:bg-white rounded-xl pl-3.5 pr-10 py-2.5 text-sm font-medium text-black placeholder:text-gray-400 outline-none transition-all"
                          />
                          <button
                            type="button"
                            aria-label={showPassword ? 'Hide password' : 'Show password'}
                            onClick={() => setShowPassword(!showPassword)}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 cursor-pointer"
                          >
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              {showPassword ? (
                                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24M1 1l22 22" />
                              ) : (
                                <>
                                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                                  <circle cx="12" cy="12" r="3" />
                                </>
                              )}
                            </svg>
                          </button>
                        </div>
                      </div>

                      {/* Noticeable Error Alert directly above Log In button */}
                      {errorMessage && !isRegister && (
                        <div 
                          key={errorShakeKey}
                          role="alert" 
                          className="p-2.5 bg-red-50 border-2 border-red-300 text-red-700 rounded-xl text-xs sm:text-sm font-semibold animate-shake flex items-center gap-2 shadow-xs"
                        >
                          <svg className="w-4 h-4 shrink-0 text-red-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <circle cx="12" cy="12" r="10" />
                          <line x1="12" y1="8" x2="12" y2="12" />
                          <line x1="12" y1="16" x2="12.01" y2="16" />
                        </svg>
                          <span>{errorMessage}</span>
                        </div>
                      )}

                      {successMessage && !unconfirmedEmailPending && !isRegister && !isForgotPassword && recoveryStage !== 'reset' && !successMessage.includes('recovery') && !successMessage.includes('password below') && (
                        <div 
                          role="status" 
                          className="p-2.5 bg-[#70D100]/15 border border-[#70D100]/60 text-emerald-800 rounded-xl text-xs sm:text-sm font-semibold animate-fadeIn flex items-center gap-2 shadow-xs"
                        >
                          <span className="text-base flex-shrink-0">✓</span>
                          <span>{successMessage}</span>
                        </div>
                      )}

                      {/* Consolidated Clean Email Confirmation Card on Login */}
                      {unconfirmedEmailPending && !isRegister && (
                        <div className="p-3 bg-amber-50/90 border border-amber-300/80 rounded-xl text-xs space-y-2 text-amber-950 animate-fadeIn text-left shadow-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-start gap-2">
                              <span className="text-base flex-shrink-0 mt-0.5">📬</span>
                              <div>
                                <p className="font-semibold text-xs sm:text-[13px] text-amber-950">
                                  Confirm your email to log in
                                </p>
                                <p className="text-amber-800 text-[11px] sm:text-xs mt-0.5 leading-snug">
                                  Activation link sent to <strong className="text-amber-950 font-semibold">{unconfirmedEmailPending}</strong>. Please check your inbox & spam folder.
                                </p>
                                {resendNotice && (
                                  <p className="text-emerald-700 font-semibold text-[11px] mt-1 flex items-center gap-1 animate-fadeIn">
                                    <span>✓</span>
                                    <span>{resendNotice}</span>
                                  </p>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setUnconfirmedEmailPending(null);
                                safeSession.removeItem('srmart_unconfirmed_email');
                                setResendNotice('');
                              }}
                              className="text-amber-400 hover:text-amber-700 p-0.5 rounded cursor-pointer transition-colors"
                              title="Dismiss notice"
                            >
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <line x1="18" y1="6" x2="6" y2="18"></line>
                                <line x1="6" y1="6" x2="18" y2="18"></line>
                              </svg>
                            </button>
                          </div>

                          {(() => {
                            const status = getSyncedRateLimitStatus(unconfirmedEmailPending, 'verification');
                            return (
                              <div className="space-y-1.5 pt-1.5 border-t border-amber-200/70">
                                <div className="flex items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    disabled={isResendingVerification || resendCooldown > 0 || status.isLimited}
                                    onClick={handleResendVerification}
                                    className={`text-xs font-semibold px-2.5 py-1 rounded-lg border transition-all ${
                                      resendCooldown > 0 || isResendingVerification || status.isLimited
                                        ? 'bg-amber-100 text-amber-500 border-amber-200 cursor-not-allowed'
                                        : 'bg-white text-black border-amber-300 hover:bg-amber-100 cursor-pointer shadow-2xs'
                                    }`}
                                  >
                                    {isResendingVerification
                                      ? 'Sending...'
                                      : status.isLimited
                                      ? `Wait ${status.minutesLeft || 60}m`
                                      : resendCooldown > 0
                                      ? `Resend in ${resendCooldown}s`
                                      : 'Resend Link'}
                                  </button>
                                  <span className={`text-[10px] sm:text-[11px] font-medium ${
                                    status.isLimited ? 'text-red-600 font-semibold' : 'text-amber-700'
                                  }`}>
                                    {status.isLimited
                                      ? 'Hourly limit reached (3/3)'
                                      : `${status.remainingAttempts} of ${status.max} left this hr`}
                                  </span>
                                </div>
                                {status.isLimited && (
                                  <p className="text-[11px] text-red-600 font-medium text-left animate-fadeIn">
                                    Hourly limit reached: 3 verification emails have already been sent to this address in the last hour. Please check your Spam / Junk folder or try again in {status.minutesLeft || 60}m.
                                  </p>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={isSubmitting}
                        className={`w-full py-3 bg-black text-white font-bold rounded-xl text-sm transition-all shadow-md mt-1.5 ${
                          isSubmitting ? 'opacity-60 cursor-not-allowed' : 'hover:bg-black/85 cursor-pointer'
                        }`}
                      >
                        {isSubmitting ? 'Signing In...' : 'Log In'}
                      </button>
                    </form>

                    </>
                  )}
                  </div>
                </div>

                {/* PANEL 2: REGISTRATION (CLEAN 2-COLUMN GRID WITH NORMAL EMAIL LABEL) */}
                <div className="w-1/2 px-2 sm:px-4" inert={!isRegister}>
                  
                  {/* Top Header Row with Title & Google OAuth */}
                  <div className="text-center mb-5">
                    <h2 className="font-unica text-3xl font-bold text-black tracking-tight">Create an account</h2>
                    <p className="text-sm text-gray-500 mt-1">Join the student marketplace at SRM</p>
                  </div>

                  {/* Google Sign In Container (Exact Previous UI + Direct In-Page Auth) */}
                  <div className="relative w-full max-w-sm mx-auto flex items-center justify-center overflow-hidden rounded-2xl group border border-gray-300 bg-white hover:bg-gray-50 transition-all shadow-sm mb-4">
                    <div className="w-full flex items-center justify-center gap-3 py-3 px-4 text-xs font-semibold text-gray-800 transition-all pointer-events-none select-none">
                      <svg width="18" height="18" viewBox="0 0 24 24">
                        <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                        <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                        <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                        <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                      </svg>
                      <span>Sign up with Google</span>
                    </div>
                    <div 
                      ref={googleRegisterBtnRef} 
                      className="absolute inset-0 opacity-[0.001] cursor-pointer flex items-center justify-center [&>div]:!w-full [&>div]:!h-full [&_iframe]:!w-full [&_iframe]:!h-full [&_iframe]:!scale-[1.3]"
                      onClick={() => {
                        if (!isGoogleGsiReady || !googleRegisterBtnRef.current || googleRegisterBtnRef.current.childElementCount === 0) handleGoogleSignIn();
                      }}
                    />
                  </div>

                  <div className="relative flex items-center justify-center my-4 max-w-sm mx-auto">
                    <div className="border-t border-gray-200 w-full" />
                    <span className="bg-white px-3 text-xs font-semibold text-gray-400 absolute">or</span>
                  </div>

                  {/* 2-COLUMN GRID FOR ALL 6 REGISTRATION FIELDS */}
                  <form onSubmit={handleRegisterSubmit} className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3.5">
                    
                    {/* 1. Full Name */}
                    <div>
                      <label htmlFor="register-name" className="block text-xs font-semibold text-gray-800 mb-1">
                        Full Name
                      </label>
                      <input
                        id="register-name"
                        type="text"
                        autoComplete="name"
                        value={regName}
                        onChange={(e) => setRegName(e.target.value)}
                        placeholder="e.g. Rahul Sharma"
                        required
                        className="w-full bg-gray-50 border border-gray-300 focus:border-black focus:bg-white rounded-2xl px-4 py-3 text-xs font-medium text-black placeholder:text-gray-400 outline-none transition-all"
                      />
                    </div>

                    {/* 2. Email */}
                    <div>
                      <label htmlFor="register-email" className="block text-xs font-semibold text-gray-800 mb-1">
                        Email
                      </label>
                      <input
                        id="register-email"
                        type="email"
                        autoComplete="email"
                        value={regEmail}
                        onChange={(e) => setRegEmail(e.target.value)}
                        placeholder="your@email.com"
                        required
                        className="w-full bg-gray-50 border border-gray-300 focus:border-black focus:bg-white rounded-2xl px-4 py-3 text-xs font-medium text-black placeholder:text-gray-400 outline-none transition-all"
                      />
                    </div>

                    {/* 3. Department */}
                    <div>
                      <label htmlFor="register-department" className="block text-xs font-semibold text-gray-800 mb-1">
                        Department
                      </label>
                      <select
                        id="register-department"
                        value={regDepartment}
                        onChange={(e) => setRegDepartment(e.target.value)}
                        className="w-full bg-gray-50 border border-gray-300 focus:border-black focus:bg-white rounded-2xl px-4 py-3 text-xs font-medium text-black outline-none transition-all cursor-pointer"
                      >
                        <option value="CTech Department">CTech Department</option>
                        <option value="DSBS Department">DSBS Department</option>
                        <option value="CINTEL Department">CINTEL Department</option>
                        <option value="NWC Department">NWC Department</option>
                        <option value="Electronics & Comm (ECE)">Electronics & Comm (ECE)</option>
                        <option value="Electrical & Electronics (EEE)">Electrical & Electronics (EEE)</option>
                        <option value="Mechanical Eng (MECH)">Mechanical Eng (MECH)</option>
                        <option value="Civil Eng">Civil Eng</option>
                        <option value="Biotechnology">Biotechnology</option>
                        <option value="Aerospace">Aerospace</option>
                        <option value="MBA">MBA</option>
                        <option value="Medical">Medical</option>
                        <option value="Humanities">Humanities</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>

                    {/* 4. Year of Study */}
                    <div>
                      <label htmlFor="register-year" className="block text-xs font-semibold text-gray-800 mb-1">
                        Year of Study
                      </label>
                      <select
                        id="register-year"
                        value={regYear}
                        onChange={(e) => setRegYear(e.target.value)}
                        className="w-full bg-gray-50 border border-gray-300 focus:border-black focus:bg-white rounded-2xl px-4 py-3 text-xs font-medium text-black outline-none transition-all cursor-pointer"
                      >
                        <option value="1st Year">1st Year</option>
                        <option value="2nd Year">2nd Year</option>
                        <option value="3rd Year">3rd Year</option>
                        <option value="4th Year">4th Year</option>
                        <option value="Postgraduate">Postgraduate</option>
                        <option value="PhD">PhD</option>
                      </select>
                    </div>

                    {/* 5. Password */}
                    <div>
                      <label htmlFor="register-password" className="block text-xs font-semibold text-gray-800 mb-1">
                        Password
                      </label>
                      <div className="relative">
                        <input
                          id="register-password"
                          type={showRegPassword ? 'text' : 'password'}
                          value={regPassword}
                          onChange={(e) => setRegPassword(e.target.value)}
                          placeholder="••••••••"
                          required
                          maxLength={72}
                          className="w-full bg-gray-50 border border-gray-300 focus:border-black focus:bg-white rounded-2xl pl-4 pr-10 py-3 text-xs font-medium text-black placeholder:text-gray-400 outline-none transition-all"
                        />
                        <button
                          type="button"
                          aria-label={showRegPassword ? 'Hide password' : 'Show password'}
                          onClick={() => setShowRegPassword(!showRegPassword)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 cursor-pointer"
                        >
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            {showRegPassword ? (
                              <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24M1 1l22 22" />
                            ) : (
                              <>
                                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                                <circle cx="12" cy="12" r="3" />
                              </>
                            )}
                          </svg>
                        </button>
                      </div>
                    </div>

                    {/* 6. Confirm Password */}
                    <div>
                      <label htmlFor="register-confirm-password" className="block text-xs font-semibold text-gray-800 mb-1">
                        Confirm Password
                      </label>
                      <div className="relative">
                        <input
                          id="register-confirm-password"
                          type={showRegConfirmPassword ? 'text' : 'password'}
                          value={regConfirmPassword}
                          onChange={(e) => setRegConfirmPassword(e.target.value)}
                          placeholder="re-enter password"
                          required
                          maxLength={72}
                          className="w-full bg-gray-50 border border-gray-300 focus:border-black focus:bg-white rounded-2xl pl-4 pr-10 py-3 text-xs font-medium text-black placeholder:text-gray-400 outline-none transition-all"
                        />
                        <button
                          type="button"
                          aria-label={showRegConfirmPassword ? 'Hide confirmation password' : 'Show confirmation password'}
                          onClick={() => setShowRegConfirmPassword(!showRegConfirmPassword)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 cursor-pointer"
                        >
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            {showRegConfirmPassword ? (
                              <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24M1 1l22 22" />
                            ) : (
                              <>
                                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                                <circle cx="12" cy="12" r="3" />
                              </>
                            )}
                          </svg>
                        </button>
                      </div>
                    </div>

                    {/* Action Button Spanning Both Columns */}
                    <div className="col-span-1 sm:col-span-2 pt-1 space-y-2">
                      {errorMessage && isRegister && (
                        <div 
                          key={errorShakeKey}
                          role="alert" 
                          className="p-2.5 bg-red-50 border-2 border-red-300 text-red-700 rounded-xl text-xs sm:text-sm font-semibold animate-shake flex items-center gap-2 shadow-xs"
                        >
                          <svg className="w-4 h-4 shrink-0 text-red-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <circle cx="12" cy="12" r="10" />
                          <line x1="12" y1="8" x2="12" y2="12" />
                          <line x1="12" y1="16" x2="12.01" y2="16" />
                        </svg>
                          <span>{errorMessage}</span>
                        </div>
                      )}
                      {successMessage && !unconfirmedEmailPending && isRegister && !isForgotPassword && recoveryStage !== 'reset' && !successMessage.includes('recovery') && !successMessage.includes('password below') && (
                        <div 
                          role="status" 
                          className="p-2.5 bg-[#70D100]/15 border border-[#70D100]/60 text-emerald-800 rounded-xl text-xs sm:text-sm font-semibold animate-fadeIn flex items-center gap-2 shadow-xs"
                        >
                          <span className="text-base flex-shrink-0">✓</span>
                          <span>{successMessage}</span>
                        </div>
                      )}

                      {/* Consolidated Clean Email Confirmation Card on Register */}
                      {unconfirmedEmailPending && isRegister && (
                        <div className="p-3 bg-amber-50/90 border border-amber-300/80 rounded-xl text-xs space-y-2 text-amber-950 animate-fadeIn text-left shadow-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-start gap-2">
                              <span className="text-base flex-shrink-0 mt-0.5">📬</span>
                              <div>
                                <p className="font-semibold text-xs sm:text-[13px] text-amber-950">
                                  Confirm your email to continue
                                </p>
                                <p className="text-amber-800 text-[11px] sm:text-xs mt-0.5 leading-snug">
                                  Activation link sent to <strong className="text-amber-950 font-semibold">{unconfirmedEmailPending}</strong>. Please check your inbox & spam folder.
                                </p>
                                {resendNotice && (
                                  <p className="text-emerald-700 font-semibold text-[11px] mt-1 flex items-center gap-1 animate-fadeIn">
                                    <span>✓</span>
                                    <span>{resendNotice}</span>
                                  </p>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setUnconfirmedEmailPending(null);
                                safeSession.removeItem('srmart_unconfirmed_email');
                                setResendNotice('');
                              }}
                              className="text-amber-400 hover:text-amber-700 p-0.5 rounded cursor-pointer transition-colors"
                              title="Dismiss notice"
                            >
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <line x1="18" y1="6" x2="6" y2="18"></line>
                                <line x1="6" y1="6" x2="18" y2="18"></line>
                              </svg>
                            </button>
                          </div>

                          {(() => {
                            const status = getSyncedRateLimitStatus(unconfirmedEmailPending, 'verification');
                            return (
                              <div className="space-y-1.5 pt-1.5 border-t border-amber-200/70">
                                <div className="flex items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    disabled={isResendingVerification || resendCooldown > 0 || status.isLimited}
                                    onClick={handleResendVerification}
                                    className={`text-xs font-semibold px-2.5 py-1 rounded-lg border transition-all ${
                                      resendCooldown > 0 || isResendingVerification || status.isLimited
                                        ? 'bg-amber-100 text-amber-500 border-amber-200 cursor-not-allowed'
                                        : 'bg-white text-black border-amber-300 hover:bg-amber-100 cursor-pointer shadow-2xs'
                                    }`}
                                  >
                                    {isResendingVerification
                                      ? 'Sending...'
                                      : status.isLimited
                                      ? `Wait ${status.minutesLeft || 60}m`
                                      : resendCooldown > 0
                                      ? `Resend in ${resendCooldown}s`
                                      : 'Resend Link'}
                                  </button>
                                  <span className={`text-[10px] sm:text-[11px] font-medium ${
                                    status.isLimited ? 'text-red-600 font-semibold' : 'text-amber-700'
                                  }`}>
                                    {status.isLimited
                                      ? 'Hourly limit reached (3/3)'
                                      : `${status.remainingAttempts} of ${status.max} left this hr`}
                                  </span>
                                </div>
                                {status.isLimited && (
                                  <p className="text-[11px] text-red-600 font-medium text-left animate-fadeIn">
                                    Hourly limit reached: 3 verification emails have already been sent to this address in the last hour. Please check your Spam / Junk folder or try again in {status.minutesLeft || 60}m.
                                  </p>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      )}
                      <button
                        type="submit"
                        disabled={isSubmitting}
                        className={`w-full py-3 bg-black text-white font-bold rounded-xl text-sm transition-all shadow-md ${
                          isSubmitting ? 'opacity-60 cursor-not-allowed' : 'hover:bg-black/85 cursor-pointer'
                        }`}
                      >
                        {isSubmitting ? 'Creating Account...' : 'Create Account'}
                      </button>
                    </div>

                  </form>
                </div>
              </div>
            </div>

        </div>

      </main>

    </div>
  );
}
