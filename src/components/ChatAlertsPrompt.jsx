import React, { useEffect, useState } from 'react';
import {
  getPushPermissionState,
  isIOSBrowserWithoutInstall,
  isPushSupported,
  subscribeToPushNotifications,
  syncExistingPushSubscription,
} from '../services/pushService';

const SNOOZE_KEY = 'srmart_push_prompt_snoozed_until';
const SNOOZE_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

export default function ChatAlertsPrompt({ currentUser, hasEngagement = false, showToast }) {
  const [visible, setVisible] = useState(false);
  const [subscribing, setSubscribing] = useState(false);
  const [subscriptionSynced, setSubscriptionSynced] = useState(false);

  // Keep push subscription synced across refreshes whenever permission is already granted;
  // if Supabase registration fails, keep the prompt eligible so the user can retry.
  useEffect(() => {
    let active = true;
    if (!currentUser?.id || !isPushSupported()) {
      setSubscriptionSynced(false);
      return undefined;
    }
    if (getPushPermissionState() === 'granted') {
      syncExistingPushSubscription(currentUser.id)
        .then((ok) => {
          if (!active) return;
          setSubscriptionSynced(Boolean(ok));
          if (ok) setVisible(false);
        })
        .catch(() => {
          if (active) setSubscriptionSynced(false);
        });
    } else {
      setSubscriptionSynced(false);
    }
    return () => {
      active = false;
    };
  }, [currentUser?.id]);

  // Decide gently when to invite the signed-in user to turn on instant chat alerts
  useEffect(() => {
    if (!currentUser?.id || !hasEngagement) {
      setVisible(false);
      return;
    }
    if (!isPushSupported() || isIOSBrowserWithoutInstall()) return;
    const perm = getPushPermissionState();
    if (perm === 'denied' || (perm === 'granted' && subscriptionSynced)) {
      setVisible(false);
      return;
    }

    try {
      const snoozedUntil = Number(localStorage.getItem(SNOOZE_KEY) || 0);
      if (Number.isFinite(snoozedUntil) && snoozedUntil > Date.now()) {
        return;
      }
    } catch {
      // Proceed cleanly
    }

    const timer = setTimeout(() => {
      const currentPerm = getPushPermissionState();
      if (currentPerm === 'default' || (currentPerm === 'granted' && !subscriptionSynced)) {
        setVisible(true);
      }
    }, 1800);

    return () => clearTimeout(timer);
  }, [currentUser?.id, hasEngagement, subscriptionSynced]);

  if (!visible || !currentUser?.id) return null;

  const handleEnable = async () => {
    if (subscribing) return;
    setSubscribing(true);
    try {
      const res = await subscribeToPushNotifications(currentUser.id);
      if (res.ok) {
        setSubscriptionSynced(true);
        setVisible(false);
        showToast?.({
          type: 'success',
          title: 'Instant Alerts On',
          message: 'You will get lock-screen notifications when buyers message you.',
        });
      } else if (res.reason === 'denied') {
        setVisible(false);
        showToast?.({
          type: 'info',
          title: 'Alerts Blocked',
          message: 'Allow notifications in your browser site settings anytime to get buyer alerts.',
        });
      } else if (res.reason === 'not_configured') {
        setVisible(false);
      } else {
        showToast?.({
          type: 'error',
          title: 'Could Not Enable Alerts',
          message: 'Please allow notifications in your browser settings and try again.',
        });
      }
    } finally {
      setSubscribing(false);
    }
  };

  const handleDismiss = () => {
    setVisible(false);
    try {
      localStorage.setItem(SNOOZE_KEY, String(Date.now() + SNOOZE_DURATION_MS));
    } catch {}
  };

  return (
    <div
      role="status"
      data-chat-alert-prompt=""
      className="fixed top-[72px] sm:top-auto sm:bottom-6 left-3 right-3 sm:left-6 sm:right-auto sm:max-w-[360px] z-40 animate-fadeIn"
    >
      <div className="bg-[#0f110d]/95 backdrop-blur-xl border border-[#70D100]/40 rounded-2xl p-3.5 shadow-[0_12px_36px_rgba(0,0,0,0.65)] flex items-center justify-between gap-3 text-white">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#70D100]/15 border border-[#70D100]/35 text-[#70D100] flex items-center justify-center shrink-0">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
              <path d="M13.73 21a2 2 0 0 1-3.46 0" />
            </svg>
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#F7F7F5] leading-tight truncate">
              Get instant buyer alerts
            </p>
            <p className="text-[11px] text-white/60 leading-snug truncate mt-0.5">
              Lock-screen pings when someone messages you.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={subscribing}
            onClick={handleEnable}
            className="px-3 py-1.5 rounded-full bg-[#70D100] hover:bg-[#7ce600] text-black text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer disabled:opacity-50"
          >
            {subscribing ? 'On...' : 'Turn On'}
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            className="p-1.5 rounded-full text-white/45 hover:text-white transition-colors cursor-pointer"
            aria-label="Dismiss chat alerts prompt"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}
