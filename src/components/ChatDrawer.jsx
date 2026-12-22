import { ArrowLeft, Bell, BellOff, RefreshCw, ShieldAlert, X } from 'lucide-react';
import PrivateChatPhoto from './PrivateChatPhoto';
import { shouldFollowChatAppend, unreadAnchorFromMessages, applyIncomingReadBoundary, startUnreadBannerDismissal, isUnreadMarkerVisible } from '../utils/chatUnread';
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { flushSync } from 'react-dom';
import { useMarketplace, getDeletedListingIds } from '../context/MarketplaceContext';
import { chatService } from '../services/chatService';
import { generateUUID } from '../utils/uuid';
import { sanitizeAvatar } from '../utils/avatarUtils';
import { getOptimizedImageUrl } from '../utils/cdnUtils';
import ImageLightboxModal from './ImageLightboxModal';
import { acquireBodyScrollLock, releaseBodyScrollLock } from '../hooks/useModalFocusTrap';
import { copyTextToClipboard } from '../utils/clipboardUtils';
import { normalizeError } from '../utils/errorHandler';
import { ChatMeetupBubble, ChatMeetupModal } from './ChatMeetupCard';
import { featureService } from '../services/featureService';
import { disableDeviceChatPush, getDeviceChatPushEnabled, getPushPermissionState, getPushSetupMessage, subscribeToPushNotifications } from '../services/pushService';
import { afterChatHistorySettles, rewindChatHistory } from '../utils/chatDrawerHistory';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { isUUID } from '../services/authService';
import { isAppViewDevice, useIsAppView } from '../utils/deviceDetection';
import {
  getNotificationPrefs,
  isConversationMuted,
  toggleMuteConversation,
} from '../utils/notificationPrefs';

const headerActionClass = "inline-flex size-9 items-center justify-center rounded-full transition-colors shrink-0 hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#70D100] disabled:opacity-50 sm:size-10";

const getChatDraftKey = (convId, prodId) => {
  if (convId) return `srmart_chat_draft_conv_${convId}`;
  if (prodId) return `srmart_chat_draft_prod_${prodId}`;
  return 'srmart_chat_draft_general';
};

/**
 * Builds ordered, deduplicated candidate image URLs for a chat item card before falling back to placeholder.
 */
const getChatItemImageCandidates = (product, conv = null) => {
  const candidates = [];
  const pushValid = (raw) => {
    const str = typeof raw === 'string' ? raw.trim() : (typeof raw?.image_url === 'string' ? raw.image_url.trim() : '');
    if (!str || str === 'null' || str === 'undefined' || str.includes('placeholder')) return;
    const optimized = getOptimizedImageUrl(str);
    if (optimized && !candidates.includes(optimized)) {
      candidates.push(optimized);
    }
  };

  pushValid(product?.specifications?.coverViewImages?.[0]);
  pushValid(product?.specifications?.coverViewImages?.['0']);
  pushValid(product?.cover_image_url);
  pushValid(product?.coverImage);
  pushValid(product?.specifications?.coverImage);
  pushValid(product?.cover_image);
  pushValid(product?.specifications?.cover_image);
  if (Array.isArray(product?.images)) {
    product.images.forEach(pushValid);
  }
  pushValid(product?.image);
  pushValid(conv?.productImage);
  pushValid(conv?.productFallbackImage);

  candidates.push('/images/placeholder.svg');
  return candidates;
};

/**
 * Generates role-aware conversation starter suggestions for buyers and sellers.
 */
const getChatStarterSuggestions = ({ isSeller, isSold, isDeleted, pickupSpot, category, existingMessages }) => {
  if (isDeleted) return [];

  let base = [];
  if (isSeller) {
    base = isSold
      ? ['Sorry, this item has just been sold!']
      : [
        "Yes, it's still available!",
        pickupSpot ? `Can meet near ${pickupSpot} today.` : 'When can you pick this up on campus?',
        'Price is slightly negotiable.',
      ];
  } else if (!isSold) {
    base = [
      'Hi! Is this still available?',
      "What's the best price you can do?",
      pickupSpot ? `Can we meet near ${pickupSpot}?` : (category === 'Flat Deals' ? 'Can I visit the flat this week?' : 'Can we meet on campus today?'),
    ];
  }

  const sentSet = new Set(
    (Array.isArray(existingMessages) ? existingMessages : [])
      .map((m) => String(m?.text || '').trim().toLowerCase())
      .filter(Boolean)
  );
  return base.filter((txt) => !sentSet.has(txt.trim().toLowerCase())).slice(0, 3);
};

const getStoredChatDraft = (convId, prodId) => {
  try {
    if (typeof window === 'undefined') return '';
    if (convId) {
      const draft = localStorage.getItem(`srmart_chat_draft_conv_${convId}`);
      if (draft) return draft;
    }
    if (prodId) {
      const prodDraft = localStorage.getItem(`srmart_chat_draft_prod_${prodId}`);
      if (prodDraft) return prodDraft;
    }
    const lastKey = localStorage.getItem('srmart_chat_draft_last_key');
    if (lastKey && (!convId || lastKey.includes(String(convId)))) {
      const lastDraft = localStorage.getItem(lastKey);
      if (lastDraft) return lastDraft;
    }
    return '';
  } catch {
    return '';
  }
};

export default function ChatDrawer({ onNavigate, openMessagesBtnRef }) {
  const {
    isChatDrawerOpen,
    setIsChatDrawerOpen,
    conversations,
    setConversations,
    notifications,
    activeConversationId,
    setActiveConversationId,
    activeChatProduct,
    setActiveChatProduct,
    products,
    toggleSoldStatus,
    addMessageToActiveChat,
    unsendMessage,
    currentUser,
    isSupabaseConfigured,
    markConversationNotificationsRead,
    activeRoleFilter,
    setActiveRoleFilter,
    selectedItemFilter,
    setSelectedItemFilter,
    pinnedConvIds,
    togglePinConv,
    spamConvIds = [],
    mutedConvIds = [],
    toggleMuteConv,
    markConvAsSpam,
    unmarkConvSpam,
    submitReport,
    openUserProfileModal,
    isListingReported,
    openAuthModal,
    refreshChatInbox,
    fetchOlderConversations,
  } = useMarketplace();

  const [olderInbox, setOlderInbox] = useState({ userId: null, cursor: null, status: 'idle' });
  const inboxUserId = currentUser?.id;
  const inboxPage = olderInbox.userId === inboxUserId ? olderInbox : { cursor: null, status: 'idle' };
  const loadOlderInbox = async () => {
    if (inboxPage.status === 'loading') return;
    setOlderInbox({ userId: inboxUserId, cursor: inboxPage.cursor, status: 'loading' });
    try {
      const cursor = await fetchOlderConversations(inboxPage.cursor);
      setOlderInbox(previous => previous.userId === inboxUserId
        ? { userId: inboxUserId, cursor, status: cursor ? 'idle' : 'done' }
        : previous);
    } catch {
      setOlderInbox(previous => previous.userId === inboxUserId ? { ...previous, status: 'error' } : previous);
    }
  };

  const handleNav = (path) => {
    if (typeof onNavigate === 'function') {
      onNavigate(path);
    } else if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new Event('popstate'));
    }
  };

  const [inputText, setInputText] = useState(() => {
    try {
      if (typeof window === 'undefined') return '';
      const convId = sessionStorage.getItem('srmart_active_conv_id');
      let prodId = null;
      try {
        const p = sessionStorage.getItem('srmart_active_chat_product');
        if (p) prodId = JSON.parse(p)?.id;
      } catch { }
      const saved = getStoredChatDraft(convId, prodId);
      if (saved) return saved;

      const lastKey = localStorage.getItem('srmart_chat_draft_last_key');
      if (lastKey) {
        return localStorage.getItem(lastKey) || '';
      }
      return '';
    } catch {
      return '';
    }
  });
  const [selectedFile, setSelectedFile] = useState(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [deletingMsgId, setDeletingMsgId] = useState(null);
  const [activeMenuMsgId, setActiveMenuMsgId] = useState(null);
  const [copiedMsgId, setCopiedMsgId] = useState(null);
  const [showAttachMenu, setShowAttachMenu] = useState(false);
  const [activeMeetup, setActiveMeetup] = useState(null);
  const [isMeetupModalOpen, setIsMeetupModalOpen] = useState(false);
  const meetupCardRef = useRef(null);
  const meetupLoadSeqRef = useRef(0);
  const [lightboxImage, setLightboxImage] = useState(null);
  const lightboxReturnFocusRef = useRef(null);
  const lastDrawerTriggerRef = useRef(null);
  const wasDrawerOpenRef = useRef(false);
  const [activeMessages, setActiveMessages] = useState([]);
  const [loadedConvId, setLoadedConvId] = useState(null);
  const [messagesLoadError, setMessagesLoadError] = useState('');
  const [messagesRetryTick, setMessagesRetryTick] = useState(0);
  const [newMessagesDividerId, setNewMessagesDividerId] = useState(null);
  const [isBannerViewed, setIsBannerViewed] = useState(false);
  const [fadingDividerId, setFadingDividerId] = useState(null);
  const dividerRemovalAnchorRef = useRef(null);
  const unreadSessionRef = useRef({ convId: null, isUnread: false, unreadCount: 0 });
  const isProgrammaticScrollRef = useRef(false);
  const bannerViewedRef = useRef(false);
  const dividerIdRef = useRef(null);
  dividerIdRef.current = newMessagesDividerId;
  bannerViewedRef.current = isBannerViewed;
  const pendingFilesMapRef = useRef(new Map());
  const activeMenuMsgIdRef = useRef(activeMenuMsgId);
  activeMenuMsgIdRef.current = activeMenuMsgId;
  const chatDrawerPanelRef = useRef(null);
  const wasChatDrawerOpenRef = useRef(isChatDrawerOpen);

  // Restore keyboard focus to the opener button when closing the chat drawer
  useEffect(() => {
    if (wasChatDrawerOpenRef.current && !isChatDrawerOpen) {
      const panel = chatDrawerPanelRef.current;
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      const shouldRestore = !active || active === document.body || (panel && panel.contains(active));
      if (panel && active && panel.contains(active)) {
        try {
          active.blur();
        } catch { }
      }
      const btn = openMessagesBtnRef.current;
      if (shouldRestore && btn && typeof btn.focus === 'function' && btn.getClientRects().length > 0) {
        requestAnimationFrame(() => btn.focus());
      }
      setShowAttachMenu(false);
      setSelectedFile(null);
      setImagePreviewUrl((prevUrl) => {
        if (prevUrl && !sendQueueRef.current.some((t) => t?.localPreviewUrl === prevUrl)) {
          try { URL.revokeObjectURL(prevUrl); } catch { }
        }
        return null;
      });
    }
    wasChatDrawerOpenRef.current = isChatDrawerOpen;
  }, [isChatDrawerOpen]);

  // Clear unsent inputs and cached conversation state on user sign out or account switch
  useEffect(() => {
    setInputText('');
    setShowAttachMenu(false);
    setSelectedFile(null);
    setActiveMessages([]);
    setLoadedConvId(null);
    setImagePreviewUrl((prevUrl) => {
      if (prevUrl) {
        try { URL.revokeObjectURL(prevUrl); } catch { }
      }
      return null;
    });
    deletedMsgIdsRef.current = chatService.getUnsentMessageIds();
    lastKnownConvMapRef.current.clear();
    pendingFilesMapRef.current.clear();
  }, [currentUser?.id]);

  // Start the dismissal clock only after the divider is actually visible.
  useEffect(() => {
    if (!newMessagesDividerId) {
      bannerViewedRef.current = false;
      setIsBannerViewed(false);
      return;
    }
    if (!isChatDrawerOpen || isBannerViewed) return;
    const root = messagesContainerRef.current;
    const marker = root?.querySelector('#first-unread-marker');
    if (!root || !marker) return;
    const markViewed = () => {
      if (document.visibilityState !== 'visible' ||
          String(dividerIdRef.current) !== String(newMessagesDividerId) ||
          !isUnreadMarkerVisible(root.getBoundingClientRect(), marker.getBoundingClientRect())) return;
      bannerViewedRef.current = true;
      setIsBannerViewed(true);
    };
    const observer = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(markViewed, { root, threshold: 0.6 }) : null;
    observer?.observe(marker);
    document.addEventListener('visibilitychange', markViewed);
    markViewed();
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', markViewed);
    };
  }, [newMessagesDividerId, isChatDrawerOpen, isBannerViewed, activeMessages.length]);

  const anchorIncomingUnread = (messageId) => {
    if (!messageId) return;
    if (!dividerIdRef.current || bannerViewedRef.current) {
      dividerIdRef.current = String(messageId);
      bannerViewedRef.current = false;
      setIsBannerViewed(false);
      setNewMessagesDividerId(String(messageId));
    }
  };
  const messagesEndRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const firstUnreadRef = useRef(null);
  const scrolledForConvIdRef = useRef(null);
  const scrolledToUnreadRef = useRef(false);
  const trackedConvIdRef = useRef(null);
  const [showScrollBottomBtn, setShowScrollBottomBtn] = useState(false);
  const userScrolledRef = useRef(false);
  const stickToBottomRef = useRef(true);
  const scrollSaveTimerRef = useRef(null);
  const prevMsgConvRef = useRef(null);
  const lastSettledMeetupIdRef = useRef(null);
  const fileInputRef = useRef(null);
  const animatedMsgIdsRef = useRef(new Set());
  const prevMsgCountRef = useRef(0);
  const isSwitchingConvRef = useRef(false);

  const formatTimeAmPm = (dateInput) => {
    if (!dateInput || dateInput === 'Just now') {
      return new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    }
    try {
      const str = String(dateInput).trim();
      const match = str.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i);
      if (match) {
        return `${match[1]}:${match[2]} ${match[3].toUpperCase()}`;
      }
      const d = new Date(dateInput);
      if (!isNaN(d.getTime())) {
        return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
      }
      return new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    } catch (e) {
      return new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    }
  };

  const formatInboxTime = (dateInput, fallbackMsgs = []) => {
    return chatService.formatInboxTime(dateInput, fallbackMsgs);
  };

  const formatChatMessageTime = (dateInput) => {
    return chatService.formatChatMessageTime(dateInput);
  };

  // Mobile Viewport and Keyboard Tracking
  const [viewportHeight, setViewportHeight] = useState(() =>
    typeof window !== 'undefined' ? (window.visualViewport?.height || window.innerHeight) : 800
  );
  const [viewportTop, setViewportTop] = useState(() =>
    typeof window !== 'undefined' ? (window.visualViewport?.offsetTop || 0) : 0
  );
  const [keyboardOffset, setKeyboardOffset] = useState(0);
  const isAppView = useIsAppView();
  const [isMobile, setIsMobile] = useState(() =>
    isAppViewDevice() || (typeof window !== 'undefined' ? window.innerWidth < 640 : false)
  );

  // Browser History Management for Mobile Phone Back Button & Gestures
  const chatPushesRef = useRef(0);
  const suppressHistoryCleanupRef = useRef(false);
  const isNavigatingRef = useRef(false);
  const navigatingUntilRef = useRef(0);
  const openedFromInboxRef = useRef(null);

  // In-app reload and pull-to-refresh state
  const [isReloading, setIsReloading] = useState(false);
  const [notifPrefs, setNotifPrefs] = useState(() => getNotificationPrefs());
  const [showNotifSettings, setShowNotifSettings] = useState(false);
  const [chatPushEnabled, setChatPushEnabled] = useState(null);
  const [savingChatPush, setSavingChatPush] = useState(false);
  const savingChatPushRef = useRef(false);
  savingChatPushRef.current = savingChatPush;
  const [chatPushStatus, setChatPushStatus] = useState('');
  const [chatPushPermission, setChatPushPermission] = useState(getPushPermissionState);
  const pendingChatPushUser = useRef(null);
  const chatPushMessage = ['denied', 'unsupported'].includes(chatPushPermission)
    ? getPushSetupMessage(chatPushPermission)
    : chatPushStatus;

  const activePushReqRef = useRef(0);
  const enableChatPush = useCallback(async (userId, permission) => {
    const reqId = ++activePushReqRef.current;
    pendingChatPushUser.current = null;
    setSavingChatPush(true);
    setChatPushStatus(permission === 'default'
      ? 'Choose Allow if asked. If no prompt appears, check your browser settings.'
      : 'Turning on chat notifications…');
    try {
      const result = await subscribeToPushNotifications(userId, { enableChat: true });
      if (reqId !== activePushReqRef.current) return;
      const currentPermission = getPushPermissionState();
      if (result.reason === 'dismissed' || (permission === 'denied' && result.reason === 'denied')) {
        pendingChatPushUser.current = userId;
      }
      setChatPushPermission(currentPermission);
      setChatPushEnabled(result.ok && currentPermission === 'granted');
      setChatPushStatus(result.ok ? '' : getPushSetupMessage(result.reason, result.detail));
    } catch {
      if (reqId !== activePushReqRef.current) return;
      setChatPushStatus('Could not save your chat notification setting. Try again.');
    } finally {
      if (reqId === activePushReqRef.current) {
        setSavingChatPush(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!showNotifSettings || !isChatDrawerOpen || !currentUser?.id) return;
    let active = true;
    let latestCheck = 0;
    let permissionStatus;
    const initialPermission = getPushPermissionState();
    const refresh = async () => {
      if (savingChatPushRef.current) return;
      const check = ++latestCheck;
      const permission = getPushPermissionState();
      setChatPushPermission(permission);
      if (permission !== 'granted') {
        setChatPushEnabled(false);
        return;
      }
      if (pendingChatPushUser.current === currentUser.id) {
        void enableChatPush(currentUser.id, permission);
        return;
      }
      try {
        const enabled = await getDeviceChatPushEnabled(currentUser.id);
        if (!active || check !== latestCheck || savingChatPushRef.current) return;
        const currentPermission = getPushPermissionState();
        setChatPushPermission(currentPermission);
        setChatPushEnabled(currentPermission === 'granted' && enabled);
      } catch {
        if (active && check === latestCheck && !savingChatPushRef.current) {
          setChatPushEnabled(null);
          setChatPushStatus(status => status || 'Couldn’t check chat alerts. Tap the switch to retry.');
        }
      }
    };
    const refreshWhenVisible = () => {
      if (document.hidden || savingChatPushRef.current) return;
      if (!pendingChatPushUser.current) setChatPushStatus('');
      void refresh();
    };
    void refresh();
    window.addEventListener('focus', refreshWhenVisible);
    window.addEventListener('pageshow', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    navigator.permissions?.query?.({ name: 'notifications' }).then(status => {
      if (!active) return;
      permissionStatus = status;
      // Use this only as a signal to re-read the browser's current permission.
      permissionStatus.addEventListener('change', refreshWhenVisible);
      if (getPushPermissionState() !== initialPermission) refreshWhenVisible();
    }).catch(() => {});
    return () => {
      active = false;
      activePushReqRef.current += 1;
      setSavingChatPush(false);
      window.removeEventListener('focus', refreshWhenVisible);
      window.removeEventListener('pageshow', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      permissionStatus?.removeEventListener('change', refreshWhenVisible);
    };
  }, [showNotifSettings, isChatDrawerOpen, currentUser?.id, enableChatPush]);

  const handleChatPushToggle = async () => {
    if (savingChatPush || !currentUser?.id) return;
    const permission = getPushPermissionState();
    setChatPushPermission(permission);
    if (permission === 'granted' && chatPushEnabled === null) {
      const reqId = ++activePushReqRef.current;
      setSavingChatPush(true);
      setChatPushStatus('');
      try {
        const enabled = await getDeviceChatPushEnabled(currentUser.id);
        if (reqId !== activePushReqRef.current) return;
        setChatPushEnabled(getPushPermissionState() === 'granted' && enabled);
      } catch {
        if (reqId !== activePushReqRef.current) return;
        setChatPushEnabled(null);
        setChatPushStatus('Couldn’t check chat alerts. Tap the switch to retry.');
      } finally {
        if (reqId === activePushReqRef.current) setSavingChatPush(false);
      }
      return;
    }
    if (permission !== 'granted' || !chatPushEnabled) {
      await enableChatPush(currentUser.id, permission);
      return;
    }
    const reqId = ++activePushReqRef.current;
    setSavingChatPush(true);
    setChatPushStatus('');
    pendingChatPushUser.current = null;
    try {
      const disabled = await disableDeviceChatPush(currentUser.id);
      if (reqId !== activePushReqRef.current) return;
      if (!disabled) throw new Error('Could not disable chat alerts');
      setChatPushEnabled(false);
    } catch {
      if (reqId !== activePushReqRef.current) return;
      setChatPushStatus('Could not save your chat notification setting. Try again.');
    } finally {
      if (reqId === activePushReqRef.current) setSavingChatPush(false);
    }
  };
  const [confirmSpamConvId, setConfirmSpamConvId] = useState(null);
  const [isMarkingSpam, setIsMarkingSpam] = useState(false);
  const [pullDistance, setPullDistance] = useState(0);
  const touchStartYRef = useRef(0);
  const isPullingRef = useRef(false);

  // Mobile swipe-down-from-tip to dismiss drawer
  const [drawerDragY, setDrawerDragY] = useState(0);
  const drawerDragYRef = useRef(0);
  const drawerDragStartYRef = useRef(0);
  const drawerDragStartXRef = useRef(0);
  const drawerDragStartTimeRef = useRef(0);
  const isDrawerDraggingRef = useRef(false);

  const handleDrawerTipTouchStart = (e) => {
    if (!isMobile || !isChatDrawerOpen || !e.touches?.[0]) return;
    if (e.target && typeof e.target.closest === 'function' && e.target.closest('button, a, [role="button"]')) return;
    drawerDragStartYRef.current = e.touches[0].clientY;
    drawerDragStartXRef.current = e.touches[0].clientX;
    drawerDragStartTimeRef.current = Date.now();
    drawerDragYRef.current = 0;
    isDrawerDraggingRef.current = true;
  };

  const handleDrawerTipTouchMove = (e) => {
    if (!isDrawerDraggingRef.current || !e.touches?.[0]) return;
    const deltaY = e.touches[0].clientY - drawerDragStartYRef.current;
    const deltaX = Math.abs(e.touches[0].clientX - drawerDragStartXRef.current);
    const distance = deltaY > 8 && deltaY > deltaX ? deltaY : 0;
    drawerDragYRef.current = distance;
    setDrawerDragY(distance);
  };

  const resetDrawerDrag = () => {
    isDrawerDraggingRef.current = false;
    drawerDragYRef.current = 0;
    setDrawerDragY(0);
  };

  const handleDrawerTipTouchEnd = (e) => {
    if (!isDrawerDraggingRef.current) return;
    const touch = e.changedTouches?.[0];
    const deltaY = touch ? touch.clientY - drawerDragStartYRef.current : drawerDragYRef.current;
    const deltaX = touch ? Math.abs(touch.clientX - drawerDragStartXRef.current) : 0;
    const elapsed = Math.max(1, Date.now() - drawerDragStartTimeRef.current);
    if (deltaY > deltaX && (deltaY >= 90 || (deltaY >= 40 && deltaY / elapsed > 0.45))) {
      // Release the backdrop before the next touch can hit the bottom nav.
      flushSync(() => {
        resetDrawerDrag();
        handleClose();
      });
    } else {
      resetDrawerDrag();
    }
  };

  const handleReloadChat = async () => {
    if (isReloading) return;
    if (sendQueueRef.current.length || isProcessingQueueRef.current) {
      showToast('Please wait for your pending messages to finish sending.');
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      showToast("You're offline. Connect to Wi-Fi or mobile data to reload chat.");
      return;
    }
    setIsReloading(true);
    try {
      sessionStorage.setItem('srmart_chat_open', 'true');
      if (currentConvId) {
        const el = messagesContainerRef.current;
        if (el && activeMessages.length > 0) {
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          const snapshot = {
            atBottom,
            scrollTop: el.scrollTop,
            distFromBottom: Math.max(0, el.scrollHeight - el.scrollTop),
          };
          sessionStorage.setItem(`srmart_chat_scroll_${currentConvId}`, JSON.stringify(snapshot));
        }
        sessionStorage.setItem('srmart_active_conv_id', String(currentConvId));
        sessionStorage.removeItem(`srmart_conv_messages_${currentConvId}`);
        chatService.invalidateMessagesCache(currentConvId);
      }
      if (currentUser?.id) {
        chatService.invalidateConversationsCache(currentUser.id);
      }
      if (activeChatProduct) {
        sessionStorage.setItem('srmart_active_chat_product', JSON.stringify(activeChatProduct));
      }
    } catch { }
    try {
      if (currentConvId) setMessagesRetryTick(t => t + 1);
      await refreshChatInbox?.();
    } catch (err) {
      showToast('Could not refresh chat. Please try again.');
    } finally {
      setIsReloading(false);
    }
  };

  const handleTouchStart = (e) => {
    const container = e.currentTarget;
    if (container && container.scrollTop <= 2) {
      touchStartYRef.current = e.touches[0].clientY;
      isPullingRef.current = true;
    } else {
      isPullingRef.current = false;
    }
  };

  const handleTouchMove = (e) => {
    isProgrammaticScrollRef.current = false;
    userScrolledRef.current = true;
    if (!isPullingRef.current) return;
    const currentY = e.touches[0].clientY;
    const deltaY = currentY - touchStartYRef.current;
    const container = e.currentTarget;
    if (deltaY > 0 && container && container.scrollTop <= 2) {
      const distance = Math.min(75, deltaY * 0.45);
      setPullDistance(distance);
    } else {
      setPullDistance(0);
      isPullingRef.current = false;
    }
  };

  const handleTouchEnd = () => {
    if (isPullingRef.current && pullDistance >= 50) {
      handleReloadChat();
    }
    setPullDistance(0);
    isPullingRef.current = false;
  };

  // Helper to check if a message was sent by the current user
  const checkIsMe = (m) => {
    if (!m) return false;
    const sId = m.sender_id || m.senderId;
    const uId = currentUser?.id;
    if (sId && uId) {
      return String(sId).trim().toLowerCase() === String(uId).trim().toLowerCase();
    }
    return m.sender === 'me';
  };

  // Helper to check if current user is the seller / lister for this conversation
  const isListerOfConv = (conv) => {
    if (!conv) return false;
    const myId = currentUser?.id ? String(currentUser.id).trim().toLowerCase() : null;
    if (!myId) return conv.role === 'selling';

    const sId = conv.sellerId || conv.seller_id || conv.seller?.id;
    if (sId && String(sId).trim().toLowerCase() === myId) return true;

    const bId = conv.buyerId || conv.buyer_id || conv.buyer?.id;
    if (bId && String(bId).trim().toLowerCase() === myId) return false;

    // Bulletproof check: if the product belongs to current user in products, current user is the seller
    const pId = conv.productId || conv.product_id;
    if (pId && Array.isArray(products)) {
      const prod = products.find((p) => p && (String(p.id).toLowerCase() === String(pId).toLowerCase() || (p.slug && String(p.slug).toLowerCase() === String(pId).toLowerCase())));
      if (prod) {
        const prodSellerId = prod.seller_id || prod.seller?.id;
        if (prodSellerId && String(prodSellerId).trim().toLowerCase() === myId) return true;
        if (prodSellerId && String(prodSellerId).trim().toLowerCase() !== myId) return false;
      }
    }

    if (conv.role === 'selling') return true;
    if (conv.role === 'buying') return false;

    return false;
  };

  // Track read inquiries by seller so "NEW" label only appears on fresh first-time inquiries
  const [sellerReadInquiryIds, setSellerReadInquiryIds] = useState(() => {
    try {
      const raw = localStorage.getItem('srmart_seller_read_inquiries');
      return raw ? new Set(JSON.parse(raw)) : new Set();
    } catch {
      return new Set();
    }
  });

  const markSellerInquiryRead = (convId) => {
    if (!convId) return;
    const strId = String(convId);
    setSellerReadInquiryIds((prev) => {
      if (prev.has(strId)) return prev;
      const next = new Set(prev);
      next.add(strId);
      try {
        localStorage.setItem('srmart_seller_read_inquiries', JSON.stringify([...next]));
      } catch { }
      return next;
    });
  };

  const checkIsFreshInquiry = (conv, msgs = [], isExplicitUnread = null) => {
    if (!conv || !conv.id) return false;
    const myId = currentUser?.id ? String(currentUser.id).trim().toLowerCase() : null;
    const isSelling = isListerOfConv(conv) || (myId && conv.sellerId && String(conv.sellerId).trim().toLowerCase() === myId);
    if (!isSelling) return false;

    const strId = String(conv.id);
    if (sellerReadInquiryIds.has(strId)) return false;

    // Check if seller has ever sent a message in this conversation
    const validMsgs = Array.isArray(msgs) && msgs.length > 0 ? msgs : (Array.isArray(conv.messages) ? conv.messages : []);
    const hasSellerSent = validMsgs.some((m) => checkIsMe(m));
    if (hasSellerSent) return false;

    // If explicitly marked as read in UI state, don't show new
    if (conv.unread === false && (!conv.unreadCount || conv.unreadCount === 0) && isExplicitUnread === false) {
      return false;
    }

    return true;
  };

  const [toastMessage, setToastMessage] = useState(null);
  const toastTimerRef = useRef(null);

  const showToast = (msg) => {
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMessage(null), 4000);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const deletedMsgIdsRef = useRef(chatService.getUnsentMessageIds());
  const lastActiveConvIdRef = useRef(null);
  const isSendingMessageRef = useRef(false);
  const sendQueueRef = useRef([]);
  const seqCounterRef = useRef(1);

  const draftConv = activeChatProduct
    ? {
      id: activeConversationId || `draft-${activeChatProduct.id}`,
      role: 'buying',
      productId: activeChatProduct.id,
      productTitle: activeChatProduct.title,
      productPrice: activeChatProduct.price,
      productImage: getChatItemImageCandidates(activeChatProduct)[0],
      sellerName: activeChatProduct.seller?.full_name || activeChatProduct.seller?.name || activeChatProduct.specifications?.seller_name || 'Seller',
      sellerAvatar: sanitizeAvatar(activeChatProduct.seller?.avatar || activeChatProduct.seller?.avatar_url || null),
      sellerId: activeChatProduct.seller?.id || activeChatProduct.seller_id || null,
      sellerDepartment: (activeChatProduct.seller?.department && activeChatProduct.seller.department !== 'Engineering') ? activeChatProduct.seller.department : '—',
      sellerYear: (activeChatProduct.seller?.year && activeChatProduct.seller.year !== 'Student') ? activeChatProduct.seller.year : '—',
      buyerId: currentUser?.id || null,
      buyerName: currentUser?.name || currentUser?.full_name || 'Buyer',
      buyerAvatar: sanitizeAvatar(currentUser?.avatar || null),
      lastMessage: '',
      lastTime: formatTimeAmPm(Date.now()),
      unread: false,
      messages: activeMessages,
    }
    : null;

  // A lister viewing requests for their OWN item must never get a draft/self chat
  const isOwnActiveProduct = Boolean(
    activeChatProduct &&
    currentUser?.id &&
    String(activeChatProduct.seller?.id || activeChatProduct.seller_id || '').toLowerCase() === String(currentUser.id).toLowerCase()
  );

  const currentConvId = activeConversationId || (activeChatProduct && !isOwnActiveProduct ? `draft-${activeChatProduct.id}` : null);
  const chatMarkedSpam = Boolean(currentConvId && spamConvIds.some(id => String(id).trim().toLowerCase() === String(currentConvId).trim().toLowerCase()));
  const chatManuallyMuted = Boolean(
    currentConvId &&
    mutedConvIds.some((id) => String(id).trim().toLowerCase() === String(currentConvId).trim().toLowerCase())
  );

  useEffect(() => {
    if (!isChatDrawerOpen) return;
    setNotifPrefs(getNotificationPrefs());
  }, [isChatDrawerOpen, activeConversationId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (e) => {
      if (!e.key || e.key === 'srmart_notif_prefs_v1') {
        setNotifPrefs(getNotificationPrefs());
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const chatMutedLabel = chatMarkedSpam ? 'Push notifications muted while in Spam' :
    chatManuallyMuted ? 'Unmute notifications' : 'Mute notifications';
  const currentConvIdRef = useRef(currentConvId);
  currentConvIdRef.current = currentConvId;

  // Read receipts are independent of the visual divider. A new marker or
  // conversation cancels the old timer, and hidden tabs do not consume it.
  useEffect(() => {
    setFadingDividerId(null);
    if (!newMessagesDividerId || !isBannerViewed || !isChatDrawerOpen || !currentConvId) return;
    const dividerId = String(newMessagesDividerId);
    const convId = String(currentConvId);
    const stillCurrent = () => String(dividerIdRef.current) === dividerId &&
      String(currentConvIdRef.current) === convId && bannerViewedRef.current;
    const timer = startUnreadBannerDismissal({
      onFade: () => { if (stillCurrent()) setFadingDividerId(dividerId); },
      onReset: () => setFadingDividerId(null),
      onDismiss: () => {
        if (!stillCurrent()) return;
        const el = messagesContainerRef.current;
        const marker = firstUnreadRef.current;
        const anchor = marker?.nextElementSibling;
        if (el && marker && anchor) {
          dividerRemovalAnchorRef.current = {
            convId, el, anchor,
            top: anchor.getBoundingClientRect().top,
            atBottom: el.scrollHeight - el.scrollTop - el.clientHeight < 40,
            preserve: marker.getBoundingClientRect().top < el.getBoundingClientRect().bottom,
          };
        }
        // Do not reconstruct or re-align a divider that has already been read.
        unreadSessionRef.current = { convId, isUnread: false, unreadCount: 0 };
        scrolledToUnreadRef.current = true;
        reloadScrollTargetRef.current = { convId, state: null };
        dividerIdRef.current = null;
        setNewMessagesDividerId(null);
      },
    });
    const syncVisibility = () => timer.setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', syncVisibility);
    syncVisibility();
    return () => {
      timer.cancel();
      document.removeEventListener('visibilitychange', syncVisibility);
    };
  }, [currentConvId, newMessagesDividerId, isBannerViewed, isChatDrawerOpen]);

  // Remove the divider without moving the reader's message viewport.
  useLayoutEffect(() => {
    const snapshot = dividerRemovalAnchorRef.current;
    if (!snapshot) return;
    dividerRemovalAnchorRef.current = null;
    const { convId, el, anchor, top, atBottom, preserve } = snapshot;
    if (newMessagesDividerId || String(currentConvId) !== convId ||
        el !== messagesContainerRef.current || !anchor.isConnected) return;
    if (atBottom) el.scrollTop = el.scrollHeight;
    else if (preserve) el.scrollTop += anchor.getBoundingClientRect().top - top;
  }, [currentConvId, newMessagesDividerId]);

  const currentConvRef = useRef(null);
  const convProductRef = useRef(null);
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;
  const sellerHasEverSentRef = useRef(false);
  const activeMeetupRef = useRef(activeMeetup);
  activeMeetupRef.current = activeMeetup;
  const messageRealtimeHealthyRef = useRef(false);
  const currentOtherNameRef = useRef('');
  const isSellingCurrentRef = useRef(false);
  const lastKnownConvMapRef = useRef(new Map());

  useEffect(() => {
    const validId = isUUID(String(currentConvId || '')) ? String(currentConvId) : null;
    meetupLoadSeqRef.current += 1;
    setIsMeetupModalOpen(false);
    setShowAttachMenu(false);

    if (!isSupabaseConfigured || !validId || !currentUser?.id || !isChatDrawerOpen) {
      setActiveMeetup(null);
      return undefined;
    }

    let meetupCancelled = false;
    let meetupPollPending = false;
    let lastMeetupPoll = 0;
    let retryMeetup = false;
    setActiveMeetup(null);
    const refreshMeetup = async () => {
      if (meetupCancelled || meetupPollPending || document.hidden || navigator.onLine === false) return;
      meetupPollPending = true;
      lastMeetupPoll = Date.now();
      const revision = meetupLoadSeqRef.current;
      try {
        const row = await featureService.getMeetupForConversation(validId);
        retryMeetup = false;
        if (meetupCancelled || revision !== meetupLoadSeqRef.current) return;
        setActiveMeetup(prev => {
          if (!prev && !row) return prev;
          if (prev && row && prev.updated_at === row.updated_at && prev.status === row.status &&
            prev.accepted_by_buyer === row.accepted_by_buyer && prev.accepted_by_seller === row.accepted_by_seller) {
            return prev;
          }
          return row || null;
        });
      } catch {
        // Preserve the last known invite and retry on the next poll.
        retryMeetup = true;
      } finally {
        meetupPollPending = false;
      }
    };
    refreshMeetup();
    const pollIfDue = () => {
      const interval = messageRealtimeHealthyRef.current && !retryMeetup ? 180000 : 16000;
      if (Date.now() - lastMeetupPoll >= interval) refreshMeetup();
    };
    const meetupPoll = setInterval(pollIfDue, 4000);
    document.addEventListener('visibilitychange', pollIfDue);
    window.addEventListener('online', pollIfDue);

    return () => {
      meetupCancelled = true;
      clearInterval(meetupPoll);
      document.removeEventListener('visibilitychange', pollIfDue);
      window.removeEventListener('online', pollIfDue);
    };
  }, [currentConvId, currentUser?.id, isChatDrawerOpen]);

  const matchedConv =
    (currentConvId ? (conversations || []).find((c) => c && String(c.id) === String(currentConvId)) : null) ||
    (activeChatProduct && (!activeConversationId || String(activeConversationId).startsWith('draft-'))
      ? (conversations || []).find(
        (c) =>
          c &&
          c.productId &&
          (String(c.productId) === String(activeChatProduct.id) ||
            (activeChatProduct.slug && String(c.productId) === String(activeChatProduct.slug))) &&
          (isOwnActiveProduct
            ? (!c.sellerId || !currentUser?.id || String(c.sellerId).toLowerCase() === String(currentUser.id).toLowerCase())
            : (!c.buyerId || !currentUser?.id || String(c.buyerId).toLowerCase() === String(currentUser.id).toLowerCase()))
      )
      : null);

  useEffect(() => {
    if (!matchedConv?.id) return;
    const metaOnly = { ...matchedConv, messages: [] };
    lastKnownConvMapRef.current.set(String(matchedConv.id), metaOnly);
    try {
      sessionStorage.setItem(`srmart_conv_meta_${matchedConv.id}`, JSON.stringify(metaOnly));
    } catch { }
  }, [matchedConv]);

  const cachedKnownConv = matchedConv || (currentConvId
    ? (lastKnownConvMapRef.current.get(String(currentConvId)) || (() => {
      try {
        const raw = sessionStorage.getItem(`srmart_conv_meta_${currentConvId}`);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    })())
    : null);

  const isPersistedUnsent = (() => {
    try {
      if (typeof window === 'undefined' || !currentConvId) return false;
      if (activeMessages.length > 0) return false;
      const raw = sessionStorage.getItem(`srmart_unsent_conv_${currentConvId}`);
      if (raw) return true;
      const list = JSON.parse(sessionStorage.getItem('srmart_unsent_conv_ids') || '[]');
      if (Array.isArray(list) && list.includes(String(currentConvId))) return true;
    } catch { }
    return false;
  })();

  const savedUnsentMeta = (() => {
    try {
      if (typeof window === 'undefined' || !currentConvId) return null;
      const raw = sessionStorage.getItem(`srmart_unsent_conv_${currentConvId}`);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  })();

  const fallbackConv = currentConvId
    ? {
      id: currentConvId,
      role: cachedKnownConv?.role || (isOwnActiveProduct ? 'selling' : 'buying'),
      productId: cachedKnownConv?.productId || activeChatProduct?.id || null,
      productTitle: cachedKnownConv?.productTitle || activeChatProduct?.title || 'Chat',
      productPrice: cachedKnownConv?.productPrice ?? activeChatProduct?.price ?? 0,
      productImage: getChatItemImageCandidates(activeChatProduct, cachedKnownConv)[0],
      sellerName: cachedKnownConv?.sellerName || (isOwnActiveProduct ? (currentUser?.name || 'Seller') : (activeChatProduct?.seller?.name || 'Seller')),
      sellerAvatar: cachedKnownConv?.sellerAvatar || (isOwnActiveProduct ? currentUser?.avatar : (activeChatProduct?.seller?.avatar || null)),
      sellerId: cachedKnownConv?.sellerId || (isOwnActiveProduct ? currentUser?.id : (activeChatProduct?.seller?.id || activeChatProduct?.seller_id || null)),
      buyerId: cachedKnownConv?.buyerId || (!isOwnActiveProduct ? currentUser?.id : null),
      buyerName: cachedKnownConv?.buyerName || (!isOwnActiveProduct ? (currentUser?.name || 'Buyer') : 'Buyer'),
      buyerAvatar: cachedKnownConv?.buyerAvatar || (!isOwnActiveProduct ? currentUser?.avatar : null),
      lastMessage: '',
      lastTime: formatTimeAmPm(Date.now()),
      unread: false,
      messages: activeMessages,
    }
    : null;

  const currentConv = matchedConv || cachedKnownConv || (activeChatProduct ? draftConv : fallbackConv);
  currentConvRef.current = currentConv;

  const isOrphanedOrUnsent = Boolean(
    !matchedConv &&
    !activeChatProduct &&
    currentConvId &&
    !String(currentConvId).startsWith('draft-') &&
    activeMessages.length === 0 &&
    loadedConvId === String(currentConvId)
  );

  const isSellingCurrent = Boolean(
    savedUnsentMeta?.isSelling ?? (
      currentConv?.role === 'selling' ||
      cachedKnownConv?.role === 'selling' ||
      isListerOfConv(currentConv) ||
      isListerOfConv(cachedKnownConv) ||
      (currentConv?.sellerId && currentUser?.id && String(currentConv.sellerId).trim().toLowerCase() === String(currentUser.id).trim().toLowerCase()) ||
      (cachedKnownConv?.sellerId && currentUser?.id && String(cachedKnownConv.sellerId).trim().toLowerCase() === String(currentUser.id).trim().toLowerCase()) ||
      (isOrphanedOrUnsent && (!cachedKnownConv || cachedKnownConv.role !== 'buying'))
    )
  );

  const rawOtherName = savedUnsentMeta?.otherName || (
    isSellingCurrent
      ? (currentConv?.buyerName || currentConv?.buyer?.full_name || cachedKnownConv?.buyerName || cachedKnownConv?.buyer?.full_name)
      : (currentConv?.sellerName || currentConv?.seller?.full_name || cachedKnownConv?.sellerName || cachedKnownConv?.seller?.full_name)
  );
  const currentOtherName = (rawOtherName && rawOtherName !== 'Seller' && rawOtherName !== 'Buyer')
    ? rawOtherName
    : (isSellingCurrent ? (cachedKnownConv?.buyerName || 'The buyer') : (cachedKnownConv?.sellerName || 'Seller'));
  const rawOtherAvatar = isSellingCurrent
    ? (currentConv?.buyerAvatar || currentConv?.buyer?.avatar_url || cachedKnownConv?.buyerAvatar || null)
    : (currentConv?.sellerAvatar || currentConv?.seller?.avatar_url || cachedKnownConv?.sellerAvatar || null);
  const currentOtherAvatar = sanitizeAvatar(rawOtherAvatar);
  const currentOtherId = isSellingCurrent
    ? (currentConv?.buyerId || currentConv?.buyer?.id || cachedKnownConv?.buyerId || null)
    : (currentConv?.sellerId || currentConv?.seller?.id || cachedKnownConv?.sellerId || null);

  const sellerHasEverSent = React.useMemo(() => {
    if (!currentConv) return false;
    const sellerId = currentConv.sellerId || currentConv.seller?.id || (isSellingCurrent ? currentUser?.id : null);

    const msgsToCheck = (Array.isArray(activeMessages) && activeMessages.length > 0)
      ? activeMessages
      : (Array.isArray(currentConv.messages) ? currentConv.messages : []);

    const hasSellerMsg = msgsToCheck.some((m) => {
      if (!m) return false;
      if (m.sender === 'seller') return true;
      if (sellerId && (String(m.sender_id) === String(sellerId) || String(m.senderId) === String(sellerId))) return true;
      if (isSellingCurrent && (m.sender === 'me' || (currentUser?.id && String(m.sender_id) === String(currentUser.id)))) return true;
      if (!isSellingCurrent && m.sender !== 'me' && (!currentUser?.id || String(m.sender_id) !== String(currentUser.id))) return true;
      return false;
    });

    if (hasSellerMsg) return true;
    if (currentConv.sellerReplied || currentConv.hasSellerReplied) return true;
    return false;
  }, [currentConv, isSellingCurrent, currentUser?.id, activeMessages]);

  const [isCurrentConvUnsent, setIsCurrentConvUnsent] = useState(false);

  useEffect(() => {
    if (activeMessages.length > 0 || sellerHasEverSent) {
      setIsCurrentConvUnsent(false);
    } else {
      setIsCurrentConvUnsent(Boolean((isPersistedUnsent || isOrphanedOrUnsent) && !sellerHasEverSent));
    }
  }, [currentConvId, isPersistedUnsent, isOrphanedOrUnsent, activeMessages.length, sellerHasEverSent]);

  const showUnsendPage = Boolean(
    activeMessages.length === 0 &&
    !sellerHasEverSent &&
    currentConvId &&
    (
      isCurrentConvUnsent ||
      isPersistedUnsent ||
      isOrphanedOrUnsent ||
      (isSellingCurrent && currentConv && (!currentConv.lastMessage || currentConv.lastMessage === '[UNSENT]'))
    )
  );

  // Auto-promote draft conversation to database UUID as soon as matched conversation exists
  useEffect(() => {
    if (
      activeConversationId &&
      String(activeConversationId).startsWith('draft-') &&
      matchedConv?.id &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(matchedConv.id))
    ) {
      setActiveConversationId(String(matchedConv.id));
      try {
        sessionStorage.setItem('srmart_active_conv_id', String(matchedConv.id));
      } catch (e) { }
    }
  }, [activeConversationId, matchedConv?.id]);

  const activeDraftConvKeyRef = useRef(currentConvId);

  useEffect(() => {
    if (activeDraftConvKeyRef.current !== currentConvId) {
      activeDraftConvKeyRef.current = currentConvId;
      setShowAttachMenu(false);
      setSelectedFile(null);
      setImagePreviewUrl((prevUrl) => {
        if (prevUrl && !sendQueueRef.current.some((t) => t?.localPreviewUrl === prevUrl)) {
          try { URL.revokeObjectURL(prevUrl); } catch { }
        }
        return null;
      });
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      try {
        if (currentConvId || activeChatProduct?.id) {
          const draft = getStoredChatDraft(currentConvId, activeChatProduct?.id);
          setInputText(draft || '');
        } else {
          setInputText('');
        }
      } catch {
        setInputText('');
      }
    }
  }, [currentConvId, activeChatProduct?.id]);

  const handleInputChange = (e) => {
    const val = e.target.value;
    setInputText(val);
    try {
      const key = getChatDraftKey(currentConvId, activeChatProduct?.id);
      if (val) {
        localStorage.setItem(key, val);
        localStorage.setItem('srmart_chat_draft_last_key', key);
        if (activeChatProduct?.id) {
          localStorage.setItem(`srmart_chat_draft_prod_${activeChatProduct.id}`, val);
        }
      } else {
        localStorage.removeItem(key);
        if (activeChatProduct?.id) {
          localStorage.removeItem(`srmart_chat_draft_prod_${activeChatProduct.id}`);
        }
        if (localStorage.getItem('srmart_chat_draft_last_key') === key) {
          localStorage.removeItem('srmart_chat_draft_last_key');
        }
      }
    } catch (err) {
      console.warn('Error saving chat draft:', err);
    }
  };

  const getOtherUserId = () => {
    if (currentConv?.sellerId && currentConv?.buyerId) {
      return String(currentUser?.id) === String(currentConv.sellerId) ? currentConv.buyerId : currentConv.sellerId;
    }
    const otherMsg = (activeMessages || []).find(
      (m) => m && !checkIsMe(m) && m.sender_id && String(m.sender_id) !== String(currentUser?.id)
    );
    if (otherMsg?.sender_id) return String(otherMsg.sender_id);
    return currentConv?.sellerId || currentConv?.buyerId || null;
  };

  const safeMarkConversationAsRead = (convId = currentConvId, otherUid = null, immediate = true, upToMsgId = null, upToMsgTs = null) => {
    if (!convId || !currentUser?.id || !isChatDrawerOpen) return;
    const strConvId = String(convId);
    if (strConvId.startsWith('draft-') || strConvId.startsWith('local-')) return;

    // Strict Active Route Check: Must currently be viewing THIS specific conversation in the open drawer
    if (String(currentConvId) !== strConvId && String(activeConversationId) !== strConvId) return;

    const executeMark = () => {
      if (!isChatDrawerOpen) return;
      if (String(currentConvId) !== strConvId && String(activeConversationId) !== strConvId) return;

      // Identify the latest incoming message we are marking as read
      const incomingMsgs = (activeMessages || []).filter((m) => !checkIsMe(m));
      const unreadIncoming = incomingMsgs.filter((m) => !m.read);
      if (unreadIncoming.length === 0 && !upToMsgId && !currentConv?.unread && !(Number(currentConv?.unreadCount) > 0)) {
        return; // Nothing unread to mark as read!
      }
      const targetIncoming = unreadIncoming[unreadIncoming.length - 1] || incomingMsgs[incomingMsgs.length - 1];
      const resolvedUpToId = upToMsgId || targetIncoming?.id || null;
      const resolvedUpToTs = upToMsgTs || targetIncoming?.createdAt || targetIncoming?.created_at || new Date().toISOString();

      const resolvedOther = otherUid || getOtherUserId();
      chatService.setLastReadTimestamp(strConvId, new Date(resolvedUpToTs).getTime() || Date.now(), currentUser.id);
      chatService.markMessagesRead(strConvId, currentUser.id, resolvedOther, resolvedUpToId, resolvedUpToTs);
      markConversationNotificationsRead(strConvId);

      setActiveMessages((prev) =>
        prev.map((m) => {
          if (checkIsMe(m)) return m;
          const mTime = new Date(m.createdAt || m.created_at || m.time || 0).getTime();
          const upToTsNum = resolvedUpToTs ? new Date(resolvedUpToTs).getTime() : Infinity;
          const isTargetOrEarlier = (resolvedUpToId && String(m.id) === String(resolvedUpToId)) || (mTime <= upToTsNum);
          return isTargetOrEarlier ? { ...m, read: true } : m;
        })
      );
      setConversations((prev) =>
        prev.map((c) =>
          String(c.id) === strConvId
            ? applyIncomingReadBoundary(c, currentUser.id, resolvedUpToTs, resolvedUpToId)
            : c
        )
      );
    };

    executeMark();
  };

  const getFirstUnreadMessageId = (msgs, expectedUnreadCount = 0) => {
    if (!Array.isArray(msgs) || msgs.length === 0) return null;
    const validMsgs = msgs.filter((m) => m && m.id && m.text !== '[UNSENT]');
    if (validMsgs.length === 0) return null;

    const incoming = validMsgs
      .filter((m) => !checkIsMe(m) && !(typeof m.text === 'string' && m.text.startsWith('📍 Previous meetup proposal:')))
      .sort((a, b) => getMsgTimeMs(a) - getMsgTimeMs(b));
    if (incoming.length === 0) return null;

    return unreadAnchorFromMessages(incoming, expectedUnreadCount, getMsgTimeMs);
  };

  const handleOpenConversation = (conv) => {
    if (!conv) return;
    if (conv.id) {
      const metaOnly = { ...conv, messages: [] };
      lastKnownConvMapRef.current.set(String(conv.id), metaOnly);
      try {
        sessionStorage.setItem(`srmart_conv_meta_${conv.id}`, JSON.stringify(metaOnly));
      } catch { }
    }
    markSellerInquiryRead(conv.id);
    setActiveChatProduct(null);
    setActiveConversationId(conv.id);
    trackedConvIdRef.current = conv.id;

    isSwitchingConvRef.current = true;
    setTimeout(() => {
      isSwitchingConvRef.current = false;
    }, 250);

    let initialMsgs = (conv.messages || [])
      .filter((m) => !isDeletedMsg(m))
      .sort((a, b) => getMsgTimeMs(a) - getMsgTimeMs(b));
    if (initialMsgs.length === 0 && conv.id) {
      try {
        const cached = JSON.parse(sessionStorage.getItem(`srmart_conv_messages_${conv.id}`) || '[]');
        if (Array.isArray(cached) && cached.length > 0) {
          initialMsgs = cached.filter((m) => !isDeletedMsg(m));
        }
      } catch { }
    }
    setActiveMessages(initialMsgs);
    prevMsgCountRef.current = initialMsgs.length;

    const unreadCountNum = Number(conv.unreadCount) || 0;
    const isConvUnread = Boolean(conv.unread || unreadCountNum > 0);
    unreadSessionRef.current = {
      convId: String(conv.id),
      isUnread: isConvUnread,
      unreadCount: isConvUnread ? unreadCountNum : 0,
    };
    scrolledForConvIdRef.current = null;
    scrolledToUnreadRef.current = false;
    userScrolledRef.current = false;
    stickToBottomRef.current = true;
    lastSettledMeetupIdRef.current = null;
    bannerViewedRef.current = false;
    setIsBannerViewed(false);

    if (isConvUnread && Array.isArray(conv.messages) && conv.messages.length > 0) {
      const uId = getFirstUnreadMessageId(conv.messages, unreadCountNum);
      dividerIdRef.current = uId || null;
      setNewMessagesDividerId(uId || null);
    } else {
      setNewMessagesDividerId(null);
    }

    try {
      sessionStorage.removeItem(`srmart_chat_scroll_${conv.id}`);
    } catch { }
    reloadScrollTargetRef.current = { convId: String(conv.id), state: null };
    // Instantly mark conversation read with timestamp so previous messages are never counted
    const knownLastTime = new Date(conv.lastMessageAt || conv.last_message_at || 0).getTime();
    chatService.setLastReadTimestamp(conv.id, knownLastTime > 0 ? knownLastTime : Date.now(), currentUser?.id);

    // Instantly mark conversation read locally so badge disappears with 0ms lag
    setConversations((prev) =>
      (prev || []).map((c) =>
        c && String(c.id) === String(conv.id)
          ? {
            ...c,
            unread: false,
            unreadCount: 0,
            ...(Array.isArray(c.messages)
              ? { messages: c.messages.map((m) => (checkIsMe(m) ? m : { ...m, read: true })) }
              : {}),
          }
          : c
      )
    );

    // Dispatch read receipt to other user ONLY when user explicitly opens an unread chat from inbox
    if (isConvUnread) {
      openedFromInboxRef.current = String(conv.id);
    } else {
      openedFromInboxRef.current = null;
    }
  };

  // Universal message timestamp extractor (supports ISO, created_at, createdAt, epoch, and 12h time)
  const getMsgTimeMs = (m) => {
    if (!m) return 0;
    const iso = m.createdAt || m.created_at;
    if (iso) {
      const t = new Date(iso).getTime();
      if (!isNaN(t) && t > 0) return t;
    }
    if (m.time) {
      const str = String(m.time).trim();
      const t = new Date(str).getTime();
      if (!isNaN(t) && t > 0) return t;
      const match = str.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i);
      if (match) {
        const now = new Date();
        let hours = parseInt(match[1], 10);
        const minutes = parseInt(match[2], 10);
        const isPm = match[3].toUpperCase() === 'PM';
        if (isPm && hours < 12) hours += 12;
        if (!isPm && hours === 12) hours = 0;
        now.setHours(hours, minutes, 0, 0);
        return now.getTime();
      }
    }
    return 0;
  };

  const isSameMsg = (a, b) => {
    if (!a || !b) return false;
    const strAId = a.id ? String(a.id) : null;
    const strBId = b.id ? String(b.id) : null;
    const strAClient = a.clientMsgId ? String(a.clientMsgId) : null;
    const strBClient = b.clientMsgId ? String(b.clientMsgId) : null;

    // 1. Direct ID / Client ID matching
    if (strAId && strBId && strAId === strBId) return true;
    if (strAClient && strBId && strAClient === strBId) return true;
    if (strBClient && strAId && strBClient === strAId) return true;
    if (strAClient && strBClient && strAClient === strBClient) return true;

    // 2. Strict distinction: if both messages have explicit clientMsgIds and they differ,
    // they are definitely distinct messages sent by client. NEVER treat as the same!
    if (strAClient && strBClient && strAClient !== strBClient) return false;

    // 3. Strict distinction: if both messages have explicit database UUIDs and they differ,
    // they are distinct rows in PostgreSQL. NEVER treat as the same!
    const isUuidA = strAId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(strAId);
    const isUuidB = strBId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(strBId);
    if (isUuidA && isUuidB && strAId !== strBId) return false;

    // 4. Strict distinction: if both are distinct local temporary messages
    if (strAId && strBId && strAId !== strBId && (strAId.startsWith('msg-') || strBId.startsWith('msg-'))) {
      return false;
    }

    return false;
  };

  const isDeletedMsg = (m) => {
    if (!m) return true;
    if (m.text === '[UNSENT]' || m.text?.startsWith?.('[UNSENT]')) return true;
    const strId = m.id ? String(m.id) : null;
    const strClient = m.clientMsgId ? String(m.clientMsgId) : null;
    const unsentSet = chatService.getUnsentMessageIds();
    if (strId && (deletedMsgIdsRef.current.has(strId) || unsentSet.has(strId))) return true;
    if (strClient && (deletedMsgIdsRef.current.has(strClient) || unsentSet.has(strClient))) return true;

    return false;
  };

  const isRecentlySentOptimistic = (pm) => {
    if (!pm || !pm.id) return false;
    if (isDeletedMsg(pm)) return false;
    const strId = String(pm.id);
    const strClient = pm.clientMsgId ? String(pm.clientMsgId) : null;
    const isInQueue = sendQueueRef.current && sendQueueRef.current.some((task) =>
      String(task.clientTempId) === strId || (strClient && String(task.clientTempId) === strClient)
    );
    if (isInQueue) return true;
    if (pm.failed || pm.sending) return true;

    // Protect any recently sent message by current user (within last 35 seconds) so background polls never drop it
    if (checkIsMe(pm)) {
      const timeMs = getMsgTimeMs(pm);
      if (timeMs > 0 && Date.now() - timeMs < 35000) {
        return true;
      }
    }
    return false;
  };

  const filterPendingOptimistic = (candidates, confirmedList = []) => {
    return (candidates || []).filter((pm) => {
      if (!isRecentlySentOptimistic(pm)) return false;
      if (confirmedList.some((fm) => isSameMsg(pm, fm))) return false;
      return true;
    });
  };

  // Reset scroll tracking ONLY when conversation ID actually switches
  useEffect(() => {
    scrolledForConvIdRef.current = null;
    scrolledToUnreadRef.current = false;
    userScrolledRef.current = false;
    lastSettledMeetupIdRef.current = null;
    setShowScrollBottomBtn(false);
    setIsCurrentConvUnsent(false);
    if (currentConvId) {
      try {
        sessionStorage.removeItem(`srmart_unsent_conv_${currentConvId}`);
        const unsentList = JSON.parse(sessionStorage.getItem('srmart_unsent_conv_ids') || '[]');
        const nextList = unsentList.filter((id) => String(id) !== String(currentConvId));
        sessionStorage.setItem('srmart_unsent_conv_ids', JSON.stringify(nextList));
      } catch { }
    }
    animatedMsgIdsRef.current = new Set();
    prevMsgCountRef.current = 0;
  }, [currentConvId]);

  // Capture the unread anchor only after the inbox row arrives. Cached and
  // fallback headers can render before the current unread count is known.
  const unreadSessionConversation = matchedConv || (String(currentConvId || '').startsWith('draft-') ? currentConv : null);
  useEffect(() => {
    if (currentConvId && !unreadSessionConversation) return;
    if (trackedConvIdRef.current !== currentConvId || (currentConvId && unreadSessionConversation && !unreadSessionRef.current.convId && (unreadSessionConversation.unread || Number(unreadSessionConversation.unreadCount) > 0))) {
      const wasSwitchingFromAnother = Boolean(trackedConvIdRef.current && currentConvId && trackedConvIdRef.current !== currentConvId);
      trackedConvIdRef.current = currentConvId;
      if (wasSwitchingFromAnother) {
        try { sessionStorage.removeItem(`srmart_chat_scroll_${currentConvId}`); } catch { }
        reloadScrollTargetRef.current = { convId: String(currentConvId), state: null };
      }
      // Preserve active unread session initialized by handleOpenConversation
      if (unreadSessionRef.current.convId === String(currentConvId) && unreadSessionRef.current.isUnread) {
        return;
      }
      // If switching to a new conversation without handleOpenConversation (e.g. direct url or state switch)
      if (unreadSessionConversation) {
        if (unreadSessionConversation.id) markSellerInquiryRead(unreadSessionConversation.id);
        const unreadCountNum = Number(unreadSessionConversation.unreadCount) || 0;
        const isUnread = Boolean(unreadSessionConversation.unread || unreadCountNum > 0);
        unreadSessionRef.current = {
          convId: String(unreadSessionConversation.id || currentConvId),
          isUnread,
          unreadCount: isUnread ? unreadCountNum : 0,
        };
        if (isUnread && Array.isArray(unreadSessionConversation.messages) && unreadSessionConversation.messages.length > 0) {
          const uId = getFirstUnreadMessageId(unreadSessionConversation.messages, unreadCountNum);
          setNewMessagesDividerId(uId || null);
        } else {
          setNewMessagesDividerId(null);
        }
      } else {
        setNewMessagesDividerId(null);
        unreadSessionRef.current = { convId: null, isUnread: false, unreadCount: 0 };
      }
    }
  }, [currentConvId, unreadSessionConversation]);

  // Reliable bottom scroll: directly scrolls container without dual-engine fighting
  const scrollToBottom = (behavior = 'auto') => {
    const el = messagesContainerRef.current;
    isProgrammaticScrollRef.current = true;
    userScrolledRef.current = false;
    stickToBottomRef.current = true;
    clearTimeout(scrollSaveTimerRef.current);
    if (currentConvId) {
      try {
        const snapshot = { atBottom: true, scrollTop: el ? el.scrollHeight : 0, distFromBottom: 0 };
        sessionStorage.setItem(`srmart_chat_scroll_${currentConvId}`, JSON.stringify(snapshot));
      } catch { }
    }
    if (el) {
      if (behavior === 'smooth') {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      } else {
        el.scrollTop = el.scrollHeight;
      }
    }
    setTimeout(() => { isProgrammaticScrollRef.current = false; }, behavior === 'smooth' ? 500 : 150);
  };

  // Scroll strictly within messagesContainerRef so outer drawer/header/page never shift
  const scrollContainerToElement = (targetEl, align = 'center', behavior = 'smooth') => {
    const container = messagesContainerRef.current;
    if (!container || !targetEl) return;
    isProgrammaticScrollRef.current = true;
    const containerRect = container.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    const offsetTop = align === 'end'
      ? container.scrollTop + (targetRect.bottom - containerRect.bottom) + 12
      : container.scrollTop + (targetRect.top - containerRect.top) - Math.max(16, (container.clientHeight - targetRect.height) / 2);
    const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const nextTop = Math.max(0, Math.min(maxTop, offsetTop));
    container.scrollTo({ top: nextTop, behavior });
    setTimeout(() => { isProgrammaticScrollRef.current = false; }, behavior === 'smooth' ? 500 : 150);
  };

  const lastScrolledCountRef = useRef(0);
  const reloadScrollTargetRef = useRef({ convId: null, state: null });

  const getReloadScrollState = (convId) => {
    if (!convId) return null;
    if (reloadScrollTargetRef.current.convId === String(convId)) {
      return reloadScrollTargetRef.current.state;
    }
    let parsed = null;
    try {
      const raw = sessionStorage.getItem(`srmart_chat_scroll_${convId}`);
      if (raw) parsed = JSON.parse(raw);
    } catch { }
    reloadScrollTargetRef.current = { convId: String(convId), state: parsed };
    return parsed;
  };

  const getUnreadBannerScrollTop = (container, target) => {
    if (!container || !target) return 0;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    // Leave 56px above the "New Messages" banner so the pill and context above it are clearly readable
    return Math.max(0, container.scrollTop + (targetRect.top - containerRect.top) - 56);
  };

  const observeContentResize = (el, onShift, onUserStop, durationMs = 2500) => {
    let stopped = false;
    let resizeObs = null;
    let mutObs = null;
    const observeChildren = () => {
      if (!resizeObs || stopped) return;
      resizeObs.disconnect();
      resizeObs.observe(el);
      Array.from(el.children).forEach((child) => resizeObs.observe(child));
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      el.removeEventListener('load', handleShift, true);
      el.removeEventListener('wheel', handleUserStop);
      el.removeEventListener('touchstart', handleUserStop);
      el.removeEventListener('pointerdown', handleUserStop);
      resizeObs?.disconnect();
      mutObs?.disconnect();
    };
    const handleShift = () => {
      if (!stopped) onShift();
    };
    const handleUserStop = () => {
      onUserStop?.();
      stop();
    };
    el.addEventListener('load', handleShift, true);
    el.addEventListener('wheel', handleUserStop, { passive: true, once: true });
    el.addEventListener('touchstart', handleUserStop, { passive: true, once: true });
    el.addEventListener('pointerdown', handleUserStop, { passive: true, once: true });
    if (typeof ResizeObserver !== 'undefined') {
      resizeObs = new ResizeObserver(handleShift);
      observeChildren();
    }
    if (typeof MutationObserver !== 'undefined') {
      mutObs = new MutationObserver(() => {
        observeChildren();
        handleShift();
      });
      mutObs.observe(el, { childList: true });
    }
    const timer = setTimeout(() => {
      stop();
    }, durationMs);
    return () => {
      clearTimeout(timer);
      stop();
    };
  };

  // Synchronous pre-paint scroll positioning: eliminate abrupt visual jumping from top
  useLayoutEffect(() => {
    if (!currentConvId || !isChatDrawerOpen) return;
    if (scrolledForConvIdRef.current !== currentConvId) {
      lastScrolledCountRef.current = 0;
    }
    if (activeMessages.length === 0 && !activeMeetup) return;
    const el = messagesContainerRef.current;
    if (!el) return;

    const hasUnreadDivider = Boolean(newMessagesDividerId);
    const isPendingUnreadResolution =
      !hasUnreadDivider &&
      unreadSessionRef.current.convId === String(currentConvId) &&
      unreadSessionRef.current.isUnread;

    const savedScroll = (hasUnreadDivider || isPendingUnreadResolution) ? null : getReloadScrollState(currentConvId);
    if (savedScroll && typeof savedScroll.atBottom === 'boolean' && !userScrolledRef.current) {
      if (activeMessages.length > lastScrolledCountRef.current || scrolledForConvIdRef.current !== currentConvId) {
        isProgrammaticScrollRef.current = true;
        if (savedScroll.atBottom) {
          el.scrollTop = el.scrollHeight;
          userScrolledRef.current = false;
        } else {
          const targetTop = typeof savedScroll.distFromBottom === 'number'
            ? Math.max(0, el.scrollHeight - savedScroll.distFromBottom)
            : Math.max(0, Number(savedScroll.scrollTop || 0));
          el.scrollTop = targetTop;
          userScrolledRef.current = true;
        }
        scrolledForConvIdRef.current = currentConvId;
        lastScrolledCountRef.current = activeMessages.length;
        setTimeout(() => { isProgrammaticScrollRef.current = false; }, 180);
      }
      return;
    }

    if (userScrolledRef.current) return;

    if (hasUnreadDivider && !scrolledToUnreadRef.current) {
      const target = firstUnreadRef.current || document.getElementById('first-unread-marker') || document.getElementById('first-unread-message');
      if (target) {
        isProgrammaticScrollRef.current = true;
        el.scrollTop = getUnreadBannerScrollTop(el, target);
        setTimeout(() => { isProgrammaticScrollRef.current = false; }, 150);
      }
    } else if (!hasUnreadDivider && !isPendingUnreadResolution && !scrolledToUnreadRef.current) {
      const needsBottom =
        scrolledForConvIdRef.current !== currentConvId ||
        activeMessages.length > lastScrolledCountRef.current ||
        (Boolean(activeMeetup?.id) && lastSettledMeetupIdRef.current !== activeMeetup?.id);
      const isSingleLiveAppend =
        scrolledForConvIdRef.current === currentConvId &&
        lastScrolledCountRef.current > 0 &&
        activeMessages.length === lastScrolledCountRef.current + 1 &&
        !(Boolean(activeMeetup?.id) && lastSettledMeetupIdRef.current !== activeMeetup?.id);
      if (needsBottom && !isSingleLiveAppend) {
        isProgrammaticScrollRef.current = true;
        el.scrollTop = el.scrollHeight;
        setTimeout(() => { isProgrammaticScrollRef.current = false; }, 150);
      }
    }
  }, [currentConvId, isChatDrawerOpen, activeMessages.length, newMessagesDividerId, activeMeetup?.id]);

  // Clean settling effect when conversation or unread state mounts
  useEffect(() => {
    if (!currentConvId || !isChatDrawerOpen || (activeMessages.length === 0 && !activeMeetup)) return;

    const hasUnreadDivider = Boolean(newMessagesDividerId);
    const isPendingUnreadResolution =
      !hasUnreadDivider &&
      unreadSessionRef.current.convId === String(currentConvId) &&
      unreadSessionRef.current.isUnread;

    const savedScroll = (hasUnreadDivider || isPendingUnreadResolution) ? null : getReloadScrollState(currentConvId);
    const el = messagesContainerRef.current;
    if (!el) return;

    if (savedScroll && typeof savedScroll.atBottom === 'boolean' && !userScrolledRef.current) {
      const applySavedScroll = () => {
        const container = messagesContainerRef.current;
        if (!container) return;
        isProgrammaticScrollRef.current = true;
        if (savedScroll.atBottom) {
          container.scrollTop = container.scrollHeight;
          userScrolledRef.current = false;
        } else {
          const targetTop = typeof savedScroll.distFromBottom === 'number'
            ? Math.max(0, container.scrollHeight - savedScroll.distFromBottom)
            : Math.max(0, Number(savedScroll.scrollTop || 0));
          container.scrollTop = targetTop;
          userScrolledRef.current = true;
        }
      };

      if (activeMessages.length > lastScrolledCountRef.current || scrolledForConvIdRef.current !== currentConvId || Boolean(activeMeetup)) {
        let progTimer = null;
        const scheduleClearProg = () => {
          if (progTimer) clearTimeout(progTimer);
          progTimer = setTimeout(() => { isProgrammaticScrollRef.current = false; }, 200);
        };
        applySavedScroll();
        const settleFrame = requestAnimationFrame(applySavedScroll);
        scheduleClearProg();
        scrolledForConvIdRef.current = currentConvId;
        lastScrolledCountRef.current = activeMessages.length;

        const stopLock = () => {
          if (currentConvId) {
            reloadScrollTargetRef.current = { convId: String(currentConvId), state: null };
          }
        };
        const cleanupObs = observeContentResize(el, () => {
          if (userScrolledRef.current) return;
          applySavedScroll();
          scheduleClearProg();
        }, stopLock, 1500);
        return () => {
          cancelAnimationFrame(settleFrame);
          if (progTimer) clearTimeout(progTimer);
          isProgrammaticScrollRef.current = false;
          stopLock();
          cleanupObs();
        };
      }
      return;
    }

    if (userScrolledRef.current) return;

    if (hasUnreadDivider && !scrolledToUnreadRef.current) {
      let progTimer = null;
      const alignUnreadTarget = () => {
        const container = messagesContainerRef.current;
        if (!container || userScrolledRef.current) return false;
        const target = firstUnreadRef.current || document.getElementById('first-unread-marker') || document.getElementById('first-unread-message');
        if (!target) return false;
        isProgrammaticScrollRef.current = true;
        if (progTimer) clearTimeout(progTimer);
        container.scrollTop = getUnreadBannerScrollTop(container, target);
        progTimer = setTimeout(() => { isProgrammaticScrollRef.current = false; }, 220);
        scrolledToUnreadRef.current = true;
        scrolledForConvIdRef.current = currentConvId;
        lastScrolledCountRef.current = activeMessages.length;
        stickToBottomRef.current = container.scrollHeight - container.scrollTop - container.clientHeight < 60;
        return true;
      };
      if (alignUnreadTarget()) {
        const settleFrame = requestAnimationFrame(alignUnreadTarget);
        const cleanupObs = observeContentResize(el, alignUnreadTarget, () => {
          scrolledToUnreadRef.current = true;
        }, 2000);
        return () => {
          cancelAnimationFrame(settleFrame);
          if (progTimer) clearTimeout(progTimer);
          isProgrammaticScrollRef.current = false;
          cleanupObs();
        };
      }
    } else if (!hasUnreadDivider && !isPendingUnreadResolution && !scrolledToUnreadRef.current) {
      const isSingleLiveAppend =
        scrolledForConvIdRef.current === currentConvId &&
        lastScrolledCountRef.current > 0 &&
        activeMessages.length === lastScrolledCountRef.current + 1 &&
        !(Boolean(activeMeetup?.id) && lastSettledMeetupIdRef.current !== activeMeetup?.id);
      if (isSingleLiveAppend) {
        lastScrolledCountRef.current = activeMessages.length;
        return;
      }
      const needsBottom =
        scrolledForConvIdRef.current !== currentConvId ||
        activeMessages.length > lastScrolledCountRef.current ||
        (Boolean(activeMeetup?.id) && lastSettledMeetupIdRef.current !== activeMeetup?.id);
      if (needsBottom) {
        let progTimer = null;
        const pinBottom = () => {
          const container = messagesContainerRef.current;
          if (!container || userScrolledRef.current) return;
          isProgrammaticScrollRef.current = true;
          container.scrollTop = container.scrollHeight;
          if (progTimer) clearTimeout(progTimer);
          progTimer = setTimeout(() => { isProgrammaticScrollRef.current = false; }, 220);
        };
        pinBottom();
        const settleFrame = requestAnimationFrame(pinBottom);
        scrolledForConvIdRef.current = currentConvId;
        lastScrolledCountRef.current = activeMessages.length;
        if (activeMeetup?.id) {
          lastSettledMeetupIdRef.current = activeMeetup.id;
        }
        const cleanupObs = observeContentResize(el, pinBottom, null, 2000);
        return () => {
          cancelAnimationFrame(settleFrame);
          if (progTimer) clearTimeout(progTimer);
          isProgrammaticScrollRef.current = false;
          cleanupObs();
        };
      }
    }
  }, [currentConvId, isChatDrawerOpen, activeMessages.length, newMessagesDividerId, activeMeetup?.id]);

  // Keep a reader at their chosen position, including for a tall image or a
  // burst of incoming messages. Measure bottom intent before the DOM grows.
  useEffect(() => {
    const sameThread = prevMsgConvRef.current === currentConvId;
    const previousCount = prevMsgCountRef.current;
    prevMsgConvRef.current = currentConvId;
    prevMsgCountRef.current = activeMessages.length;
    if (!sameThread || isSwitchingConvRef.current || !isChatDrawerOpen || !previousCount || activeMessages.length <= previousCount) return;
    const lastMsg = activeMessages[activeMessages.length - 1];
    if (shouldFollowChatAppend({ sameThread, previousCount, nextCount: activeMessages.length, isOpen: isChatDrawerOpen, switching: isSwitchingConvRef.current, isMine: checkIsMe(lastMsg), wasAtBottom: stickToBottomRef.current, userScrolled: userScrolledRef.current })) {
      scrollToBottom('auto');
      setShowScrollBottomBtn(false);
      const id = requestAnimationFrame(() => {
        if (String(currentConvIdRef.current || '') === String(currentConvId || '') && stickToBottomRef.current) scrollToBottom('auto');
      });
      return () => cancelAnimationFrame(id);
    }
    setShowScrollBottomBtn(true);
  }, [activeMessages.length, currentConvId, isChatDrawerOpen]);

  const flushReadIfAtBottom = () => {
    if (!currentConvId || !isChatDrawerOpen) return;
    const el = messagesContainerRef.current;
    const isAtBottomNow = el ? (el.scrollHeight - el.scrollTop - el.clientHeight < 140) : !userScrolledRef.current;
    if (!isAtBottomNow) return;
    const hasUnread =
      (activeMessages || []).some((m) => !checkIsMe(m) && !m.read) ||
      Boolean(currentConv?.unread || Number(currentConv?.unreadCount) > 0);
    if (hasUnread) {
      safeMarkConversationAsRead(currentConvId);
    }
  };

  const handleContainerScroll = () => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isNearBottom = distFromBottom < 60;
    if (!isProgrammaticScrollRef.current) {
      stickToBottomRef.current = isNearBottom;
      userScrolledRef.current = !isNearBottom;
      if (currentConvId && activeMessages.length > 0 && scrolledForConvIdRef.current === currentConvId) {
        try {
          const snapshot = {
            atBottom: distFromBottom < 40,
            scrollTop: el.scrollTop,
            distFromBottom: Math.max(0, el.scrollHeight - el.scrollTop),
          };
          const key = `srmart_chat_scroll_${currentConvId}`;
          clearTimeout(scrollSaveTimerRef.current);
          scrollSaveTimerRef.current = setTimeout(() => {
            try { sessionStorage.setItem(key, JSON.stringify(snapshot)); } catch { }
          }, 120);
        } catch { }
      }
    }
    if (!isProgrammaticScrollRef.current || isNearBottom) {
      setShowScrollBottomBtn(!isNearBottom);
    }

    if (newMessagesDividerId && !isBannerViewed && document.visibilityState === 'visible') {
      const target = firstUnreadRef.current || document.getElementById('first-unread-marker');
      if (target) {
        const containerRect = el.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        if (isUnreadMarkerVisible(containerRect, targetRect)) {
          bannerViewedRef.current = true;
          setIsBannerViewed(true);
        }
      }
    }

    if (isNearBottom && isChatDrawerOpen && currentConvId) {
      if (scrolledToUnreadRef.current && isNearBottom) {
        unreadSessionRef.current = { convId: String(currentConvId), isUnread: false, unreadCount: 0 };
      }
      const isTabActive = typeof document === 'undefined' || document.visibilityState === 'visible';
      if (isTabActive) {
        flushReadIfAtBottom();
      }
    }
  };

  const handleJumpToRelevant = () => {
    const el = messagesContainerRef.current;
    const target = firstUnreadRef.current || document.getElementById('first-unread-marker');
    if (target && el && !bannerViewedRef.current) {
      const scrollTarget = getUnreadBannerScrollTop(el, target);
      if (el.scrollTop < scrollTarget - 50 || el.scrollTop > scrollTarget + 50) {
        isProgrammaticScrollRef.current = true;
        el.scrollTo({ top: scrollTarget, behavior: 'smooth' });
        stickToBottomRef.current = false;
        setTimeout(() => { isProgrammaticScrollRef.current = false; }, 500);
        return;
      }
    }
    scrollToBottom('smooth');
    setShowScrollBottomBtn(false);
    if (currentConvId) {
      unreadSessionRef.current = { convId: String(currentConvId), isUnread: false, unreadCount: 0 };
    }
    // The scroll handler marks unread messages read when the viewport actually reaches bottom.
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 60) flushReadIfAtBottom();
  };

  // Real-time helper: update conversation card snippet and unread status directly from last message
  const updateConvFromLastMessage = (convId, remainingMsgs, isUnsend = false) => {
    if (!convId) return;
    setConversations((prevConvs) => {
      let anyChanged = false;
      const nextConvs = prevConvs
        .map((conv) => {
          if (String(conv.id) === String(convId)) {
            const valid = (remainingMsgs || []).filter((m) => !isDeletedMsg(m));
            if (isUnsend && valid.length === 0) {
              anyChanged = true;
              return {
                ...conv,
                lastMessage: '',
                lastTime: 'Recently',
                messages: [],
                unread: false,
                unreadCount: 0,
              };
            }
            if (valid.length === 0) {
              return conv; // Empty history or loading: keep existing card
            }
            const sorted = [...valid].sort(
              (a, b) => getMsgTimeMs(a) - getMsgTimeMs(b)
            );
            const lastMsg = sorted[sorted.length - 1];
            const parsed = lastMsg ? chatService.parseMessageContent(lastMsg.text) : { text: '', imageUrl: null };
            const newSnippet = parsed.imageUrl
              ? (parsed.text ? `📷 Photo: ${parsed.text}` : '📷 Photo')
              : (parsed.text || '');
            const newTime = formatTimeAmPm(lastMsg?.createdAt || lastMsg?.time);
            const isActivelyViewing = isChatDrawerOpen && String(currentConvId) === String(conv.id) && (typeof document === 'undefined' || document.visibilityState === 'visible');
            const isFromMe = lastMsg
              ? (lastMsg.sender === 'me' || String(lastMsg.sender_id) === String(currentUser?.id))
              : false;

            const unreadMsgs = isActivelyViewing || isFromMe
              ? []
              : sorted.filter(
                (m) => !m.read && m.sender !== 'me' && (!currentUser?.id || String(m.sender_id) !== String(currentUser.id))
              );
            const calculatedCount = isActivelyViewing || isFromMe ? 0 : unreadMsgs.length;
            const targetSnippet = newSnippet || conv.lastMessage || '';
            const targetTime = newTime || conv.lastTime || formatTimeAmPm(Date.now());
            const targetUnread = calculatedCount > 0;

            const msgsIdentical =
              Array.isArray(conv.messages) &&
              conv.messages.length === sorted.length &&
              conv.messages.every((m, i) => m.id === sorted[i]?.id && Boolean(m.read) === Boolean(sorted[i]?.read));

            if (
              conv.lastMessage === targetSnippet &&
              conv.lastTime === targetTime &&
              conv.unread === targetUnread &&
              conv.unreadCount === calculatedCount &&
              msgsIdentical
            ) {
              return conv;
            }

            anyChanged = true;
            return {
              ...conv,
              lastMessage: targetSnippet,
              lastTime: targetTime,
              messages: sorted,
              unread: targetUnread,
              unreadCount: calculatedCount,
            };
          }
          return conv;
        })
        .filter(Boolean);

      return anyChanged ? nextConvs : prevConvs;
    });
  };

  // Sync refs for effects that intentionally omit volatile objects from deps
  isSellingCurrentRef.current = isSellingCurrent;
  currentOtherNameRef.current = currentOtherName;
  sellerHasEverSentRef.current = sellerHasEverSent;

  // Fetch messages & subscribe to Supabase Realtime channel for active conversation
  useEffect(() => {
    // A conversation's messages are ONLY marked as seen when user opens that specific chat detail page in an open drawer (just like Instagram)
    if (!currentConvId || !isChatDrawerOpen) return;

    let isEffectCancelled = false;
    const effectConvId = String(currentConvId);
    const isConvSwitch = lastActiveConvIdRef.current !== currentConvId;
    lastActiveConvIdRef.current = currentConvId;

    if (String(currentConvId).startsWith('draft-')) {
      const draftMsgs = (currentConv?.messages || [])
        .filter((m) => !isDeletedMsg(m))
        .sort((a, b) => getMsgTimeMs(a) - getMsgTimeMs(b));
      if (isConvSwitch || draftMsgs.length > 0) {
        setActiveMessages(draftMsgs);
      }
      return;
    }

    // Immediately load existing messages from currentConv or sessionStorage cache so the screen is NEVER blank
    if (isConvSwitch) {
      let initialMsgs = (currentConv?.messages || [])
        .filter((m) => !isDeletedMsg(m))
        .sort((a, b) => getMsgTimeMs(a) - getMsgTimeMs(b));
      if (initialMsgs.length === 0 && currentConvId) {
        try {
          const cached = JSON.parse(sessionStorage.getItem(`srmart_conv_messages_${currentConvId}`) || '[]');
          if (Array.isArray(cached) && cached.length > 0) {
            initialMsgs = cached.filter((m) => !isDeletedMsg(m));
          }
        } catch { }
      }
      setActiveMessages(initialMsgs);
    } else if (currentConv?.messages && currentConv.messages.length > 0) {
      const filtered = currentConv.messages.filter((m) => !isDeletedMsg(m));
      setActiveMessages((prev) => {
        const unconfirmed = filterPendingOptimistic(prev, filtered);
        return [...filtered, ...unconfirmed].sort((a, b) => getMsgTimeMs(a) - getMsgTimeMs(b));
      });
    }

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(currentConvId));

    if (currentUser?.id && currentConvId && !String(currentConvId).startsWith('draft-')) {
      setMessagesLoadError('');
      // 1. Fetch fresh message history (bypass stale sessionStorage cache so browser reloads reflect latest replies/unsends)
      if (isUuid && isSupabaseConfigured) {
        chatService.getMessages(currentConvId, currentUser.id, true).then((fetchedMsgs) => {
          if (isEffectCancelled || String(currentConvIdRef.current || '') !== effectConvId) return;
          setLoadedConvId(String(currentConvId));
          setMessagesLoadError('');
          const freshUnsent = chatService.getUnsentMessageIds();
          freshUnsent.forEach((id) => deletedMsgIdsRef.current.add(id));
          if (fetchedMsgs && Array.isArray(fetchedMsgs)) {
            const freshFiltered = fetchedMsgs.filter((m) => !isDeletedMsg(m));

            // If empty on server (all messages unsent / deleted)
            if (freshFiltered.length === 0) {
              setActiveMessages((prev) => {
                const unconfirmed = filterPendingOptimistic(prev, []);
                updateConvFromLastMessage(currentConvId, unconfirmed, true);
                return unconfirmed;
              });
              return;
            }

            // Capture the first unread message ID ONLY when opening an unread conversation
            const isSessionUnread =
              unreadSessionRef.current.convId === String(currentConvId) &&
              unreadSessionRef.current.isUnread;

            if (isSessionUnread) {
              const unreadId = getFirstUnreadMessageId(freshFiltered, unreadSessionRef.current.unreadCount);
              if (unreadId) {
                if (String(dividerIdRef.current || '') !== String(unreadId) && !userScrolledRef.current) {
                  dividerIdRef.current = String(unreadId);
                  setNewMessagesDividerId(unreadId);
                  scrolledToUnreadRef.current = false;
                  scrolledForConvIdRef.current = null;
                  bannerViewedRef.current = false;
                  setIsBannerViewed(false);
                }
              } else {
                unreadSessionRef.current = { convId: String(currentConvId), isUnread: false, unreadCount: 0 };
              }
            }

            const filtered = freshFiltered;
            setActiveMessages((prev) => {
              const mergedFiltered = filtered.map((fm) => {
                const existing = (prev || []).find((pm) => isSameMsg(pm, fm));
                if (existing) {
                  return {
                    ...fm,
                    clientMsgId: existing.clientMsgId || fm.clientMsgId,
                    read: checkIsMe(fm) ? Boolean(fm.read) : (existing.read || Boolean(fm.read)),
                  };
                }
                return fm;
              });
              const unconfirmed = filterPendingOptimistic(prev, mergedFiltered);
              const combined = [...mergedFiltered, ...unconfirmed].sort((a, b) => getMsgTimeMs(a) - getMsgTimeMs(b));
              updateConvFromLastMessage(currentConvId, combined, false);
              return combined;
            });

            // 2. Mark messages as read when opened from inbox OR actively viewing at bottom
            const isTabVisibleNow = typeof document === 'undefined' || document.visibilityState === 'visible';
            if (openedFromInboxRef.current === String(currentConvId) || (isChatDrawerOpen && isTabVisibleNow && !userScrolledRef.current)) {
              openedFromInboxRef.current = null;
              const incoming = freshFiltered.filter((m) => !checkIsMe(m));
              const unreadIncoming = incoming.filter((m) => !m.read);
              if (unreadIncoming.length > 0) {
                const latestIncoming = unreadIncoming[unreadIncoming.length - 1];
                const upToId = latestIncoming?.id || null;
                const upToTs = latestIncoming?.createdAt || latestIncoming?.created_at || new Date().toISOString();
                const otherUserId = getOtherUserId();
                safeMarkConversationAsRead(currentConvId, otherUserId, true, upToId, upToTs);
              }
            }
          }
        }).catch((err) => {
          if (isEffectCancelled || String(currentConvIdRef.current || '') !== effectConvId) return;
          const norm = normalizeError(err, 'chat');
          setMessagesLoadError(norm.message || "Couldn't load message history. Tap Retry.");
        });
      } else {
        chatService.getMessages(currentConvId, currentUser?.id).then((localMsgs) => {
          if (isEffectCancelled || String(currentConvIdRef.current || '') !== effectConvId) return;
          const sourceMsgs = (localMsgs && localMsgs.length > 0) ? localMsgs : (currentConv?.messages || []);
          const filtered = (sourceMsgs || []).filter((m) => !isDeletedMsg(m));
          const isSessionUnread =
            unreadSessionRef.current.convId === String(currentConvId) &&
            unreadSessionRef.current.isUnread;

          if (isSessionUnread && filtered.length > 0) {
            const unreadId = getFirstUnreadMessageId(filtered, unreadSessionRef.current.unreadCount);
            if (unreadId) {
              if (String(dividerIdRef.current || '') !== String(unreadId) && !userScrolledRef.current) {
                dividerIdRef.current = String(unreadId);
                setNewMessagesDividerId(unreadId);
                scrolledToUnreadRef.current = false;
                scrolledForConvIdRef.current = null;
                bannerViewedRef.current = false;
                setIsBannerViewed(false);
              }
            } else {
              unreadSessionRef.current = { convId: String(currentConvId), isUnread: false, unreadCount: 0 };
            }
          }
          setActiveMessages((prev) => {
            const mergedFiltered = filtered.map((fm) => {
              const existing = (prev || []).find((pm) => isSameMsg(pm, fm));
              if (existing) {
                return {
                  ...fm,
                  clientMsgId: existing.clientMsgId || fm.clientMsgId,
                  read: checkIsMe(fm) ? Boolean(fm.read) : (existing.read || Boolean(fm.read)),
                };
              }
              return fm;
            });
            const unconfirmed = filterPendingOptimistic(prev, mergedFiltered);
            return [...mergedFiltered, ...unconfirmed].sort((a, b) => getMsgTimeMs(a) - getMsgTimeMs(b));
          });

          if (openedFromInboxRef.current === String(currentConvId)) {
            openedFromInboxRef.current = null;
            const incoming = filtered.filter((m) => !checkIsMe(m));
            const unreadIncoming = incoming.filter((m) => !m.read);
            if (unreadIncoming.length > 0) {
              const latestIncoming = unreadIncoming[unreadIncoming.length - 1];
              const upToId = latestIncoming?.id || null;
              const upToTs = latestIncoming?.createdAt || latestIncoming?.created_at || new Date().toISOString();
              const otherUserId = getOtherUserId();
              safeMarkConversationAsRead(currentConvId, otherUserId, true, upToId, upToTs);
            }
          }
        }).catch((err) => {
          if (isEffectCancelled || String(currentConvIdRef.current || '') !== effectConvId) return;
          const norm = normalizeError(err, 'chat');
          setMessagesLoadError(norm.message || "Couldn't load message history. Tap Retry.");
        });
      }

      // 3. Subscribe to Realtime incoming, deleted & updated messages
      let messageRealtimeHealthy = false;
      messageRealtimeHealthyRef.current = false;
      const unsubscribe = chatService.subscribeToMessages(
        currentConvId,
        (newMsgRow) => {
          if (isEffectCancelled || String(currentConvIdRef.current || '') !== effectConvId) return;
          const isMe = newMsgRow.sender_id && currentUser?.id
            ? String(newMsgRow.sender_id).trim().toLowerCase() === String(currentUser.id).trim().toLowerCase()
            : false;

          const parsed = chatService.parseMessageContent(newMsgRow.text);
          const formatted = {
            id: String(newMsgRow.id),
            sender: isMe ? 'me' : 'seller',
            sender_id: newMsgRow.sender_id ? String(newMsgRow.sender_id) : null,
            text: parsed.text,
            imageUrl: parsed.imageUrl,
            read: Boolean(newMsgRow.read),
            createdAt: newMsgRow.created_at || new Date().toISOString(),
            time: formatTimeAmPm(newMsgRow.created_at || Date.now()),
          };

          if (deletedMsgIdsRef.current.has(formatted.id)) return;
          if (formatted.text === '[UNSENT]' || formatted.text?.startsWith?.('[UNSENT]')) return;
          chatService.invalidateMessagesCache(currentConvId);

          if (isMe) {
            // Reconcile sender's optimistic message with confirmed server message row
            setActiveMessages((prev) => {
              if (prev.some((m) => String(m.id) === String(newMsgRow.id))) {
                return prev.map((m) =>
                  String(m.id) === String(newMsgRow.id)
                    ? {
                      ...m,
                      ...formatted,
                      id: String(newMsgRow.id),
                      createdAt: m.createdAt || formatted.createdAt,
                      time: m.time || formatted.time,
                      read: Boolean(newMsgRow.read),
                    }
                    : m
                );
              }
              let replaced = false;
              const next = prev.map((m) => {
                if (!replaced && (
                  (m.clientMsgId && (String(m.clientMsgId) === String(newMsgRow.id) || (newMsgRow.client_msg_id && String(m.clientMsgId) === String(newMsgRow.client_msg_id)))) ||
                  (m.id && String(m.id) === String(newMsgRow.id))
                )) {
                  replaced = true;
                  return {
                    ...m,
                    ...formatted,
                    id: String(newMsgRow.id),
                    clientMsgId: m.clientMsgId || String(newMsgRow.id),
                    createdAt: formatted.createdAt || m.createdAt,
                    time: formatted.time || m.time,
                    _seq: m._seq,
                    read: Boolean(newMsgRow.read),
                  };
                }
                return m;
              });
              return replaced ? next : [...prev, formatted].sort((a, b) => {
                const diff = getMsgTimeMs(a) - getMsgTimeMs(b);
                if (diff !== 0) return diff;
                return (a._seq || 0) - (b._seq || 0);
              });
            });
            return;
          }

          // If user is currently scrolled up reading history, anchor the "New" divider to this incoming message and show arrow button
          const el = messagesContainerRef.current;
          const isScrolledUp = scrolledForConvIdRef.current !== currentConvId || !el || el.scrollHeight - el.scrollTop - el.clientHeight >= 60;
          const isTabActive = typeof document === 'undefined' || document.visibilityState === 'visible';
          const isUserViewingNow = isChatDrawerOpen && isTabActive && !isScrolledUp;

          if (isUserViewingNow) {
            formatted.read = true;
          }

          // Do not show New Messages divider banner during ongoing active chat; it only appears when opening from inbox

          if (isScrolledUp && !formatted.read) {
            scrolledToUnreadRef.current = true;
            stickToBottomRef.current = false;
            anchorIncomingUnread(newMsgRow.id);
            setShowScrollBottomBtn(true);
          }

          setActiveMessages((prev) => {
            if (prev.some((m) => String(m.id) === String(formatted.id))) return prev;
            return [...prev, formatted].sort((a, b) => {
              const diff = getMsgTimeMs(a) - getMsgTimeMs(b);
              if (diff !== 0) return diff;
              return String(a.id || '').localeCompare(String(b.id || ''));
            });
          });

          // If user is present in ongoing chat and has seen new message, dispatch read receipt immediately
          if (isUserViewingNow && !newMsgRow.read) {
            const otherUid = formatted.sender_id || getOtherUserId();
            safeMarkConversationAsRead(currentConvId, otherUid, true, formatted.id, formatted.createdAt);
          }
        },
        (deletedMsgRow) => {
          const targetId = deletedMsgRow?.id || deletedMsgRow?.messageId;
          if (isEffectCancelled || String(currentConvIdRef.current || '') !== effectConvId) return;
          if (targetId) {
            const strId = targetId ? String(targetId) : '';
            if (strId) {
              deletedMsgIdsRef.current.add(strId);
              chatService.rememberUnsentMessageId(strId);
            }
            chatService.invalidateMessagesCache(currentConvId);
            setActiveMessages((prev) => {
              const remaining = prev.filter((m) => {
                if (strId && (String(m.id) === strId || String(m.clientMsgId) === strId)) return false;
                return true;
              });
              updateConvFromLastMessage(currentConvId, remaining, true);
              return remaining;
            });
          }
        },
        (updatedMsgRow) => {
          if (isEffectCancelled || String(currentConvIdRef.current || '') !== effectConvId) return;
          if (updatedMsgRow?.allSent) {
            const readerId = updatedMsgRow?.readerId ? String(updatedMsgRow.readerId) : null;
            const myId = currentUser?.id ? String(currentUser.id) : null;
            // "Seen" must strictly only trigger when the OTHER participant is the confirmed reader
            if (!readerId || (myId && readerId.toLowerCase() === myId.toLowerCase())) {
              return;
            }
            const upToTimestamp = updatedMsgRow.upToTimestamp;
            const upToTsNum = upToTimestamp ? new Date(upToTimestamp).getTime() : Infinity;
            const upToIdStr = updatedMsgRow.upToMessageId ? String(updatedMsgRow.upToMessageId) : null;
            const applyRead = (msgs) => {
              const targetIdx = upToIdStr
                ? msgs.findIndex((m) => String(m.id) === upToIdStr || String(m.clientMsgId) === upToIdStr)
                : -1;
              return msgs.map((m, idx) => {
                if (!checkIsMe(m)) return m;
                const isUpTo = targetIdx !== -1
                  ? idx <= targetIdx
                  : new Date(m.createdAt || m.created_at || m.time || 0).getTime() <= upToTsNum;
                return isUpTo && !m.read ? { ...m, read: true } : m;
              });
            };
            setActiveMessages((prev) => applyRead(prev));
            setConversations((prev) =>
              prev.map((c) =>
                String(c.id) === String(currentConvId)
                  ? { ...c, messages: applyRead(c.messages || []) }
                  : c
              )
            );
            return;
          }
          if (updatedMsgRow?.text === '[UNSENT]' || updatedMsgRow?.text?.startsWith?.('[UNSENT]')) {
            const strId = String(updatedMsgRow.id);
            deletedMsgIdsRef.current.add(strId);
            chatService.rememberUnsentMessageId(strId);
            setActiveMessages((prev) => {
              const remaining = prev.filter((m) => String(m.id) !== strId && String(m.clientMsgId) !== strId);
              updateConvFromLastMessage(currentConvId, remaining, true);
              return remaining;
            });
            return;
          }
          if (updatedMsgRow?.id) {
            const strId = String(updatedMsgRow.id);
            if (deletedMsgIdsRef.current.has(strId)) return;
            const isRead = Boolean(updatedMsgRow.read);
            setActiveMessages((prev) =>
              prev.map((m) => (isSameMsg(m, updatedMsgRow) || String(m.id) === strId || String(m.clientMsgId) === strId ? { ...m, read: isRead } : m))
            );
            setConversations((prev) =>
              prev.map((c) =>
                String(c.id) === String(currentConvId)
                  ? {
                    ...c,
                    messages: (c.messages || []).map((m) =>
                      isSameMsg(m, updatedMsgRow) || String(m.id) === strId || String(m.clientMsgId) === strId ? { ...m, read: isRead } : m
                    ),
                  }
                  : c
              )
            );
          }
        },
        healthy => { messageRealtimeHealthy = healthy; messageRealtimeHealthyRef.current = healthy; },
        meetupRow => {
          if (isEffectCancelled || String(currentConvIdRef.current || '') !== effectConvId) return;
          meetupLoadSeqRef.current += 1;
          setActiveMeetup(featureService.normalizeMeetupRow(meetupRow));
        },
        currentUser.id
      );

      // 4. Fallback polling while viewing this conversation to guarantee live message sync (for DB UUIDs)
      // Pauses completely when tab is hidden/minimized or student is idle (no mouse/key/touch activity)
      let pollInterval = null;
      let lastActivityTime = Date.now();
      let lastReconcile = Date.now();
      const markActive = () => { lastActivityTime = Date.now(); };
      if (typeof window !== 'undefined') {
        window.addEventListener('mousemove', markActive, { passive: true });
        window.addEventListener('keydown', markActive, { passive: true });
        window.addEventListener('touchstart', markActive, { passive: true });
        window.addEventListener('scroll', markActive, { passive: true });
      }

      if (isUuid) {
        let lastPolledListingStatus = convProductRef.current?.status || currentConvRef.current?.status || null;
        pollInterval = setInterval(() => {
          // Immediately skip if user minimized tab, phone is in background, or browser is offline
          if (
            (typeof document !== 'undefined' && document.visibilityState !== 'visible') ||
            (typeof navigator !== 'undefined' && navigator.onLine === false)
          ) {
            return;
          }
          // The service already supplies lightweight delta polling. Reconcile the full
          // newest window occasionally, with a longer interval while realtime is healthy.
          if (Date.now() - lastActivityTime > 120000 || Date.now() - lastReconcile < (messageRealtimeHealthy ? 300000 : 120000)) return;
          lastReconcile = Date.now();
          // Pause background polling while messages are actively sending to prevent race condition wipes
          if (sendQueueRef.current.length > 0 || isProcessingQueueRef.current) {
            return;
          }
          chatService.getMessages(currentConvId, currentUser.id, true).then((freshMsgs) => {
            if (isEffectCancelled || String(currentConvIdRef.current || '') !== effectConvId) return;
            if (freshMsgs && Array.isArray(freshMsgs)) {
              const freshFiltered = freshMsgs.filter((m) => !isDeletedMsg(m));
              setActiveMessages((prev) => {
                if (sendQueueRef.current.length > 0 || isProcessingQueueRef.current) {
                  return prev;
                }
                // Preserve clientMsgId and monotonic createdAt from optimistic state
                const mergedFresh = freshFiltered.map((fm) => {
                  const existing = prev.find((pm) => isSameMsg(pm, fm));
                  if (existing) {
                    return {
                      ...fm,
                      clientMsgId: existing.clientMsgId || fm.clientMsgId,
                      createdAt: existing.createdAt || fm.createdAt,
                      time: existing.time || fm.time,
                      _seq: existing._seq,
                      read: checkIsMe(fm) ? Boolean(fm.read) : (Boolean(fm.read) || Boolean(existing.read)),
                    };
                  }
                  return fm;
                });
                const unconfirmed = filterPendingOptimistic(prev, mergedFresh);
                if (
                  prev.length === mergedFresh.length + unconfirmed.length &&
                  prev.every((m, idx) => {
                    const match = mergedFresh[idx] || unconfirmed[idx - mergedFresh.length];
                    return match && isSameMsg(m, match) && Boolean(m.read) === Boolean(match?.read);
                  })
                ) {
                  return prev;
                }
                const mergedAll = [...mergedFresh, ...unconfirmed].sort((a, b) => {
                  const diff = getMsgTimeMs(a) - getMsgTimeMs(b);
                  if (diff !== 0) return diff;
                  return (a._seq || 0) - (b._seq || 0);
                });
                updateConvFromLastMessage(currentConvId, mergedAll, false);
                return mergedAll;
              });
            }
          }).catch((err) => {
            if (isEffectCancelled || String(currentConvIdRef.current || '') !== effectConvId) return;
            const norm = normalizeError(err, 'chat');
            setMessagesLoadError(norm.message || "Couldn't load message history. Tap Retry.");
          });

          // Live sync listing Sold / Available / Deleted status into open chat
          const prodIdForPoll = convProductRef.current?.id || currentConvRef.current?.productId;
          if (prodIdForPoll && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(prodIdForPoll))) {
            supabase
              .from('listings')
              .select('id, status, sold_at')
              .eq('id', prodIdForPoll)
              .maybeSingle()
              .then(({ data: liveListing }) => {
                if (isEffectCancelled || String(currentConvIdRef.current || '') !== effectConvId) return;
                if (liveListing && liveListing.id) {
                  if (lastPolledListingStatus !== liveListing.status) {
                    lastPolledListingStatus = liveListing.status;
                    window.dispatchEvent(new CustomEvent('srmart_listing_status_sync', {
                      detail: {
                        listingId: String(liveListing.id),
                        status: liveListing.status,
                        sold_at: liveListing.sold_at || null,
                      },
                    }));
                  }
                }
              })
              .catch(() => { });
          }
        }, 15000);
      }

      return () => {
        isEffectCancelled = true;
        messageRealtimeHealthyRef.current = false;
        if (pollInterval) clearInterval(pollInterval);
        if (typeof window !== 'undefined') {
          window.removeEventListener('mousemove', markActive);
          window.removeEventListener('keydown', markActive);
          window.removeEventListener('touchstart', markActive);
          window.removeEventListener('scroll', markActive);
        }
        unsubscribe();
      };
    } else if (currentConv) {
      const filtered = (currentConv.messages || []).filter((m) => !isDeletedMsg(m));
      setActiveMessages((prev) => {
        const mergedFiltered = filtered.map((fm) => {
          const existing = (prev || []).find((pm) => isSameMsg(pm, fm));
          if (existing) {
            return {
              ...fm,
              clientMsgId: existing.clientMsgId || fm.clientMsgId,
              createdAt: existing.createdAt || fm.createdAt,
              time: existing.time || fm.time,
              _seq: existing._seq,
              read: checkIsMe(fm) ? Boolean(fm.read) : (existing.read || Boolean(fm.read)),
            };
          }
          return fm;
        });
        const unconfirmed = filterPendingOptimistic(prev, mergedFiltered);
        return [...mergedFiltered, ...unconfirmed].sort((a, b) => {
          const diff = getMsgTimeMs(a) - getMsgTimeMs(b);
          if (diff !== 0) return diff;
          return (a._seq || 0) - (b._seq || 0);
        });
      });
    }
  }, [currentConvId, isChatDrawerOpen, isSupabaseConfigured, currentUser?.id, messagesRetryTick]);

  // Live synchronization: if matchedConv.messages receives new messages or updated read status from context, sync immediately into activeMessages
  useEffect(() => {
    const targetMessages = matchedConv?.messages || (currentConv?.id === currentConvId ? currentConv?.messages : null);
    if (!targetMessages || targetMessages.length === 0) return;
    setActiveMessages((prev) => {
      const convMsgs = targetMessages.filter((m) => !isDeletedMsg(m));
      let changed = false;
      const merged = prev.filter((m) => !isDeletedMsg(m)).map((m) => {
        const fresh = convMsgs.find((cm) => isSameMsg(m, cm));
        if (fresh) {
          const mergedRead = checkIsMe(m) ? Boolean(fresh.read) : (m.read || Boolean(fresh.read));
          if (mergedRead !== Boolean(m.read) || (fresh.id !== m.id && fresh.clientMsgId === m.id)) {
            changed = true;
            return {
              ...m,
              ...fresh,
              id: fresh.id,
              clientMsgId: m.clientMsgId || fresh.clientMsgId,
              createdAt: m.createdAt || fresh.createdAt,
              time: m.time || fresh.time,
              _seq: m._seq,
              read: mergedRead,
            };
          }
        }
        return m;
      });

      const toAdd = convMsgs.filter((cm) => !prev.some((pm) => isSameMsg(pm, cm)));
      if (toAdd.length > 0) {
        changed = true;
        merged.push(...toAdd);
        const unreadIncoming = toAdd.filter((m) => !checkIsMe(m) && !m.read);
        if (unreadIncoming.length > 0 && scrolledForConvIdRef.current === currentConvId) {
          const el = messagesContainerRef.current;
          const isScrolledUp = el && (el.scrollHeight - el.scrollTop - el.clientHeight >= 60);
          if (isScrolledUp) {
            scrolledToUnreadRef.current = true;
            stickToBottomRef.current = false;
            anchorIncomingUnread(unreadIncoming[0].id);
            setShowScrollBottomBtn(true);
          }
        }
      }

      return changed ? [...merged].sort((a, b) => {
        const diff = getMsgTimeMs(a) - getMsgTimeMs(b);
        if (diff !== 0) return diff;
        return (a._seq || 0) - (b._seq || 0);
      }) : prev;
    });
  }, [matchedConv?.messages, matchedConv?.lastMessageAt, matchedConv?.lastMessage, currentConv?.lastMessageAt]);

  // Real-time sync for open conversation (cross-tab via BroadcastChannel & same-window via CustomEvent)
  useEffect(() => {
    const handleSyncMsg = (data) => {
      if (!data) return;
      if (data.type === 'NEW_CHAT_MESSAGE') {
        const incomingConvId = String(data.conversationId || '');
        const rawMsg = data.message;
        const bcProductId = data.productId ? String(data.productId) : null;

        // Rich matching against open conversation, draft, or product
        const isCurrentMatch =
          (rawMsg && incomingConvId && (String(currentConvId) === incomingConvId || String(activeConversationId) === incomingConvId)) ||
          (rawMsg && bcProductId && (String(currentConvId) === `draft-${bcProductId}` || String(activeConversationId) === `draft-${bcProductId}`)) ||
          (rawMsg && activeChatProduct?.id && bcProductId && (String(activeChatProduct.id) === bcProductId || String(activeChatProduct.slug) === bcProductId)) ||
          (rawMsg && incomingConvId && activeChatProduct?.id && (conversationsRef.current || []).some((c) => c && String(c.id) === incomingConvId && (String(c.productId) === String(activeChatProduct.id) || String(c.productId) === String(activeChatProduct.slug))));

        if (rawMsg && isCurrentMatch) {
          if (incomingConvId && (String(currentConvId).startsWith('draft-') || String(activeConversationId).startsWith('draft-'))) {
            setActiveConversationId(incomingConvId);
            try { sessionStorage.setItem('srmart_active_conv_id', incomingConvId); } catch (e) { }
          }
          const isMe = checkIsMe(rawMsg);
          const parsed = chatService.parseMessageContent(rawMsg.text || '');
          const newMsg = {
            ...rawMsg,
            id: String(rawMsg.id),
            text: parsed.text,
            imageUrl: rawMsg.imageUrl || parsed.imageUrl,
            sender: isMe ? 'me' : 'seller',
            time: formatTimeAmPm(rawMsg.created_at || rawMsg.createdAt || Date.now()),
          };

          if (!isMe && !newMsg.read && !stickToBottomRef.current && isChatDrawerOpen) {
            scrolledToUnreadRef.current = true;
            anchorIncomingUnread(newMsg.id);
            setShowScrollBottomBtn(true);
          }
          setActiveMessages((prev) => {
            if (prev.some((m) => String(m.id) === String(newMsg.id))) return prev;
            // If sender is me, reconcile optimistic message bubble
            if (isMe) {
              let replaced = false;
              const next = prev.map((m) => {
                if (!replaced && (
                  (m.clientMsgId && newMsg.clientMsgId && String(m.clientMsgId) === String(newMsg.clientMsgId)) ||
                  (String(m.id) === String(newMsg.id))
                )) {
                  replaced = true;
                  return {
                    ...m,
                    ...newMsg,
                    id: String(newMsg.id),
                    clientMsgId: m.clientMsgId || newMsg.clientMsgId,
                    createdAt: m.createdAt || newMsg.createdAt,
                    time: m.time || newMsg.time,
                    _seq: m._seq,
                    read: checkIsMe(newMsg) ? Boolean(newMsg.read) : (m.read || Boolean(newMsg.read)),
                  };
                }
                return m;
              });
              if (replaced) return next;
            }
            return [...prev, newMsg].sort((a, b) => {
              const diff = getMsgTimeMs(a) - getMsgTimeMs(b);
              if (diff !== 0) return diff;
              return (a._seq || 0) - (b._seq || 0);
            });
          });
        }
      } else if (data.type === 'MESSAGES_READ') {
        const incomingConvId = String(data.conversationId || '');
        const readerId = data.readerId ? String(data.readerId) : null;
        const myId = currentUser?.id ? String(currentUser.id) : null;
        const isOwnDevice = data.isOwnDevice || Boolean(myId && readerId && readerId.toLowerCase() === myId.toLowerCase());
        const upToTimestamp = data.upToTimestamp;
        const upToTsNum = upToTimestamp ? new Date(upToTimestamp).getTime() : Infinity;
        const upToIdStr = data.upToMessageId ? String(data.upToMessageId) : null;

        if (isOwnDevice) {
          // A read receipt from another signed-in device must not mark my own
          // outgoing bubbles Seen or clear newer incoming rows.
          setConversations(prev => prev.map(c => String(c.id) === incomingConvId ? applyIncomingReadBoundary(c, myId, upToTimestamp, upToIdStr) : c));
          if (String(currentConvId) === incomingConvId || String(activeConversationId) === incomingConvId) {
            setActiveMessages(prev => applyIncomingReadBoundary({ messages: prev }, myId, upToTimestamp, upToIdStr).messages);
          }
          return;
        }

        if (String(currentConvId) === incomingConvId || String(activeConversationId) === incomingConvId) {
          if (!readerId) return;
          const applyRead = (msgs) => {
            const targetIdx = upToIdStr
              ? msgs.findIndex((m) => String(m.id) === upToIdStr || String(m.clientMsgId) === upToIdStr)
              : -1;
            return msgs.map((m, idx) => {
              if (!checkIsMe(m)) return m;
              const isUpTo = targetIdx !== -1
                ? idx <= targetIdx
                : new Date(m.createdAt || m.created_at || m.time || 0).getTime() <= upToTsNum;
              return isUpTo && !m.read ? { ...m, read: true } : m;
            });
          };
          setActiveMessages((prev) => applyRead(prev));
          setConversations((prev) =>
            prev.map((c) =>
              String(c.id) === String(currentConvId) || String(c.id) === String(activeConversationId)
                ? { ...c, messages: applyRead(c.messages || []) }
                : c
            )
          );
        }
      } else if (data.type === 'UNSEND_MESSAGE') {
        const unsendId = String(data.messageId || '');
        const targetConvId = String(data.conversationId || '');
        const hasRemaining = data.hasRemaining ?? false;

        if (unsendId) {
          deletedMsgIdsRef.current.add(unsendId);
          chatService.rememberUnsentMessageId(unsendId);
          chatService.purgeMessageFromAllCaches(unsendId, currentUser?.id);
        }
        if (targetConvId) {
          chatService.invalidateMessagesCache(targetConvId);
        }

        const matchesThisConv = !targetConvId || (currentConvId && String(currentConvId) === targetConvId);

        if (matchesThisConv) {
          const unsentConvId = currentConvId || targetConvId;
          setActiveMessages((prev) => {
            if (targetConvId && String(currentConvIdRef.current || '') !== targetConvId) return prev;
            const remaining = prev.filter((m) => {
              if (String(m.id) === unsendId || (m.clientMsgId && String(m.clientMsgId) === unsendId)) return false;
              return true;
            });
            const hasRemainingMsgs = remaining.length > 0;

            if (!hasRemainingMsgs && !sellerHasEverSentRef.current && !activeMeetupRef.current) {
              if (unsentConvId) {
                try {
                  const unsentMeta = {
                    otherName: currentOtherNameRef.current,
                    isSelling: isSellingCurrentRef.current,
                    productTitle: currentConvRef.current?.productTitle || '',
                    productPrice: currentConvRef.current?.productPrice ?? 0,
                  };
                  sessionStorage.setItem(`srmart_unsent_conv_${unsentConvId}`, JSON.stringify(unsentMeta));
                  const unsentList = JSON.parse(sessionStorage.getItem('srmart_unsent_conv_ids') || '[]');
                  if (!unsentList.includes(String(unsentConvId))) {
                    unsentList.push(String(unsentConvId));
                    sessionStorage.setItem('srmart_unsent_conv_ids', JSON.stringify(unsentList));
                  }
                } catch { }
              }
              setIsCurrentConvUnsent(true);
            } else {
              setIsCurrentConvUnsent(false);
              if (unsentConvId) {
                try {
                  sessionStorage.removeItem(`srmart_unsent_conv_${unsentConvId}`);
                  const unsentList = JSON.parse(sessionStorage.getItem('srmart_unsent_conv_ids') || '[]');
                  const nextList = unsentList.filter((id) => String(id) !== String(unsentConvId));
                  sessionStorage.setItem('srmart_unsent_conv_ids', JSON.stringify(nextList));
                } catch { }
              }
            }

            updateConvFromLastMessage(currentConvId, remaining, true);
            return remaining;
          });
        }
      } else if (data.type === 'MEETUP_UPDATED') {
        const targetConvId = String(data.conversationId || '');
        if (targetConvId && currentConvId && String(currentConvId) === targetConvId) {
          meetupLoadSeqRef.current += 1;
          setActiveMeetup(featureService.normalizeMeetupRow(data.meetup || null));
        }
      }
    };

    let bc = null;
    const handleWindowSync = (evt) => {
      if (evt?.detail) handleSyncMsg(evt.detail);
    };

    try {
      if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
        bc = new BroadcastChannel('srmart_chat_sync_channel');
        bc.onmessage = (event) => handleSyncMsg(event.data);
      }
    } catch { }

    if (typeof window !== 'undefined') {
      window.addEventListener('srmart_chat_sync', handleWindowSync);
    }

    return () => {
      if (bc) bc.close();
      if (typeof window !== 'undefined') {
        window.removeEventListener('srmart_chat_sync', handleWindowSync);
      }
    };
  }, [currentConvId, activeConversationId, activeChatProduct?.id, activeChatProduct?.slug, currentUser?.id, isSupabaseConfigured, isChatDrawerOpen]);

  // When user returns to window/tab while actively viewing ongoing conversation, mark unread messages seen
  useEffect(() => {
    if (!isChatDrawerOpen || !currentConvId) return;

    const handleWindowActive = () => {
      if (document.visibilityState === 'visible') {
        const el = messagesContainerRef.current;
        const isNearBottom = !el || (el.scrollHeight - el.scrollTop - el.clientHeight < 180);
        if (isNearBottom) {
          const hasUnread = (activeMessages || []).some((m) => !checkIsMe(m) && !m.read);
          if (hasUnread) {
            safeMarkConversationAsRead(currentConvId);
          }
        }
      }
    };

    document.addEventListener('visibilitychange', handleWindowActive);
    window.addEventListener('focus', handleWindowActive);
    return () => {
      document.removeEventListener('visibilitychange', handleWindowActive);
      window.removeEventListener('focus', handleWindowActive);
    };
  }, [isChatDrawerOpen, currentConvId, activeMessages]);

  // Close message action menu when clicking outside
  useEffect(() => {
    const handleClickOutside = () => setActiveMenuMsgId(null);
    if (activeMenuMsgId) {
      window.addEventListener('click', handleClickOutside);
    }
    return () => window.removeEventListener('click', handleClickOutside);
  }, [activeMenuMsgId]);

  // Check for mobile screen breakpoint
  useEffect(() => {
    const checkMobile = () => {
      setIsMobile(isAppViewDevice() || window.innerWidth < 640);
    };
    checkMobile();
    window.addEventListener('resize', checkMobile);
    return () => window.removeEventListener('resize', checkMobile);
  }, []);

  // Track visual viewport (virtual keyboard on iOS/Android) to keep input dock visible
  useEffect(() => {
    if (!isChatDrawerOpen) {
      setKeyboardOffset(0);
      return;
    }

    let viewportFrame = null;
    const updateViewport = () => {
      if (window.visualViewport) {
        const vv = window.visualViewport;
        const winHeight = window.innerHeight;
        // The difference between full window height and visual viewport height indicates keyboard
        const kbHeight = Math.max(0, winHeight - (vv.height + vv.offsetTop));
        setKeyboardOffset(kbHeight);
        setViewportHeight(vv.height);
        setViewportTop(vv.offsetTop || 0);
      } else {
        setKeyboardOffset(0);
        setViewportHeight(window.innerHeight);
        setViewportTop(0);
      }
    };

    const handleViewportChange = () => {
      if (viewportFrame !== null) return;
      viewportFrame = requestAnimationFrame(() => { viewportFrame = null; updateViewport(); });
    };
    updateViewport();

    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', handleViewportChange);
      window.visualViewport.addEventListener('scroll', handleViewportChange);
    }
    window.addEventListener('resize', handleViewportChange);

    return () => {
      if (viewportFrame !== null) cancelAnimationFrame(viewportFrame);
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', handleViewportChange);
        window.visualViewport.removeEventListener('scroll', handleViewportChange);
      }
      window.removeEventListener('resize', handleViewportChange);
    };
  }, [isChatDrawerOpen]);

  // Mobile phone back button & gesture navigation trap using URL hash
  // Sync browser history hash with chat drawer open / conversation state
  useEffect(() => {
    if (!isChatDrawerOpen) {
      if (suppressHistoryCleanupRef.current) {
        suppressHistoryCleanupRef.current = false;
        return;
      }
      if (window.location.hash.includes('chat')) {
        const count = chatPushesRef.current;
        chatPushesRef.current = 0;
        if (count > 0) {
          isNavigatingRef.current = true;
          navigatingUntilRef.current = Date.now() + 600;
          rewindChatHistory(count);
        } else if (!isNavigatingRef.current || Date.now() > navigatingUntilRef.current) {
          window.history.replaceState({}, '', window.location.pathname + window.location.search);
        }
      }
      return;
    }

    const isItemFilterActive = Boolean(
      activeRoleFilter === 'selling' && selectedItemFilter && selectedItemFilter !== 'all'
    );

    // Chat IS OPEN:
    const hash = window.location.hash;
    if (!hash.includes('chat')) {
      if (currentConvId) {
        // Direct conversation entry (e.g. "Chat with Seller")
        // Push #chat first, then #chat-conv so user has full normal chat history stack!
        window.history.pushState(
          { srmart_chat: true, level: 1 },
          '',
          window.location.pathname + window.location.search + '#chat'
        );
        if (isItemFilterActive) {
          window.history.pushState(
            { srmart_chat: true, level: 2 },
            '',
            window.location.pathname + window.location.search + '#chat-item'
          );
          window.history.pushState(
            { srmart_chat: true, level: 3 },
            '',
            window.location.pathname + window.location.search + '#chat-conv'
          );
          chatPushesRef.current = 3;
        } else {
          window.history.pushState(
            { srmart_chat: true, level: 2 },
            '',
            window.location.pathname + window.location.search + '#chat-conv'
          );
          chatPushesRef.current = 2;
        }
      } else if (isItemFilterActive) {
        window.history.pushState(
          { srmart_chat: true, level: 1 },
          '',
          window.location.pathname + window.location.search + '#chat'
        );
        window.history.pushState(
          { srmart_chat: true, level: 2 },
          '',
          window.location.pathname + window.location.search + '#chat-item'
        );
        chatPushesRef.current = 2;
      } else {
        window.history.pushState(
          { srmart_chat: true, level: 1 },
          '',
          window.location.pathname + window.location.search + '#chat'
        );
        chatPushesRef.current = 1;
      }
    } else if (hash === '#chat') {
      if (currentConvId) {
        if (isItemFilterActive) {
          window.history.pushState(
            { srmart_chat: true, level: 2 },
            '',
            window.location.pathname + window.location.search + '#chat-item'
          );
          window.history.pushState(
            { srmart_chat: true, level: 3 },
            '',
            window.location.pathname + window.location.search + '#chat-conv'
          );
          chatPushesRef.current = (chatPushesRef.current || 1) + 2;
        } else {
          window.history.pushState(
            { srmart_chat: true, level: 2 },
            '',
            window.location.pathname + window.location.search + '#chat-conv'
          );
          chatPushesRef.current = (chatPushesRef.current || 1) + 1;
        }
      } else if (isItemFilterActive) {
        window.history.pushState(
          { srmart_chat: true, level: 2 },
          '',
          window.location.pathname + window.location.search + '#chat-item'
        );
        chatPushesRef.current = (chatPushesRef.current || 1) + 1;
      }
    } else if (hash === '#chat-item') {
      if (currentConvId) {
        window.history.pushState(
          { srmart_chat: true, level: 3 },
          '',
          window.location.pathname + window.location.search + '#chat-conv'
        );
        chatPushesRef.current = Math.max(2, chatPushesRef.current) + 1;
      } else if (!isItemFilterActive) {
        window.history.replaceState(
          { srmart_chat: true, level: 1 },
          '',
          window.location.pathname + window.location.search + '#chat'
        );
        chatPushesRef.current = 1;
      }
    } else if (hash === '#chat-conv') {
      if (!currentConvId) {
        if (isItemFilterActive) {
          window.history.replaceState(
            { srmart_chat: true, level: 2 },
            '',
            window.location.pathname + window.location.search + '#chat-item'
          );
          chatPushesRef.current = 2;
        } else {
          window.history.replaceState(
            { srmart_chat: true, level: 1 },
            '',
            window.location.pathname + window.location.search + '#chat'
          );
          chatPushesRef.current = 1;
        }
      }
    }
  }, [isChatDrawerOpen, currentConvId, activeRoleFilter, selectedItemFilter]);

  // Ensure chat state & active messages are preserved during browser reload or unload
  useEffect(() => {
    const handleBeforeUnload = () => {
      try {
        if (isChatDrawerOpen) {
          sessionStorage.setItem('srmart_chat_open', 'true');
          if (currentConvId) {
            sessionStorage.setItem('srmart_active_conv_id', String(currentConvId));
          }
          if (activeChatProduct) {
            sessionStorage.setItem('srmart_active_chat_product', JSON.stringify(activeChatProduct));
          }
          if (currentConvId && activeMessages && activeMessages.length > 0) {
            sessionStorage.setItem(`srmart_conv_messages_${currentConvId}`, JSON.stringify(activeMessages.slice(-50)));
          }
        }
      } catch { }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isChatDrawerOpen, currentConvId, activeChatProduct, activeMessages]);

  // Continuously persist active messages snapshot for instant zero-flicker reload
  useEffect(() => {
    if (currentConvId && activeMessages && activeMessages.length > 0) {
      try {
        sessionStorage.setItem(`srmart_conv_messages_${currentConvId}`, JSON.stringify(activeMessages.slice(-50)));
      } catch { }
    }
  }, [currentConvId, activeMessages]);

  const resetConversationViewState = (convIdToClear = null) => {
    const targetConvId = convIdToClear || trackedConvIdRef.current;
    if (targetConvId) {
      try {
        sessionStorage.removeItem(`srmart_chat_scroll_${targetConvId}`);
      } catch { }
    }
    unreadSessionRef.current = { convId: null, isUnread: false, unreadCount: 0 };
    scrolledForConvIdRef.current = null;
    scrolledToUnreadRef.current = false;
    trackedConvIdRef.current = null;
    lastSettledMeetupIdRef.current = null;
    reloadScrollTargetRef.current = { convId: null, state: null };
    clearTimeout(scrollSaveTimerRef.current);
    stickToBottomRef.current = true;
    bannerViewedRef.current = false;
    dividerIdRef.current = null;
    setIsBannerViewed(false);
    setNewMessagesDividerId(null);
  };

  // Handle hardware Back button, browser Back, and phone swipe-back gestures
  useEffect(() => {
    const handlePopState = () => {
      if (Date.now() < navigatingUntilRef.current || isNavigatingRef.current) {
        isNavigatingRef.current = false;
        return;
      }

      const hash = window.location.hash;
      const activeConvToClear = trackedConvIdRef.current || (() => {
        try { return sessionStorage.getItem('srmart_active_conv_id'); } catch { return null; }
      })();

      if (!hash.includes('chat')) {
        // User backed out of chat completely
        try {
          sessionStorage.removeItem('srmart_active_conv_id');
          sessionStorage.removeItem('srmart_active_chat_product');
        } catch { }
        resetConversationViewState(activeConvToClear);
        chatPushesRef.current = 0;
        setIsChatDrawerOpen(false);
        setActiveChatProduct(null);
        setActiveConversationId(null);
        setSelectedItemFilter('all');
        setActiveMessages([]);
      } else if (hash === '#chat-item') {
        // User backed out of conversation into selected item's view
        try {
          sessionStorage.removeItem('srmart_active_conv_id');
          sessionStorage.removeItem('srmart_active_chat_product');
        } catch { }
        chatPushesRef.current = Math.max(2, (chatPushesRef.current || 2) - 1);
        resetConversationViewState(activeConvToClear);
        setActiveConversationId(null);
        setActiveChatProduct(null);
        setActiveMessages([]);
      } else if (hash === '#chat-conv') {
        const returnConvId = window.history.state?.srmart_chat_conv_id || (() => {
          try {
            return sessionStorage.getItem('srmart_return_to_chat_conv') || sessionStorage.getItem('srmart_active_conv_id');
          } catch { return null; }
        })();
        try {
          sessionStorage.removeItem('srmart_return_to_chat_conv');
          sessionStorage.removeItem('srmart_return_to_chat_product_path');
        } catch { }
        if (returnConvId && String(returnConvId) !== String(currentConvIdRef.current || '')) {
          setActiveConversationId(returnConvId);
        }
        setIsChatDrawerOpen(true);
      } else if (hash === '#chat') {
        // User backed out of conversation or out of selected item view into main inbox / items list
        try {
          sessionStorage.removeItem('srmart_active_conv_id');
          sessionStorage.removeItem('srmart_active_chat_product');
        } catch { }
        chatPushesRef.current = 1;
        resetConversationViewState(activeConvToClear);
        setActiveConversationId(null);
        setActiveChatProduct(null);
        setSelectedItemFilter('all');
        setActiveMessages([]);
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [setIsChatDrawerOpen, setActiveChatProduct, setActiveConversationId, setSelectedItemFilter]);

  const handleCloseRef = useRef(null);

  // Lock body scroll, manage focus entry/return, and trap Tab while chat drawer is open
  useEffect(() => {
    let focusTimer = null;
    if (isChatDrawerOpen && !wasDrawerOpenRef.current) {
      if (typeof document !== 'undefined' && document.activeElement && !chatDrawerPanelRef.current?.contains(document.activeElement)) {
        lastDrawerTriggerRef.current = document.activeElement;
      }
      focusTimer = setTimeout(() => {
        if (!chatDrawerPanelRef.current) return;
        const firstFocusable = Array.from(
          chatDrawerPanelRef.current.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
        ).find((el) => el.offsetParent !== null);
        firstFocusable?.focus?.({ preventScroll: true });
        if (chatDrawerPanelRef.current) chatDrawerPanelRef.current.scrollTop = 0;
      }, 30);
    } else if (!isChatDrawerOpen && wasDrawerOpenRef.current) {
      const returnTarget = lastDrawerTriggerRef.current;
      lastDrawerTriggerRef.current = null;
      focusTimer = setTimeout(() => {
        if (returnTarget && returnTarget.isConnected && returnTarget.offsetParent !== null && typeof returnTarget.focus === 'function') {
          returnTarget.focus({ preventScroll: true });
        } else if (openMessagesBtnRef.current && openMessagesBtnRef.current.offsetParent !== null) {
          openMessagesBtnRef.current.focus({ preventScroll: true });
        }
      }, 30);
    }
    wasDrawerOpenRef.current = isChatDrawerOpen;

    const handleKeyDown = (e) => {
      if (!isChatDrawerOpen || lightboxImage) return;
      if (e.key === 'Tab' && chatDrawerPanelRef.current) {
        const focusables = Array.from(
          chatDrawerPanelRef.current.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !chatDrawerPanelRef.current.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !chatDrawerPanelRef.current.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
        return;
      }
      if (e.key === 'Escape') {
        if (activeMenuMsgIdRef.current) {
          setActiveMenuMsgId(null);
          return;
        }
        handleCloseRef.current?.();
      }
    };

    if (isChatDrawerOpen) {
      acquireBodyScrollLock('chat-drawer');
      window.addEventListener('keydown', handleKeyDown);
    } else {
      releaseBodyScrollLock('chat-drawer');
    }

    return () => {
      if (focusTimer) clearTimeout(focusTimer);
      releaseBodyScrollLock('chat-drawer');
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isChatDrawerOpen, lightboxImage]);

  const convProduct = (() => {
    if (!currentConv || !currentConv.productId) return null;
    const deletedIds = getDeletedListingIds();
    const pid = String(currentConv.productId);
    const pidLower = pid.toLowerCase();
    if (deletedIds.has(pidLower)) return null;

    const foundInProducts = (products || []).find((p) => {
      if (!p) return false;
      const idMatch = String(p.id) === pid || (p.slug && String(p.slug) === pid);
      if (!idMatch) return false;
      const isDel =
        p.isDeleted ||
        p.status === 'deleted' ||
        p.status === 'hidden' ||
        deletedIds.has(String(p.id).toLowerCase()) ||
        (p.slug && deletedIds.has(String(p.slug).toLowerCase()));
      return !isDel;
    });

    if (foundInProducts) return foundInProducts;

    if (activeChatProduct) {
      const activeMatch = String(activeChatProduct.id) === pid || (activeChatProduct.slug && String(activeChatProduct.slug) === pid);
      if (activeMatch) {
        const isDel =
          activeChatProduct.isDeleted ||
          activeChatProduct.status === 'deleted' ||
          activeChatProduct.status === 'hidden' ||
          deletedIds.has(String(activeChatProduct.id).toLowerCase()) ||
          (activeChatProduct.slug && deletedIds.has(String(activeChatProduct.slug).toLowerCase()));
        return isDel ? null : activeChatProduct;
      }
    }
    return null;
  })();
  convProductRef.current = convProduct;

  const handleSellerStatusReply = async (statusKey) => {
    if (!convProduct || !currentConvId) return;
    try {
      let replyText = '';
      if (statusKey === 'available') {
        if (convProduct.status === 'sold' || convProduct.status === 'archived') {
          await toggleSoldStatus(convProduct, 'available');
        }
        replyText = 'Yes, this item is still available!';
        showToast('Updated to Available and notified buyer.');
      } else if (statusKey === 'sold') {
        if (convProduct.status !== 'sold') {
          await toggleSoldStatus(convProduct, 'sold');
        }
        replyText = 'Sorry, this item has just been sold!';
        showToast('Marked as Sold and notified buyer.');
      }
      if (replyText) {
        await addMessageToActiveChat(replyText, null, null, currentConvId, convProduct);
      }
    } catch (err) {
      showToast(err?.message || 'Could not update listing status.');
    }
  };

  // Seller's listed products (strictly UUID matched for privacy and security)
  const myProducts = (products || []).filter((p) => {
    if (!p || !currentUser?.id) return false;
    if (p.status === 'deleted' || p.status === 'hidden' || p.isDeleted) return false;
    const myId = String(currentUser.id).toLowerCase();
    return (
      (p.seller?.id && String(p.seller.id).toLowerCase() === myId) ||
      (p.seller_id && String(p.seller_id).toLowerCase() === myId)
    );
  });

  // Valid delivered conversations (excluding explicitly unsent chats)
  const deliveredConversations = React.useMemo(() => {
    return (conversations || []).filter((c) => {
      if (!c || !c.id) return false;
      const cleanLastMsg = (c.lastMessage || c.last_message || '').trim();
      if (cleanLastMsg === '[UNSENT]' || cleanLastMsg.startsWith('[UNSENT]')) {
        return false;
      }
      if (Array.isArray(c.messages) && c.messages.length > 0) {
        const hasValidMsgs = c.messages.some(
          (m) => m && (m.text || m.imageUrl) && m.text !== '[UNSENT]' && !m.text?.startsWith?.('[UNSENT]')
        );
        if (!hasValidMsgs) return false;
      }
      return true;
    });
  }, [conversations]);

  // When an inquiry is completely unsent or deleted (so the user is gone), unmark it from sellerReadInquiryIds
  // so if the user sends a message again later, it is properly counted as NEW!
  useEffect(() => {
    const validConvIdSet = new Set((deliveredConversations || []).map((c) => c && String(c.id)).filter(Boolean));
    setSellerReadInquiryIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of prev) {
        if (!validConvIdSet.has(id)) {
          next.delete(id);
          changed = true;
        }
      }
      if (changed) {
        try {
          localStorage.setItem('srmart_seller_read_inquiries', JSON.stringify([...next]));
        } catch { }
        return next;
      }
      return prev;
    });
  }, [deliveredConversations]);

  // Seller's listed products (strictly based on actual products listed by this user + currently active product if owned + past items with chats)
  const myListedItemsList = React.useMemo(() => {
    const deletedProductIds = new Set(getDeletedListingIds());

    for (const c of conversations) {
      if (!c) continue;
      if (c.isItemDeleted || c.itemDeleted || c.status === 'deleted' || c.status === 'hidden') {
        if (c.productId) deletedProductIds.add(String(c.productId).toLowerCase());
      }
    }

    // If an item is active/available in myProducts, it is NOT deleted!
    myProducts.forEach((p) => {
      if (p && (p.status === 'available' || p.status === 'sold') && !p.isDeleted && p.status !== 'deleted' && p.status !== 'hidden') {
        if (p.id) deletedProductIds.delete(String(p.id).toLowerCase());
        if (p.slug) deletedProductIds.delete(String(p.slug).toLowerCase());
      }
    });

    // Active items only - filter out any that are deleted in DB, state, or in conversations
    const list = myProducts
      .filter((p) => {
        if (!p) return false;
        if (p.status === 'deleted' || p.status === 'hidden' || p.isDeleted) return false;
        if (p.id && deletedProductIds.has(String(p.id).toLowerCase())) return false;
        if (p.slug && deletedProductIds.has(String(p.slug).toLowerCase())) return false;
        return true;
      })
      .map((p) => ({ ...p }));

    if (activeChatProduct && currentUser) {
      const sellerId = activeChatProduct.seller?.id || activeChatProduct.seller_id;
      if (sellerId && String(sellerId).toLowerCase() === String(currentUser.id).toLowerCase()) {
        const isDeleted =
          activeChatProduct.status === 'deleted' ||
          activeChatProduct.status === 'hidden' ||
          activeChatProduct.isDeleted ||
          (activeChatProduct.id && deletedProductIds.has(String(activeChatProduct.id).toLowerCase())) ||
          (activeChatProduct.slug && deletedProductIds.has(String(activeChatProduct.slug).toLowerCase()));

        if (!isDeleted) {
          const alreadyIn = list.some(
            (p) => String(p.id) === String(activeChatProduct.id) || (p.slug && activeChatProduct.slug && String(p.slug) === String(activeChatProduct.slug))
          );
          if (!alreadyIn) {
            list.unshift(activeChatProduct);
          }
        }
      }
    }

    // Also include any deleted items that this seller has conversations for
    if (currentUser?.id) {
      const currentUserId = String(currentUser.id).toLowerCase();
      for (const c of conversations) {
        if (!c) continue;
        const isSeller = c.role === 'selling' || (c.sellerId && String(c.sellerId).toLowerCase() === currentUserId);
        if (!isSeller) continue;
        const isDeleted = c.isItemDeleted || c.itemDeleted || c.status === 'deleted' || c.status === 'hidden' || (c.productId && deletedProductIds.has(String(c.productId).toLowerCase()));
        if (!isDeleted) continue;
        const cId = c.productId ? String(c.productId) : null;
        const cTitle = c.productTitle || 'Campus Listing';
        const alreadyIn = list.some(
          (p) => (cId && (String(p.id).toLowerCase() === String(cId).toLowerCase() || (p.slug && String(p.slug).toLowerCase() === String(cId).toLowerCase()))) ||
            (p.title && p.title.toLowerCase() === cTitle.toLowerCase())
        );
        if (!alreadyIn) {
          list.push({
            id: cId || `deleted-${c.id}`,
            slug: cId || `deleted-${c.id}`,
            title: cTitle,
            status: 'deleted',
            isDeleted: true,
            images: [],
            price: null,
          });
        }
      }
    }
    return list;
  }, [myProducts, activeChatProduct, currentUser, conversations]);

  const hasListedItems = myListedItemsList.length > 0 || conversations.some((c) => c && (c.role === 'selling' || (c.sellerId && currentUser?.id && String(c.sellerId).toLowerCase() === String(currentUser.id).toLowerCase())));

  // Non-spam conversations
  const regularConversations = React.useMemo(() => {
    const spamSet = new Set((spamConvIds || []).map((id) => String(id).trim().toLowerCase()));
    return (deliveredConversations || []).filter((c) => c && !spamSet.has(String(c.id).trim().toLowerCase()));
  }, [deliveredConversations, spamConvIds]);

  // Spam conversations
  const spamConversations = React.useMemo(() => {
    const spamSet = new Set((spamConvIds || []).map((id) => String(id).trim().toLowerCase()));
    return (deliveredConversations || []).filter((c) => c && spamSet.has(String(c.id).trim().toLowerCase()));
  }, [deliveredConversations, spamConvIds]);

  const getConvCountForItem = (item) => {
    if (!item) return 0;
    const targetId = item.id ? String(item.id) : null;
    const targetSlug = item.slug ? String(item.slug) : null;
    const targetTitle = item.title ? String(item.title).trim().toLowerCase() : '';

    return regularConversations.filter((c) => {
      const isSeller = c.role === 'selling' || (c.sellerId && currentUser?.id && String(c.sellerId).toLowerCase() === String(currentUser.id).toLowerCase());
      if (!isSeller) return false;
      const cProdId = c.productId ? String(c.productId) : null;
      const cTitle = (c.productTitle || '').trim().toLowerCase();
      const matchesId = (targetId && cProdId === targetId) || (targetSlug && cProdId === targetSlug);
      const matchesTitle = !cProdId && targetTitle && cTitle && cTitle === targetTitle;
      return matchesId || matchesTitle;
    }).length;
  };

  const getUnreadCountForItem = (item) => {
    if (!item) return 0;
    const targetId = item.id ? String(item.id) : null;
    const targetSlug = item.slug ? String(item.slug) : null;
    const targetTitle = item.title ? String(item.title).trim().toLowerCase() : '';

    return regularConversations.filter((c) => {
      const isSeller = c.role === 'selling' || (c.sellerId && currentUser?.id && String(c.sellerId).toLowerCase() === String(currentUser.id).toLowerCase());
      if (!isSeller) return false;

      const cid = String(c.id);
      const isCurrentlyActive = isChatDrawerOpen && String(currentConvId) === cid;
      if (isCurrentlyActive) return false;

      const isServerUnread = Boolean(c.unread || Number(c.unreadCount || 0) > 0);
      const unreadMsgs = (c.messages || []).filter(
        (m) => !m.read && m.sender !== 'me' && (!currentUser?.id || String(m.sender_id) !== String(currentUser.id))
      );
      const hasLocalUnread = unreadMsgs.length > 0;

      if (!isServerUnread && !hasLocalUnread) return false;

      const cProdId = c.productId ? String(c.productId) : null;
      const cTitle = (c.productTitle || '').trim().toLowerCase();
      const matchesId = (targetId && cProdId === targetId) || (targetSlug && cProdId === targetSlug);
      const matchesTitle = targetTitle && cTitle && (cTitle === targetTitle || cTitle.includes(targetTitle) || targetTitle.includes(cTitle));
      return matchesId || matchesTitle;
    }).length;
  };

  // Filter conversations by role & selected item (supporting SPAM box tab)
  const filteredConversations = React.useMemo(() => {
    if (activeRoleFilter === 'spam') {
      return spamConversations;
    }

    return regularConversations.filter((conv) => {
      const isSellingConv = isListerOfConv(conv);
      if (activeRoleFilter === 'buying' && isSellingConv) return false;
      if (activeRoleFilter === 'selling' && !isSellingConv) return false;

      // Filter by item under selling (MY ITEMS) tab
      if (activeRoleFilter === 'selling' && selectedItemFilter && selectedItemFilter !== 'all' && selectedItemFilter !== 'show_all_selling') {
        const targetProduct = (products || []).find((p) => String(p.id) === String(selectedItemFilter) || (p.slug && String(p.slug) === String(selectedItemFilter))) ||
          (activeChatProduct && (String(activeChatProduct.id) === String(selectedItemFilter) || (activeChatProduct.slug && String(activeChatProduct.slug) === String(selectedItemFilter))) ? activeChatProduct : null);

        const targetId = targetProduct?.id ? String(targetProduct.id) : String(selectedItemFilter);
        const targetSlug = targetProduct?.slug ? String(targetProduct.slug) : String(selectedItemFilter);
        const targetTitle = (targetProduct?.title || activeChatProduct?.title || '').trim().toLowerCase();

        const convProdId = conv.productId ? String(conv.productId) : null;
        const convTitle = (conv.productTitle || '').trim().toLowerCase();

        const matchesId = convProdId && (convProdId === targetId || convProdId === targetSlug);
        const matchesTitle = !convProdId && targetTitle && convTitle && convTitle === targetTitle;

        if (!matchesId && !matchesTitle) {
          return false;
        }
      }

      return true;
    });
  }, [activeRoleFilter, spamConversations, regularConversations, selectedItemFilter, products, activeChatProduct, currentUser]);

  // Sort conversations: Pinned chats first, then order
  const sortedConversations = [...(filteredConversations || [])].sort((a, b) => {
    const aPinned = (pinnedConvIds || []).includes(a?.id);
    const bPinned = (pinnedConvIds || []).includes(b?.id);
    if (aPinned && !bPinned) return -1;
    if (!aPinned && bPinned) return 1;
    return 0;
  });

  const countAll = regularConversations.length;
  const countSelling = hasListedItems ? regularConversations.filter((c) => isListerOfConv(c)).length : 0;
  const countBuying = regularConversations.filter((c) => !isListerOfConv(c)).length;
  const countSpam = spamConversations.length;

  // Auto-switch away from spam tab when spam list becomes empty
  useEffect(() => {
    if (activeRoleFilter === 'spam' && countSpam === 0) {
      setActiveRoleFilter('all');
    }
  }, [activeRoleFilter, countSpam, setActiveRoleFilter]);

  const handleCopyMessage = async (msg) => {
    if (!msg) return;
    const textToCopy = msg.text || msg.imageUrl || '';
    if (!textToCopy) return;
    const copied = await copyTextToClipboard(textToCopy);
    if (copied) {
      setCopiedMsgId(msg.id);
      setTimeout(() => {
        setCopiedMsgId((current) => (current === msg.id ? null : current));
        setActiveMenuMsgId((current) => (current === msg.id ? null : current));
      }, 1000);
    } else {
      showToast('Could not copy message right now.');
    }
  };

  const handleUnsendMessage = async (msgId) => {
    if (!msgId || deletingMsgId) return;
    const strMsgId = String(msgId);
    const targetMsg = activeMessages.find(
      (m) => m && (String(m.id) === strMsgId || (m.clientMsgId && String(m.clientMsgId) === strMsgId))
    );
    if (!targetMsg?.failed && typeof navigator !== 'undefined' && navigator.onLine === false) {
      showToast("You're offline. Connect to Wi-Fi or mobile data to unsend this message.");
      return;
    }

    const activeMsgsSnapshot = activeMessages;
    const unsendConvId = currentConvId;
    setDeletingMsgId(msgId);
    setActiveMenuMsgId(null);

    const idList = [strMsgId];
    if (targetMsg) {
      if (targetMsg.id) idList.push(String(targetMsg.id));
      if (targetMsg.clientMsgId) idList.push(String(targetMsg.clientMsgId));
    }
    const uniqueIds = [...new Set(idList.filter(Boolean))];

    uniqueIds.forEach((id) => {
      deletedMsgIdsRef.current.add(id);
      chatService.rememberUnsentMessageId(id);
      chatService.purgeMessageFromAllCaches(id, currentUser?.id);
    });

    // Calculate remaining active messages
    const remaining = activeMessages.filter(
      (m) =>
        m &&
        !uniqueIds.includes(String(m.id)) &&
        (!m.clientMsgId || !uniqueIds.includes(String(m.clientMsgId)))
    );
    lastScrolledCountRef.current = remaining.length;
    setActiveMessages(remaining);

    // Immediately update the conversation card in the inbox list!
    if (currentConvId) {
      if (remaining.length === 0 && !activeMeetup) {
        if (!sellerHasEverSent) {
          setIsCurrentConvUnsent(true);
          try {
            const unsentMeta = {
              otherName: currentOtherName,
              isSelling: isSellingCurrent,
              productTitle: currentConv?.productTitle || '',
              productPrice: currentConv?.productPrice ?? 0,
            };
            sessionStorage.setItem(`srmart_unsent_conv_${currentConvId}`, JSON.stringify(unsentMeta));
            const unsentList = JSON.parse(sessionStorage.getItem('srmart_unsent_conv_ids') || '[]');
            if (!unsentList.includes(String(currentConvId))) {
              unsentList.push(String(currentConvId));
              sessionStorage.setItem('srmart_unsent_conv_ids', JSON.stringify(unsentList));
            }
          } catch { }
        }
        setConversations((prev) => {
          const next = prev.map((c) =>
            String(c.id) === String(currentConvId)
              ? {
                ...c,
                lastMessage: '',
                messages: [],
                unread: false,
                unreadCount: 0,
              }
              : c
          );
          chatService.setStoredConversations(currentUser?.id, next);
          return next;
        });
      } else {
        setIsCurrentConvUnsent(false);
        try {
          sessionStorage.removeItem(`srmart_unsent_conv_${currentConvId}`);
          const unsentList = JSON.parse(sessionStorage.getItem('srmart_unsent_conv_ids') || '[]');
          const nextList = unsentList.filter((id) => String(id) !== String(currentConvId));
          sessionStorage.setItem('srmart_unsent_conv_ids', JSON.stringify(nextList));
        } catch { }
        const lastMsg = remaining[remaining.length - 1];
        const parsed = lastMsg ? chatService.parseMessageContent(lastMsg.text) : { text: '', imageUrl: null };
        const newSnippet = lastMsg
          ? (parsed.imageUrl
            ? (parsed.text ? `📷 Photo: ${parsed.text}` : '📷 Photo')
            : (parsed.text || ''))
          : '📍 Meetup proposed';
        const newTime = lastMsg
          ? formatTimeAmPm(lastMsg?.createdAt || lastMsg?.time)
          : formatTimeAmPm(activeMeetup?.updated_at);

        const unreadMsgs = remaining.filter(
          (m) => (m.sender !== 'me' && (!currentUser?.id || String(m.sender_id) !== String(currentUser?.id))) && !m.read
        );

        setConversations((prev) => {
          const next = prev.map((c) =>
            String(c.id) === String(currentConvId)
              ? {
                ...c,
                lastMessage: newSnippet,
                lastTime: newTime,
                lastMessageAt: lastMsg ? (lastMsg.createdAt || c.lastMessageAt) : (activeMeetup?.updated_at || null),
                messages: remaining,
                unread: unreadMsgs.length > 0,
                unreadCount: unreadMsgs.length,
              }
              : c
          );
          chatService.setStoredConversations(currentUser?.id, next);
          return next;
        });
      }
    }

    try {
      await unsendMessage(msgId, currentConvId, uniqueIds, targetMsg);
      showToast('Message unsent');
    } catch (err) {
      console.warn('Failed to unsend message on backend:', err);
      uniqueIds.forEach((id) => deletedMsgIdsRef.current.delete(id));
      chatService.forgetUnsentMessageIds?.(uniqueIds);
      if (unsendConvId) {
        try {
          sessionStorage.removeItem(`srmart_unsent_conv_${unsendConvId}`);
          const unsentList = JSON.parse(sessionStorage.getItem('srmart_unsent_conv_ids') || '[]');
          const nextList = Array.isArray(unsentList)
            ? unsentList.filter((id) => String(id) !== String(unsendConvId))
            : [];
          sessionStorage.setItem('srmart_unsent_conv_ids', JSON.stringify(nextList));
        } catch { }
      }
      if (String(currentConvIdRef.current || '') === String(unsendConvId || '')) {
        lastScrolledCountRef.current = activeMsgsSnapshot.length;
        if (targetMsg) {
          setActiveMessages((prev) => {
            const alreadyPresent = prev.some((m) => isSameMsg(m, targetMsg));
            if (alreadyPresent) return prev;
            return [...prev, targetMsg].sort((a, b) => {
              const diff = getMsgTimeMs(a) - getMsgTimeMs(b);
              if (diff !== 0) return diff;
              return (a._seq || 0) - (b._seq || 0);
            });
          });
        } else {
          setActiveMessages(activeMsgsSnapshot);
        }
      }
      const norm = normalizeError(err, 'chat');
      showToast(norm.message || "Couldn't unsend message right now. Please try again.");
    } finally {
      setDeletingMsgId(null);
    }
  };

  const handleFileSelect = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const allowedMimeTypes = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
    const mimeLower = String(file.type || '').toLowerCase();
    const fileNameLower = String(file.name || '').toLowerCase();
    if (!allowedMimeTypes.has(mimeLower) || fileNameLower.endsWith('.svg')) {
      showToast('Please select a valid image (JPEG, PNG, or WebP). SVG and other files are not supported.');
      try { e.target.value = ''; } catch { }
      return;
    }

    if (file.size === 0) {
      showToast('Selected image file is empty (0 bytes). Please choose a valid photo.');
      try { e.target.value = ''; } catch { }
      return;
    }

    const MAX_FILE_SIZE = 15 * 1024 * 1024;
    if (file.size > MAX_FILE_SIZE) {
      showToast('Image size exceeds the 15 MB limit. Please select a smaller photo.');
      try { e.target.value = ''; } catch { }
      return;
    }

    if (imagePreviewUrl) {
      URL.revokeObjectURL(imagePreviewUrl);
    }

    setSelectedFile(file);
    setImagePreviewUrl(URL.createObjectURL(file));
    try { e.target.value = ''; } catch { }
  };

  const handleRemoveImagePreview = () => {
    if (imagePreviewUrl) {
      URL.revokeObjectURL(imagePreviewUrl);
    }
    setSelectedFile(null);
    setImagePreviewUrl(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const isProcessingQueueRef = useRef(false);

  const processSendQueue = async () => {
    if (isProcessingQueueRef.current) return;
    isProcessingQueueRef.current = true;
    setIsSending(true);

    try {
      while (sendQueueRef.current.length > 0) {
        const task = sendQueueRef.current[0];
        if (!task) {
          sendQueueRef.current.shift();
          continue;
        }

        let uploadedUrl = task.uploadedRetryUrl || null;
        try {
          if (!uploadedUrl && task.fileToSend) {
            setUploadingImage(true);
            try {
              uploadedUrl = await chatService.uploadChatImage(currentUser?.id, task.fileToSend);
              if (!uploadedUrl) {
                showToast("Couldn't upload photo. Please check your connection and try again.");
              }
            } catch (uploadErr) {
              console.error('Error uploading chat image:', uploadErr);
              showToast("Couldn't upload photo. Please check your connection and try again.");
            } finally {
              setUploadingImage(false);
            }
            if (!uploadedUrl) {
              if (task.fileToSend) {
                pendingFilesMapRef.current.set(task.clientTempId, task.fileToSend);
              }
              if (!task.targetConvId || currentConvIdRef.current === task.targetConvId) {
                setActiveMessages((prev) =>
                  prev.map((m) =>
                    (m.id === task.clientTempId || (m.clientMsgId && m.clientMsgId === task.clientTempId))
                      ? { ...m, failed: true, _hasPendingFile: Boolean(task.fileToSend) }
                      : m
                  )
                );
              } else if (task.targetConvId) {
                setConversations((prev) =>
                  prev.map((c) =>
                    String(c.id) === String(task.targetConvId)
                      ? {
                        ...c,
                        messages: (c.messages || []).map((m) =>
                          (m.id === task.clientTempId || (m.clientMsgId && m.clientMsgId === task.clientTempId))
                            ? { ...m, failed: true, _hasPendingFile: Boolean(task.fileToSend) }
                            : m
                        ),
                      }
                      : c
                  )
                );
              }
              continue;
            }
          }

          let sentMsg = null;
          let lastSendErr = null;
          try {
            sentMsg = await addMessageToActiveChat(task.textToSend, uploadedUrl, task.clientTempId, task.targetConvId);
          } catch (firstErr) {
            lastSendErr = firstErr;
            // Automatic retry before declaring failure to prevent false red warnings
            await new Promise((r) => setTimeout(r, 600));
            try {
              sentMsg = await addMessageToActiveChat(task.textToSend, uploadedUrl, task.clientTempId, task.targetConvId);
              lastSendErr = null;
            } catch (retryErr) {
              lastSendErr = retryErr;
              console.warn('Message send attempt notice:', retryErr);
            }
          }

          const isStillSameConv =
            !task.targetConvId ||
            currentConvIdRef.current === task.targetConvId ||
            (String(task.targetConvId).startsWith('draft-') && (!sentMsg?.conversationId || String(currentConvIdRef.current || '') === String(sentMsg.conversationId)));
          if (sentMsg) {
            pendingFilesMapRef.current.delete(task.clientTempId);
            if (task.localPreviewUrl) {
              setTimeout(() => {
                try {
                  URL.revokeObjectURL(task.localPreviewUrl);
                } catch (e) { }
              }, 3500);
            }
            if (isStillSameConv) {
              setActiveMessages((prev) =>
                prev.map((m) => {
                  const isMatch = m.id === task.clientTempId ||
                    (m.clientMsgId && m.clientMsgId === task.clientTempId) ||
                    String(m.id) === String(sentMsg.id);
                  if (isMatch) {
                    return {
                      ...m,
                      ...sentMsg,
                      id: String(sentMsg.id),
                      clientMsgId: task.clientTempId,
                      createdAt: m.createdAt || sentMsg.createdAt,
                      time: m.time || sentMsg.time,
                      _seq: m._seq,
                      read: Boolean(sentMsg.read),
                      failed: false,
                      _hasPendingFile: false,
                    };
                  }
                  return m;
                })
              );
            }
          } else {
            if (task.fileToSend) {
              pendingFilesMapRef.current.set(task.clientTempId, task.fileToSend);
            }
            if (isStillSameConv) {
              setActiveMessages((prev) =>
                prev.map((m) =>
                  (m.id === task.clientTempId || (m.clientMsgId && m.clientMsgId === task.clientTempId))
                    ? { ...m, failed: true, ...(uploadedUrl ? { uploadedRetryUrl: uploadedUrl } : {}), _hasPendingFile: Boolean(task.fileToSend || m._hasPendingFile) }
                    : m
                )
              );
            } else if (task.targetConvId) {
              setConversations((prev) =>
                prev.map((c) =>
                  String(c.id) === String(task.targetConvId)
                    ? {
                      ...c,
                      messages: (c.messages || []).map((m) =>
                        (m.id === task.clientTempId || (m.clientMsgId && m.clientMsgId === task.clientTempId))
                          ? { ...m, failed: true, ...(uploadedUrl ? { uploadedRetryUrl: uploadedUrl } : {}), _hasPendingFile: Boolean(task.fileToSend || m._hasPendingFile) }
                          : m
                      ),
                    }
                    : c
                )
              );
            }
            if (lastSendErr) {
              showToast(normalizeError(lastSendErr, 'chat').message || "Couldn't send message. Tap Retry.");
            }
          }
        } finally {
          sendQueueRef.current.shift();
        }
      }
    } finally {
      isProcessingQueueRef.current = false;
      setIsSending(false);
      if (sendQueueRef.current.length > 0) {
        processSendQueue();
      }
    }
  };

  const handleRetryMessage = (msg) => {
    if (!msg) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      showToast("You're offline. Connect to Wi-Fi or mobile data and tap Retry.");
      return;
    }
    const retryKey = msg.clientMsgId || msg.id;
    const storedPendingFile = pendingFilesMapRef.current.get(retryKey) || null;
    const validFile = storedPendingFile instanceof Blob ? storedPendingFile : null;
    const retryImgUrl =
      typeof msg.uploadedRetryUrl === 'string' && msg.uploadedRetryUrl.length > 0 && !msg.uploadedRetryUrl.startsWith('blob:')
        ? msg.uploadedRetryUrl
        : (typeof msg.imageUrl === 'string' && !msg.imageUrl.startsWith('blob:') && msg.imageUrl.length > 0 ? msg.imageUrl : null);
    const hasUploadedImg = Boolean(retryImgUrl);
    const isLostBlobPhoto = !hasUploadedImg && !validFile && typeof msg.imageUrl === 'string' && msg.imageUrl.startsWith('blob:');
    if (isLostBlobPhoto && !msg.text) {
      showToast('Please re-attach the photo to resend.');
      return;
    }
    setActiveMessages((prev) =>
      prev.map((m) =>
        (m.id === msg.id || (m.clientMsgId && m.clientMsgId === msg.clientMsgId))
          ? { ...m, failed: false }
          : m
      )
    );
    sendQueueRef.current.push({
      textToSend: msg.text || '',
      fileToSend: hasUploadedImg ? null : validFile,
      uploadedRetryUrl: retryImgUrl,
      localPreviewUrl: msg.imageUrl || retryImgUrl || null,
      clientTempId: retryKey,
      targetConvId: currentConvId,
    });
    processSendQueue();
  };

  const handleSend = async (e, overrideText = null) => {
    if (e && typeof e.preventDefault === 'function') {
      e.preventDefault();
    }
    const rawSource = typeof overrideText === 'string' ? overrideText : inputText;
    const sanitizedText = rawSource.replace(/[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, '').trim();
    const isStarterOverride = typeof overrideText === 'string';
    if (!sanitizedText && (isStarterOverride || !selectedFile)) return;

    if (!isStarterOverride && selectedFile && uploadingImage) return;


    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showToast("You're offline. Please check your connection and try again.");
      return;
    }

    const textToSend = sanitizedText;
    const fileToSend = isStarterOverride ? null : selectedFile;
    const maxAllowedLength = fileToSend ? 1750 : 2000;
    if (Array.from(textToSend).length > maxAllowedLength) {
      showToast(`Message is too long (maximum ${maxAllowedLength} characters).`);
      return;
    }
    const localPreviewUrl = isStarterOverride ? null : imagePreviewUrl;

    // Reset input fields immediately (0ms latency for typing the next message!)
    if (!isStarterOverride) {
      setInputText('');
      try {
        const key = getChatDraftKey(currentConvId, activeChatProduct?.id);
        localStorage.removeItem(key);
        if (currentConvId) {
          localStorage.removeItem(`srmart_chat_draft_conv_${currentConvId}`);
        }
        if (activeChatProduct?.id) {
          localStorage.removeItem(`srmart_chat_draft_conv_draft-${activeChatProduct.id}`);
          localStorage.removeItem(`srmart_chat_draft_prod_${activeChatProduct.id}`);
        }
        if (localStorage.getItem('srmart_chat_draft_last_key') === key) {
          localStorage.removeItem('srmart_chat_draft_last_key');
        }
      } catch { }
      setShowAttachMenu(false);
      setSelectedFile(null);
      setImagePreviewUrl(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }

    // Instant optimistic message bubble with monotonic sequence and timestamp
    const clientTempId = generateUUID();
    const prevMaxTime = activeMessages.reduce((max, m) => Math.max(max, getMsgTimeMs(m)), 0);
    const nowMs = Date.now();
    const monotonicTimeMs = Math.max(nowMs, prevMaxTime + 1);
    const nowIso = new Date(monotonicTimeMs).toISOString();
    const nowTime = formatTimeAmPm(nowIso);

    const nextSeq = ++seqCounterRef.current;
    const optimisticBubble = {
      id: clientTempId,
      clientMsgId: clientTempId,
      sender: 'me',
      sender_id: currentUser?.id || null,
      text: textToSend,
      imageUrl: localPreviewUrl || null,
      read: false,
      time: nowTime,
      createdAt: nowIso,
      _seq: nextSeq,
    };

    // A reply acknowledges the divider only if the reader has seen it.
    // Clear its ref immediately so a fresh incoming message can set a new marker.
    if (dividerIdRef.current && bannerViewedRef.current) {
      dividerIdRef.current = null;
      bannerViewedRef.current = false;
      setNewMessagesDividerId(null);
      setIsBannerViewed(false);
      setFadingDividerId(null);
    }
    unreadSessionRef.current = { convId: currentConvId ? String(currentConvId) : null, isUnread: false, unreadCount: 0 };
    scrolledToUnreadRef.current = Boolean(dividerIdRef.current);
    userScrolledRef.current = false;
    stickToBottomRef.current = true;
    setShowScrollBottomBtn(false);
    setIsCurrentConvUnsent(false);
    if (currentConvId) {
      try {
        sessionStorage.removeItem(`srmart_unsent_conv_${currentConvId}`);
        const unsentList = JSON.parse(sessionStorage.getItem('srmart_unsent_conv_ids') || '[]');
        const nextList = unsentList.filter((id) => String(id) !== String(currentConvId));
        sessionStorage.setItem('srmart_unsent_conv_ids', JSON.stringify(nextList));
      } catch { }
    }

    setActiveMessages((prev) => {
      const next = [...prev, optimisticBubble];
      return next.sort((a, b) => {
        const diff = getMsgTimeMs(a) - getMsgTimeMs(b);
        if (diff !== 0) return diff;
        return (a._seq || 0) - (b._seq || 0);
      });
    });
    scrollToBottom('auto');
    requestAnimationFrame(() => {
      scrollToBottom('auto');
    });

    sendQueueRef.current.push({
      textToSend,
      fileToSend,
      localPreviewUrl,
      clientTempId,
      targetConvId: currentConvId,
    });

    processSendQueue();
  };


  const handleBackToConversations = () => {
    try {
      if (currentConvId) {
        sessionStorage.removeItem(`srmart_unsent_conv_${currentConvId}`);
        sessionStorage.removeItem(`srmart_conv_meta_${currentConvId}`);
        const unsentList = JSON.parse(sessionStorage.getItem('srmart_unsent_conv_ids') || '[]');
        const nextList = unsentList.filter((id) => String(id) !== String(currentConvId));
        sessionStorage.setItem('srmart_unsent_conv_ids', JSON.stringify(nextList));
      }
      sessionStorage.removeItem('srmart_active_conv_id');
      sessionStorage.removeItem('srmart_active_chat_product');
    } catch { }
    const isItemFilterActive = Boolean(
      activeRoleFilter === 'selling' && selectedItemFilter && selectedItemFilter !== 'all'
    );
    const targetHash = isItemFilterActive ? '#chat-item' : '#chat';

    if (window.location.hash === '#chat-conv') {
      if (chatPushesRef.current >= 2) {
        chatPushesRef.current = Math.max(1, chatPushesRef.current - 1);
        isNavigatingRef.current = true;
        navigatingUntilRef.current = Date.now() + 250;
        window.history.back();
      } else {
        chatPushesRef.current = isItemFilterActive ? 2 : 1;
        window.history.replaceState({ srmart_chat: true, level: isItemFilterActive ? 2 : 1 }, '', window.location.pathname + window.location.search + targetHash);
      }
    } else if (window.location.hash !== targetHash) {
      chatPushesRef.current = isItemFilterActive ? 2 : 1;
      window.history.replaceState({ srmart_chat: true, level: isItemFilterActive ? 2 : 1 }, '', window.location.pathname + window.location.search + targetHash);
    }
    if (isCurrentConvUnsent && currentConvId) {
      setConversations((prev) => prev.filter((c) => String(c.id) !== String(currentConvId)));
    }
    flushReadIfAtBottom();
    setIsCurrentConvUnsent(false);
    resetConversationViewState(currentConvId);
    setActiveMenuMsgId(null);
    setActiveConversationId(null);
    setActiveChatProduct(null);
    setActiveMessages([]);
  };

  const handleClose = () => {
    flushReadIfAtBottom();
    try {
      sessionStorage.removeItem('srmart_chat_open');
      sessionStorage.removeItem('srmart_active_conv_id');
      sessionStorage.removeItem('srmart_active_chat_product');
    } catch { }
    if (isCurrentConvUnsent && currentConvId) {
      setConversations((prev) => prev.filter((c) => String(c.id) !== String(currentConvId)));
    }
    setIsCurrentConvUnsent(false);
    resetConversationViewState(currentConvId);
    if (chatPushesRef.current > 0) {
      const count = chatPushesRef.current;
      chatPushesRef.current = 0;
      isNavigatingRef.current = true;
      navigatingUntilRef.current = Date.now() + 600;
      rewindChatHistory(count);
    } else if (window.location.hash.includes('chat')) {
      window.history.replaceState({}, '', window.location.pathname + window.location.search);
    }
    setIsChatDrawerOpen(false);
    setActiveChatProduct(null);
    setActiveConversationId(null);
    setSelectedItemFilter('all');
    setActiveMessages([]);
  };
  handleCloseRef.current = handleClose;

  const handleSignInRedirect = () => {
    try {
      sessionStorage.removeItem('srmart_active_conv_id');
      sessionStorage.removeItem('srmart_active_chat_product');
    } catch { }
    resetConversationViewState(currentConvId);
    chatPushesRef.current = 0;
    setIsChatDrawerOpen(false);
    setActiveChatProduct(null);
    setActiveConversationId(null);
    setSelectedItemFilter('all');
    setActiveMessages([]);

    try {
      sessionStorage.removeItem('srmart_scroll_/login');
      sessionStorage.removeItem('srmart_scroll_/register');
    } catch { }

    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    if (document.documentElement) document.documentElement.scrollTop = 0;
    if (document.body) document.body.scrollTop = 0;
    const root = document.getElementById('root');
    if (root) root.scrollTop = 0;

    const returnUrl = (window.location.pathname && window.location.pathname !== '/login') ? window.location.pathname : '/';
    try {
      sessionStorage.setItem('authRedirectUrl', returnUrl);
    } catch { }

    if (openAuthModal) {
      openAuthModal(returnUrl);
    } else {
      handleNav('/login');
    }
  };

  const handleViewProduct = (productId, altKeys = []) => {
    if (!productId) return;
    const productPath = `/product/${productId}`;
    const currentPath = window.location.pathname;
    // Already viewing this exact product underneath the chat drawer (match either slug or UUID) — just close chat cleanly.
    const currentSlugOrId = currentPath.startsWith('/product/')
      ? decodeURIComponent(currentPath.slice('/product/'.length)).replace(/\/+$/, '').toLowerCase()
      : '';
    const candidateKeys = [productId, ...altKeys, currentConv?.productId, currentConv?.productSlug]
      .filter(Boolean)
      .map((k) => String(k).trim().toLowerCase());
    if (currentSlugOrId && candidateKeys.includes(currentSlugOrId)) {
      handleClose();
      return;
    }
    const convToRestore = currentConvId || activeConversationId || null;

    // Preserve #chat-conv in the history entry underneath /product/:id so pressing Back reopens this exact conversation.
    try {
      if (convToRestore) {
        sessionStorage.setItem('srmart_return_to_chat_conv', String(convToRestore));
        sessionStorage.setItem('srmart_active_conv_id', String(convToRestore));
      }
      sessionStorage.setItem('srmart_return_to_chat_product_path', productPath);
      const currentUrl = window.location.pathname + window.location.search + (window.location.hash || '');
      if (window.location.hash.includes('chat')) {
        window.history.replaceState(
          { ...(window.history.state || {}), srmart_chat: true, srmart_chat_conv_id: convToRestore },
          '',
          currentUrl
        );
      }
    } catch { }

    suppressHistoryCleanupRef.current = true;
    setIsChatDrawerOpen(false);
    handleNav(productPath);
  };

  return (
    <>
      {/* SUBTLE BACKDROP OVERLAY */}
      {isChatDrawerOpen && (
        <div
          onClick={handleClose}
          className="fixed inset-0 z-40 bg-black/25 backdrop-blur-[2px] transition-opacity duration-300 animate-fadeIn"
        />
      )}

      {/* FLOATING CHAT DRAWER PANEL */}
      <div
        ref={chatDrawerPanelRef}
        role="dialog"
        aria-modal={isChatDrawerOpen ? 'true' : undefined}
        aria-label="Messages"
        aria-hidden={!isChatDrawerOpen}
        inert={!isChatDrawerOpen}
        style={{
          ...(isMobile && isChatDrawerOpen ? {
            height: keyboardOffset > 0
              ? `${Math.max(200, Math.floor(viewportHeight - 12))}px`
              : 'calc(100dvh - 2.5rem)',
            bottom: keyboardOffset > 0 ? `${keyboardOffset}px` : '0px',
            top: keyboardOffset > 0 ? `${Math.max(8, Math.round(viewportTop + 8))}px` : 'auto',
            ...(drawerDragY > 0
              ? { transform: `translateY(${drawerDragY}px)`, transition: 'none' }
              : keyboardOffset > 0
                ? { transition: 'none' }
                : {}),
          } : {})
        }}
        className={isAppView
          ? `fixed inset-x-0 bottom-0 top-10 z-50 w-full h-[calc(100dvh-40px)] bg-[#0f110d] text-white border-t border-white/15 rounded-t-[28px] shadow-2xl overflow-clip flex flex-col overscroll-contain transition-transform duration-300 ease-out ${isChatDrawerOpen ? 'translate-y-0 opacity-100' : 'translate-y-full opacity-0 pointer-events-none'}`
          : `fixed inset-x-0 bottom-0 top-10 sm:top-6 sm:bottom-6 sm:left-auto sm:right-6 z-50 w-full sm:w-[410px] h-[calc(100dvh-40px)] sm:h-[calc(100dvh-48px)] bg-[#0f110d] text-white border-t sm:border border-white/15 rounded-t-[28px] sm:rounded-[24px] shadow-2xl overflow-clip flex flex-col overscroll-contain transition-transform duration-300 ease-out ${isChatDrawerOpen ? 'translate-y-0 sm:translate-x-0 opacity-100' : 'translate-y-full sm:translate-y-0 sm:translate-x-[110%] opacity-0 pointer-events-none'}`
        }
      >

        {/* Mobile Drag Indicator Bar (swipe down from tip to close) */}
        <div
          onTouchStart={handleDrawerTipTouchStart}
          onTouchMove={handleDrawerTipTouchMove}
          onTouchEnd={handleDrawerTipTouchEnd}
          onTouchCancel={resetDrawerDrag}
          className="sm:hidden flex-shrink-0 flex items-center justify-center pt-2.5 pb-1.5 touch-none select-none cursor-grab active:cursor-grabbing"
        >
          <div className="w-12 h-1.5 bg-white/25 rounded-full" />
        </div>

        {isChatDrawerOpen && (!currentUser ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-5 my-auto relative">
            <button type="button" onClick={handleClose} aria-label="Close messages" className="absolute top-2 right-3 w-11 h-11 flex items-center justify-center rounded-full text-white/70 hover:bg-white/10">✕</button>
            <div className="w-16 h-16 rounded-full bg-[#70D100]/20 border border-[#70D100]/50 text-[#70D100] flex items-center justify-center text-2xl shadow-[0_0_25px_rgba(112,209,0,0.25)]">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
            </div>
            <div className="space-y-1.5">
              <h3 className="font-unica text-2xl text-white uppercase tracking-wider">Sign In to Chat</h3>
              <p className="text-white/70 text-xs leading-relaxed max-w-xs mx-auto">
                Campus chats and seller inquiries require an active student account.
              </p>
            </div>
            <button
              type="button"
              onClick={handleSignInRedirect}
              className="w-full max-w-xs py-3 bg-[#70D100] text-black font-bold text-xs uppercase tracking-wider rounded-full hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-lg hover:scale-105"
            >
              Sign In / Register
            </button>
          </div>
        ) : (
          <>
            {/* PANEL HEADER (also supports swipe down on mobile to close) */}
            <div
              onTouchStart={handleDrawerTipTouchStart}
              onTouchMove={handleDrawerTipTouchMove}
              onTouchEnd={handleDrawerTipTouchEnd}
              onTouchCancel={resetDrawerDrag}
              className="px-3.5 sm:px-5 py-2.5 sm:py-4 border-b border-white/10 flex items-center justify-between gap-2 bg-black/60 flex-shrink-0 touch-none sm:touch-auto"
            >
              {currentConvId && currentConv ? (
                <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={handleBackToConversations}
                    className="text-white/70 hover:text-white transition-colors cursor-pointer text-lg font-bold size-9 sm:size-10 p-1.5 touch-manipulation flex items-center justify-center rounded-lg hover:bg-white/10 active:scale-95 shrink-0"
                    aria-label="Back to conversations"
                    title="Back to conversations"
                  >
                    <ArrowLeft size={18} aria-hidden="true" />
                  </button>
                  {(() => {
                    const isSellerView = Boolean(isSellingCurrent || isOrphanedOrUnsent || currentConv.role === 'selling');
                    const isUnsentView = Boolean(showUnsendPage && isSellerView);
                    const displayName = isUnsentView ? 'Buyer' : (currentOtherName || (isSellerView ? 'Buyer' : 'Seller'));
                    const displayInitial = isUnsentView ? 'B' : (displayName ? displayName.trim().charAt(0).toUpperCase() : 'U');
                    const displayAvatar = isUnsentView ? null : currentOtherAvatar;

                    return (
                      <div
                        onClick={() => {
                          if (!isUnsentView && openUserProfileModal) {
                            openUserProfileModal({
                              id: currentOtherId,
                              name: displayName,
                              avatar: displayAvatar,
                              year: isSellerView ? (currentConv.buyerYear && currentConv.buyerYear !== 'Student' ? currentConv.buyerYear : (currentConv.buyer?.year_of_study && currentConv.buyer.year_of_study !== 'Student' ? currentConv.buyer.year_of_study : '—')) : (currentConv.sellerYear && currentConv.sellerYear !== 'Student' ? currentConv.sellerYear : (currentConv.seller?.year_of_study && currentConv.seller.year_of_study !== 'Student' ? currentConv.seller.year_of_study : '—')),
                              department: isSellerView ? (currentConv.buyerDepartment && currentConv.buyerDepartment !== 'Engineering' ? currentConv.buyerDepartment : (currentConv.buyer?.department && currentConv.buyer.department !== 'Engineering' ? currentConv.buyer.department : '—')) : (currentConv.sellerDepartment && currentConv.sellerDepartment !== 'Engineering' ? currentConv.sellerDepartment : (currentConv.seller?.department && currentConv.seller.department !== 'Engineering' ? currentConv.seller.department : '—')),
                            });
                          }
                        }}
                        className="flex items-center gap-2.5 cursor-pointer hover:opacity-90 group/convuser min-w-0 flex-1"
                        title={isUnsentView ? 'Buyer' : 'Click to view profile'}
                      >
                        {displayAvatar ? (
                          <img
                            src={getOptimizedImageUrl(displayAvatar)}
                            alt={displayName}
                            onError={(e) => {
                              e.target.style.display = 'none';
                              if (e.target.nextElementSibling) {
                                e.target.nextElementSibling.style.display = 'flex';
                              }
                            }}
                            className="w-9 h-9 sm:w-10 sm:h-10 rounded-full object-cover border-2 border-[#70D100] shadow-[0_0_14px_rgba(112,209,0,0.35)] group-hover/convuser:scale-105 transition-transform shrink-0"
                          />
                        ) : null}
                        <div
                          style={{ display: displayAvatar ? 'none' : 'flex' }}
                          className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[#70D100] text-black border-2 border-[#70D100] items-center justify-center font-unica text-base font-bold uppercase shadow-[0_0_14px_rgba(112,209,0,0.35)] flex-shrink-0 group-hover/convuser:scale-105 transition-transform"
                        >
                          {displayInitial}
                        </div>
                        <div className="flex flex-col items-start gap-0.5 min-w-0 flex-1">
                          <h3 title={displayName} className="font-bold text-sm sm:text-lg text-white group-hover/convuser:text-[#70D100] transition-colors truncate max-w-full">
                            {displayName}
                          </h3>
                          {isSellerView && (
                            <span className="inline-flex items-center gap-1 text-[9px] font-extrabold font-mono px-2 py-0.5 rounded-full bg-[#70D100]/20 text-[#70D100] border border-[#70D100]/40 uppercase tracking-wider flex-shrink-0 shadow-xs">
                              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
                                <line x1="3" y1="6" x2="21" y2="6" />
                                <path d="M16 10a4 4 0 0 1-8 0" />
                              </svg>
                              BUYER
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              ) : (
                <div className="flex items-center gap-2.5">
                  <h3 className="font-unica text-2xl sm:text-3xl text-white uppercase tracking-wider">
                    MESSAGES
                  </h3>
                </div>
              )}

              <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
                {currentConvId && isUUID(String(currentConvId)) && (
                  <>
                    <button
                      type="button"
                      aria-label={chatMutedLabel}
                      title={chatMutedLabel}
                      aria-pressed={chatManuallyMuted || chatMarkedSpam}
                      disabled={chatMarkedSpam}
                      onClick={async () => {
                        if (typeof toggleMuteConv === 'function') {
                          const result = await toggleMuteConv(currentConvId);
                          setNotifPrefs(getNotificationPrefs());
                          if (!result?.error) {
                            showToast(result?.muted ? 'Conversation muted' : 'Notifications unmuted');
                          }
                        } else {
                          const result = toggleMuteConversation(currentConvId);
                          setNotifPrefs(result.prefs);
                          showToast(result.muted ? 'Conversation muted' : 'Notifications unmuted');
                        }
                      }}
                      className={`${headerActionClass} ${chatManuallyMuted || chatMarkedSpam ? 'text-[#70D100]' : 'text-white/60'}`}
                    >
                      {chatManuallyMuted || chatMarkedSpam
                        ? <BellOff size={16} aria-hidden="true" />
                        : <Bell size={16} aria-hidden="true" />}
                    </button>
                    {!chatMarkedSpam && (
                      <button
                        type="button"
                        aria-label="Mark as spam"
                        title="Mark as spam"
                        onClick={() => setConfirmSpamConvId(currentConvId)}
                        className={`${headerActionClass} text-white/60 hover:text-amber-300`}
                      >
                        <ShieldAlert size={16} aria-hidden="true" />
                      </button>
                    )}
                  </>
                )}
                {!currentConvId && (
                  <button
                    type="button"
                    onClick={() => setShowNotifSettings((prev) => !prev)}
                    className={`inline-flex items-center justify-center w-10 h-10 p-0 rounded-full transition-colors cursor-pointer flex-shrink-0 ${
                      showNotifSettings
                        ? 'text-[#70D100] bg-[#70D100]/15 hover:bg-[#70D100]/25'
                        : 'text-white/50 hover:text-white hover:bg-white/10'
                    }`}
                    title="Notification settings"
                    aria-label="Notification settings"
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                    </svg>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleReloadChat}
                  aria-label="Reload chat"
                  title="Reload chat"
                  disabled={isReloading}
                  className={`${headerActionClass} text-white/60 hover:text-[#70D100]`}
                >
                  <RefreshCw size={16} aria-hidden="true" className={isReloading ? 'animate-spin text-[#70D100]' : ''} />
                </button>
                <button
                  onClick={handleClose}
                  type="button"
                  aria-label="Close messages"
                  className={`${headerActionClass} bg-white/5 text-white/60 hover:text-white`}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* MARK AS SPAM CONFIRMATION MODAL */}
            {confirmSpamConvId && (
              <div
                className="absolute inset-0 z-40 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-5 animate-fadeIn"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="spam-confirm-title"
                onClick={() => { if (!isMarkingSpam) setConfirmSpamConvId(null); }}
              >
                <div
                  className="w-full max-w-xs bg-[#171914] border border-white/15 rounded-2xl p-5 shadow-2xl space-y-4 text-center"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="w-11 h-11 rounded-full bg-amber-400/15 border border-amber-400/35 text-amber-400 flex items-center justify-center mx-auto">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                      <line x1="12" y1="8" x2="12" y2="12" />
                      <line x1="12" y1="16" x2="12.01" y2="16" />
                    </svg>
                  </div>
                  <div className="space-y-1.5">
                    <h4 id="spam-confirm-title" className="text-sm font-bold text-white">
                      Mark conversation as Spam?
                    </h4>
                    <p className="text-xs text-white/65 leading-relaxed">
                      This chat will move to your Spam folder and notifications for it will stop. You can unmark it anytime.
                    </p>
                  </div>
                  <div className="flex items-center gap-2.5 pt-1">
                    <button
                      type="button"
                      disabled={isMarkingSpam}
                      onClick={() => setConfirmSpamConvId(null)}
                      className="flex-1 py-2.5 rounded-full bg-white/10 hover:bg-white/15 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={isMarkingSpam}
                      onClick={async () => {
                        const targetId = confirmSpamConvId;
                        setIsMarkingSpam(true);
                        try {
                          await markConvAsSpam(targetId);
                          setConfirmSpamConvId(null);
                          showToast('Moved chat to Spam');
                          handleBackToConversations();
                        } catch (err) {
                          showToast(err?.message || "Couldn't move chat to Spam right now.");
                        } finally {
                          setIsMarkingSpam(false);
                        }
                      }}
                      className="flex-1 py-2.5 rounded-full bg-amber-400 hover:bg-amber-300 text-black text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {isMarkingSpam ? 'Moving...' : 'Mark Spam'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* CHAT NOTIFICATIONS */}
            {!currentConvId && showNotifSettings && (
              <div className="px-4 pb-1 bg-[#151812] border-b border-white/10 text-xs flex-shrink-0">
                <button type="button" role="switch"
                  aria-checked={chatPushEnabled === true} aria-busy={savingChatPush}
                  aria-describedby={chatPushMessage ? 'chat-push-help' : undefined}
                  disabled={savingChatPush || !currentUser?.id} onClick={handleChatPushToggle}
                  className="flex min-h-11 w-full touch-manipulation items-center justify-between gap-2 text-left disabled:opacity-50">
                  <span className="font-semibold text-white">Chat notifications</span>
                  <span aria-hidden="true" className={`flex h-[22px] w-10 shrink-0 items-center rounded-full p-0.5 transition-colors ${chatPushEnabled ? 'justify-end bg-[#70D100]' : 'justify-start bg-white/20'}`}>
                    <span className="size-[18px] shrink-0 rounded-full bg-black shadow" />
                  </span>
                </button>
                {chatPushMessage && (
                  <p id="chat-push-help" role="status" className="pb-2 text-[11px] text-white/65">{chatPushMessage}</p>
                )}
              </div>
            )}

            {/* PANEL BODY CONTENT */}
            {currentConvId && currentConv ? (

              /* CONVERSATION CHAT VIEW */
              <div className="flex-1 flex flex-col min-h-0 bg-[#0f110d]">

                {/* PERMANENT SPAM ALERT BANNER */}
                {spamConvIds.some((id) => String(id).trim().toLowerCase() === String(currentConv.id).trim().toLowerCase()) && (
                  <div className="bg-amber-500/15 border-b border-amber-500/35 px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-amber-200 font-medium flex-shrink-0 animate-fadeIn">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-base flex-shrink-0">⚠️</span>
                      <span>Marked as <strong>Spam</strong>. Notifications muted and kept separate from main inbox.</span>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await unmarkConvSpam(currentConv.id);
                          showToast('Restored chat from Spam');
                        } catch (err) {
                          showToast(err?.message || "Couldn't restore chat right now.");
                        }
                      }}
                      className="px-2.5 py-1 text-[11px] font-semibold rounded-full bg-amber-500/25 hover:bg-amber-500/35 text-amber-200 border border-amber-500/40 flex-shrink-0 transition-all cursor-pointer shadow-sm active:scale-95"
                    >
                      Unmark Spam
                    </button>
                  </div>
                )}

                {/* PERMANENT LISTING REPORT ALERT BANNER */}
                {Boolean(currentConv?.productId && isListingReported && isListingReported(currentConv.productId)) && (
                  <div className="bg-red-500/15 border-b border-red-500/35 px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-red-200 font-medium flex-shrink-0 animate-fadeIn">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-base flex-shrink-0">🛡️</span>
                      <span>You reported this item for campus community review.</span>
                    </div>
                    <span className="px-2 py-0.5 rounded text-[10px] font-mono font-medium bg-red-500/20 text-red-300 border border-red-500/30 flex-shrink-0">
                      Under Review
                    </span>
                  </div>
                )}

                {/* ITEM SOLD ALERT BANNER */}
                {(convProduct?.status === 'sold' || convProduct?.status === 'archived' || currentConv?.status === 'sold' || currentConv?.status === 'archived') && (() => {
                  const isSeller = isListerOfConv(currentConv) || Boolean(
                    currentUser?.id && (
                      (convProduct?.seller_id && String(convProduct.seller_id) === String(currentUser.id)) ||
                      (currentConv?.sellerId && String(currentConv.sellerId) === String(currentUser.id))
                    )
                  );

                  return (
                    <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 py-2.5 flex items-center justify-between gap-2 text-xs text-amber-300 font-medium flex-shrink-0 animate-fadeIn">
                      <div className="flex items-center gap-2">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" className="text-amber-400 flex-shrink-0">
                          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                          <line x1="12" y1="9" x2="12" y2="13" />
                          <line x1="12" y1="17" x2="12.01" y2="17" />
                        </svg>
                        <span>
                          {isSeller ? (
                            <>Notice: This item has been marked as <strong className="font-bold underline">SOLD</strong> by you.</>
                          ) : (
                            <>Notice: This item has been marked as <strong className="font-bold underline">SOLD</strong> by the seller.</>
                          )}
                        </span>
                      </div>
                      <span className="text-[10px] uppercase font-mono font-bold px-2 py-0.5 rounded bg-amber-400/20 text-amber-200 border border-amber-400/30 flex-shrink-0">
                        Sold Out
                      </span>
                    </div>
                  );
                })()}

                {/* MESSAGES FEED WRAPPER */}
                <div className="relative flex-1 min-h-0 flex flex-col">
                  {showUnsendPage ? (
                    <div className="flex-1 flex flex-col items-center justify-center p-6 text-center select-none animate-fadeIn my-auto">
                      {/* Glowing Unsend / Undo Icon */}
                      <div className="relative mb-5">
                        <div className="w-20 h-20 rounded-full bg-gradient-to-b from-[#70D100]/20 to-transparent border border-[#70D100]/40 flex items-center justify-center shadow-[0_0_35px_rgba(112,209,0,0.25)]">
                          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="text-[#70D100]">
                            <polyline points="9 14 4 9 9 4" />
                            <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
                          </svg>
                        </div>
                        <div className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-red-500/20 border border-red-500/40 flex items-center justify-center text-red-400">
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <line x1="18" y1="6" x2="6" y2="18" />
                            <line x1="6" y1="6" x2="18" y2="18" />
                          </svg>
                        </div>
                      </div>

                      {/* Title & Subtitle */}
                      <h3 className="text-lg sm:text-xl font-bold font-unica tracking-tight text-white mb-2">
                        Message Unsent
                      </h3>
                      <p className="text-xs sm:text-sm text-white/60 max-w-[280px] leading-relaxed mb-6 font-mono">
                        {isSellingCurrent || isOrphanedOrUnsent
                          ? 'Buyer unsent their message. You can wait for them to message again.'
                          : 'You unsent this message.'}
                      </p>

                      {/* Back to Inbox Button */}
                      <button
                        type="button"
                        onClick={handleBackToConversations}
                        className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full bg-[#70D100] hover:bg-[#70D100]/90 text-black font-bold text-xs sm:text-sm transition-all shadow-[0_0_20px_rgba(112,209,0,0.4)] hover:scale-105 cursor-pointer font-mono"
                      >
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <line x1="19" y1="12" x2="5" y2="12" />
                          <polyline points="12 19 5 12 12 5" />
                        </svg>
                        Back to Inbox
                      </button>
                    </div>
                  ) : (
                    <>
                      {/* STICKY TOP PRODUCT CONTEXT CARD */}
                      {currentConv && (
                        <div className="px-3.5 sm:px-4.5 pt-2 pb-2 bg-[#0f110d] flex-shrink-0 z-20 border-b border-white/[0.06] shadow-xs">
                          {(() => {
                            const isRelistedAvailable = Boolean(
                              convProduct &&
                              (convProduct.status === 'available' || convProduct.status === 'sold') &&
                              !convProduct.isDeleted &&
                              convProduct.status !== 'deleted' &&
                              convProduct.status !== 'hidden'
                            );

                            const isDeleted = !isRelistedAvailable && Boolean(
                              currentConv.isItemDeleted ||
                              currentConv.itemDeleted ||
                              currentConv.status === 'deleted' ||
                              currentConv.status === 'hidden' ||
                              (convProduct && (convProduct.status === 'deleted' || convProduct.status === 'hidden' || convProduct.isDeleted)) ||
                              (currentConv.productId && (() => {
                                const k = String(currentConv.productId).toLowerCase();
                                return getDeletedListingIds().has(k);
                              })())
                            );

                            if (isDeleted) {
                              return (
                                <div className="bg-[#171914] border border-red-500/20 rounded-2xl p-2.5 sm:p-3 flex items-center justify-center text-xs shadow-sm">
                                  <span className="text-xs font-bold uppercase tracking-wider text-red-300 bg-red-500/15 border border-red-500/30 px-4 py-1.5 rounded-full flex items-center gap-2 select-none shadow-xs">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-red-400">
                                      <polyline points="3 6 5 6 21 6" />
                                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                                    </svg>
                                    Item has been deleted
                                  </span>
                                </div>
                              );
                            }

                            const targetProdKey = convProduct?.id || convProduct?.slug || currentConv.productId;
                            const hasProductInfo = Boolean(targetProdKey || convProduct || currentConv.productTitle);
                            if (!hasProductInfo) {
                              return null;
                            }

                            return (
                              <div className="bg-[#171914] border border-white/10 rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs shadow-xs">
                                <div
                                  onClick={() => targetProdKey && handleViewProduct(targetProdKey, [convProduct?.id, convProduct?.slug, currentConv?.productId, currentConv?.productSlug])}
                                  className="flex items-center gap-2.5 truncate cursor-pointer group"
                                >
                                  {(() => {
                                    const imgCandidates = getChatItemImageCandidates(convProduct, currentConv);
                                    const hasRealThumb = imgCandidates.length > 1;
                                    const isSoldExpired = Boolean(
                                      (convProduct?.status === 'sold' || convProduct?.status === 'archived' || currentConv?.status === 'sold' || currentConv?.status === 'archived') &&
                                      !hasRealThumb
                                    );

                                    if (isSoldExpired) {
                                      return (
                                        <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center flex-shrink-0 text-amber-400">
                                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
                                            <line x1="7" y1="7" x2="7.01" y2="7" />
                                          </svg>
                                        </div>
                                      );
                                    }

                                    return (
                                      <img
                                        key={`${currentConv?.id || targetProdKey || 'item'}-${imgCandidates[0]}`}
                                        src={imgCandidates[0]}
                                        alt={convProduct?.title || currentConv.productTitle || 'Item'}
                                        onError={(e) => {
                                          const el = e.currentTarget;
                                          const nextIdx = Number(el.dataset.fallbackIdx || '0') + 1;
                                          if (nextIdx < imgCandidates.length) {
                                            el.dataset.fallbackIdx = String(nextIdx);
                                            el.src = imgCandidates[nextIdx];
                                          } else {
                                            el.onerror = null;
                                            el.src = '/images/placeholder.svg';
                                          }
                                        }}
                                        className="w-9 h-9 rounded-lg object-cover border border-white/10 flex-shrink-0 group-hover:border-[#70D100]/50 transition-colors bg-[#12140f]"
                                      />
                                    );
                                  })()}
                                  <div className="truncate leading-tight">
                                    <div className="font-unica text-sm text-white uppercase tracking-wide truncate max-w-[170px] sm:max-w-[210px] group-hover:text-[#70D100] transition-colors">
                                      {convProduct?.title || currentConv.productTitle}
                                    </div>
                                    <div className="font-unica text-sm text-[#70D100]">
                                      ₹{convProduct?.price ?? currentConv.productPrice ?? 0}
                                    </div>
                                  </div>
                                </div>

                                {targetProdKey && (
                                  <button
                                    type="button"
                                    onClick={() => handleViewProduct(targetProdKey, [convProduct?.id, convProduct?.slug, currentConv?.productId, currentConv?.productSlug])}
                                    className="text-[11px] font-bold uppercase tracking-wider text-black bg-[#70D100] px-3 py-1 rounded-full hover:bg-[#70D100]/90 transition-all flex-shrink-0 cursor-pointer shadow-sm"
                                  >
                                    View Item
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      )}

                      {/* Pull-to-reload indicator banner */}
                      {pullDistance > 0 && (
                        <div
                          style={{ height: `${pullDistance}px` }}
                          className="flex items-center justify-center overflow-hidden transition-all duration-75 text-xs text-[#70D100] font-mono font-bold flex-shrink-0"
                        >
                          <div className="flex items-center gap-1.5 bg-black/80 px-3 py-1 rounded-full border border-[#70D100]/40 shadow-lg">
                            <svg
                              width="13"
                              height="13"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.5"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              className={`transition-transform duration-200 ${pullDistance >= 50 ? 'rotate-180 text-[#70D100]' : 'text-white/60'}`}
                            >
                              <path d="M12 5v14M19 12l-7 7-7-7" />
                            </svg>
                            <span className="text-[10px] uppercase tracking-wider">
                              {pullDistance >= 50 ? 'Release to reload' : 'Pull to reload'}
                            </span>
                          </div>
                        </div>
                      )}

                      <div
                        ref={messagesContainerRef}
                        onScroll={handleContainerScroll}
                        onWheel={(e) => {
                          isProgrammaticScrollRef.current = false;
                          const el = e.currentTarget;
                          if (e.deltaY < 0 || el.scrollHeight - el.scrollTop - el.clientHeight >= 60) userScrolledRef.current = true;
                        }}
                        onTouchStart={handleTouchStart}
                        onTouchMove={handleTouchMove}
                        onTouchEnd={handleTouchEnd}
                        style={{ overflowAnchor: showScrollBottomBtn ? 'auto' : 'none' }}
                        className="flex-1 min-h-0 px-4 sm:px-5 pt-3 pb-4 sm:pb-5 overflow-y-auto overscroll-contain space-y-1 no-scrollbar bg-[#0f110d]"
                      >
                        {messagesLoadError && (
                          <div className="mb-3 px-3.5 py-2.5 rounded-xl bg-amber-500/15 border border-amber-400/35 text-xs text-amber-200 flex items-center justify-between gap-2">
                            <span>{messagesLoadError}</span>
                            <button
                              type="button"
                              onClick={() => {
                                setMessagesLoadError('');
                                if (currentConvId) {
                                  chatService.invalidateMessagesCache(currentConvId);
                                }
                                setMessagesRetryTick((t) => t + 1);
                              }}
                              className="px-3 py-1 rounded-full bg-[#70D100] text-black text-[10px] font-bold uppercase tracking-wider cursor-pointer shrink-0"
                            >
                              Retry
                            </button>
                          </div>
                        )}

                        {(() => {
                          const renderActiveMeetupCard = () => {
                            if (!activeMeetup) return null;
                            const isMyMeetupProposal = Boolean(
                              currentUser?.id &&
                              activeMeetup?.proposed_by &&
                              String(activeMeetup.proposed_by).toLowerCase() === String(currentUser.id).toLowerCase()
                            );
                            return (
                              <div key={`meetup-${activeMeetup.id || activeMeetup.conversation_id}`} ref={meetupCardRef} className={`pt-2 flex ${isMyMeetupProposal ? 'justify-end' : 'justify-start'}`}>
                                <ChatMeetupBubble
                                  meetup={activeMeetup}
                                  isSeller={Boolean(isSellingCurrent)}
                                  currentUserId={currentUser?.id}
                                  canEdit={!Boolean(
                                    convProduct?.status === 'sold' ||
                                    convProduct?.status === 'archived' ||
                                    currentConv?.status === 'sold' ||
                                    currentConv?.status === 'archived' ||
                                    convProduct?.isDeleted ||
                                    currentConv?.status === 'deleted'
                                  )}
                                  onMeetupUpdated={(nextMeetup) => {
                                    meetupLoadSeqRef.current += 1;
                                    setActiveMeetup(featureService.normalizeMeetupRow(nextMeetup));
                                  }}
                                  showToast={showToast}
                                />
                              </div>
                            );
                          };

                          if (activeMessages.length === 0 && !activeMeetup) {
                            if (currentConv?.lastMessage && !isCurrentConvUnsent) {
                              return <div className="flex-1" />;
                            }
                            return (
                              <div className="flex-1 flex flex-col items-center justify-center text-center p-6 my-auto text-white/50 space-y-3 select-none animate-fadeIn">
                                <div className="w-12 h-12 rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-xl text-[#70D100]">
                                  {isSellingCurrent ? '↩️' : '💬'}
                                </div>
                                {isSellingCurrent ? (
                                  <>
                                    <p className="text-xs text-white/85 max-w-xs leading-relaxed font-semibold">
                                      {currentOtherName} unsent their message
                                    </p>
                                    <p className="text-[11px] text-white/45 max-w-xs leading-relaxed">
                                      You can wait for them to message again.
                                    </p>
                                  </>
                                ) : (
                                  <>
                                    <p className="text-xs text-white/75 max-w-xs leading-relaxed">
                                      Say hello to {currentOtherName || 'the seller'}! Tap a starter below or type your own message.
                                    </p>
                                    {(() => {
                                      const emptyStarters = getChatStarterSuggestions({
                                        isSeller: false,
                                        isSold: convProduct?.status === 'sold' || convProduct?.status === 'archived' || currentConv?.status === 'sold' || currentConv?.status === 'archived',
                                        isDeleted: Boolean(currentConv?.isItemDeleted || currentConv?.itemDeleted || currentConv?.status === 'deleted' || currentConv?.status === 'hidden'),
                                        pickupSpot: convProduct?.pickupLocation || convProduct?.pickup_location || currentConv?.listingPickupLocation || '',
                                        category: convProduct?.category || currentConv?.listingCategory || '',
                                        existingMessages: activeMessages,
                                      });
                                      if (emptyStarters.length === 0) return null;
                                      return (
                                        <div className="flex flex-wrap items-center justify-center gap-1.5 max-w-xs pt-1">
                                          {emptyStarters.map((starter) => (
                                            <button
                                              key={starter}
                                              type="button"
                                              onClick={() => handleSend(null, starter)}
                                              className="px-3 py-1.5 rounded-full text-[11px] font-medium bg-[#171914] hover:bg-[#70D100]/15 text-white/90 hover:text-[#70D100] border border-white/15 hover:border-[#70D100]/50 transition-all cursor-pointer active:scale-95"
                                            >
                                              {starter}
                                            </button>
                                          ))}
                                        </div>
                                      );
                                    })()}
                                  </>
                                )}
                              </div>
                            );
                          }

                          try {
                            const unsentIds = chatService.getUnsentMessageIds();
                            const rawVisible = activeMessages.filter(
                              (m) =>
                                m &&
                                !deletedMsgIdsRef.current.has(String(m.id)) &&
                                !unsentIds.has(String(m.id)) &&
                                m.text !== '[UNSENT]' &&
                                !m.text?.startsWith?.('[UNSENT]')
                            );

                            // Strictly deduplicate messages so duplicate bubbles can NEVER be displayed
                            const visibleMessages = [];
                            const identityIndex = new Map();
                            for (const m of rawVisible) {
                              const ids = [m.id, m.clientMsgId].filter(Boolean).map(String);
                              const indexes = ids.map(id => identityIndex.get(id)).filter(i => i !== undefined);
                              const dupIdx = indexes.length ? Math.min(...indexes) : -1;
                              const indexToStore = dupIdx < 0 ? visibleMessages.length : dupIdx;
                              if (dupIdx < 0) {
                                visibleMessages.push(m);
                              } else {
                                const existing = visibleMessages[dupIdx];
                                const isMe = checkIsMe(m);
                                const isMServer = m.id && !String(m.id).startsWith('msg-') && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(m.id));
                                const mergedRead = isMe
                                  ? (isMServer ? Boolean(m.read) : (Boolean(existing.read) && Boolean(m.read)))
                                  : (Boolean(existing.read) || Boolean(m.read));
                                if (isMServer) {
                                  visibleMessages[dupIdx] = {
                                    ...existing,
                                    ...m,
                                    id: String(m.id),
                                    clientMsgId: existing.clientMsgId || m.clientMsgId,
                                    createdAt: existing.createdAt || m.createdAt,
                                    time: existing.time || m.time,
                                    _seq: existing._seq || m._seq,
                                    read: mergedRead,
                                  };
                                } else {
                                  visibleMessages[dupIdx] = {
                                    ...existing,
                                    read: mergedRead,
                                  };
                                }
                              }
                              for (const id of ids) identityIndex.set(id, indexToStore);
                            }

                            // ⚡ STRICT CHRONOLOGICAL SORTING:
                            // Guarantee that messages are rendered in exact chronological order according to timestamp and send sequence.
                            visibleMessages.sort((a, b) => {
                              const diff = getMsgTimeMs(a) - getMsgTimeMs(b);
                              if (diff !== 0) return diff;
                              const seqA = a._seq ?? 0;
                              const seqB = b._seq ?? 0;
                              if (seqA !== seqB) return seqA - seqB;
                              const idA = String(a.id || a.clientMsgId || '');
                              const idB = String(b.id || b.clientMsgId || '');
                              return idA.localeCompare(idB);
                            });

                            // Reset divider flag before rendering messages
                            let hasRenderedFirstUnreadDivider = false;

                            const renderedMessages = visibleMessages.filter((m) => {
                              if (!m?.imageUrl && typeof m?.text === 'string' && m.text.startsWith('📍 Previous meetup proposal:')) {
                                return false;
                              }
                              return true;
                            });

                            const meetupTimeStr = activeMeetup?.created_at || activeMeetup?.updated_at;
                            const meetupTimeMs = meetupTimeStr ? new Date(meetupTimeStr).getTime() : NaN;
                            let hasRenderedMeetup = false;

                            const renderedItems = renderedMessages.map((msg, idx) => {
                              const msgTimeMs = getMsgTimeMs(msg);
                              const shouldInsertMeetupBefore = Boolean(
                                activeMeetup &&
                                !hasRenderedMeetup &&
                                !Number.isNaN(meetupTimeMs) &&
                                msgTimeMs > meetupTimeMs
                              );
                              if (shouldInsertMeetupBefore) {
                                hasRenderedMeetup = true;
                              }
                              const isMe = checkIsMe(msg);
                              const isLatestMsg = idx === renderedMessages.length - 1;
                              const prevMsg = renderedMessages[idx - 1];
                              const nextMsg = renderedMessages[idx + 1];
                              const prevIsMe = prevMsg ? checkIsMe(prevMsg) : null;
                              const nextIsMe = nextMsg ? checkIsMe(nextMsg) : null;

                              const isSameSenderAsPrev = Boolean(prevMsg && prevIsMe === isMe);
                              const isSameSenderAsNext = Boolean(nextMsg && nextIsMe === isMe);

                              const isWithinTimeCluster = (m1, m2) => {
                                if (!m1 || !m2) return false;

                                // 1. Same formatted AM/PM time (e.g., both "11:45 PM") -> ALWAYS group together!
                                const f1 = formatTimeAmPm(m1.createdAt || m1.time);
                                const f2 = formatTimeAmPm(m2.createdAt || m2.time);
                                if (f1 && f2 && f1 === f2) {
                                  return true;
                                }

                                // 2. Sent within 60 seconds (1 minute) of each other -> ALWAYS group together!
                                const t1 = m1.createdAt ? new Date(m1.createdAt).getTime() : (m1.time ? new Date(m1.time).getTime() : NaN);
                                const t2 = m2.createdAt ? new Date(m2.createdAt).getTime() : (m2.time ? new Date(m2.time).getTime() : NaN);
                                if (!isNaN(t1) && !isNaN(t2) && Math.abs(t2 - t1) <= 60000) {
                                  return true;
                                }

                                return false;
                              };

                              const hasPrevInCluster = isSameSenderAsPrev && isWithinTimeCluster(prevMsg, msg);
                              const hasNextInCluster = isSameSenderAsNext && isWithinTimeCluster(msg, nextMsg);

                              // "Seen" shows strictly on the latest message of the conversation when sent by current user AND viewed by recipient
                              const shouldShowSeen = isMe && isLatestMsg && Boolean(msg.read);

                              // Timestamp clustering rule:
                              // Hide timestamp if followed by another message from the SAME sender within 1 minute.
                              // Show timestamp if it's the end of that 1-minute cluster, or next message is from other user, or >1 min away, or is latest message, or has Seen indicator.
                              const shouldShowTimestamp = !hasNextInCluster || isLatestMsg || shouldShowSeen;

                              const formattedTime = formatChatMessageTime(msg.createdAt || msg.created_at || msg.time);

                              // Check if this message is the designated first unread/new message
                              const isTargetFirstUnread = Boolean(
                                newMessagesDividerId &&
                                !isMe &&
                                msg &&
                                msg.id &&
                                (
                                  String(msg.id) === String(newMessagesDividerId) ||
                                  (msg.clientMsgId && String(msg.clientMsgId) === String(newMessagesDividerId))
                                )
                              );
                              const isFirstUnread = isTargetFirstUnread && !hasRenderedFirstUnreadDivider;
                              if (isFirstUnread) {
                                hasRenderedFirstUnreadDivider = true;
                              }

                              // Instagram dynamic rounded corners based on cluster position
                              let bubbleCorners = 'rounded-2xl';
                              if (isMe) {
                                if (hasPrevInCluster && hasNextInCluster) {
                                  bubbleCorners = 'rounded-2xl rounded-tr-md rounded-br-md';
                                } else if (!hasPrevInCluster && hasNextInCluster) {
                                  bubbleCorners = 'rounded-2xl rounded-br-md';
                                } else if (hasPrevInCluster && !hasNextInCluster) {
                                  bubbleCorners = 'rounded-2xl rounded-tr-md';
                                } else {
                                  bubbleCorners = 'rounded-2xl';
                                }
                              } else {
                                if (hasPrevInCluster && hasNextInCluster) {
                                  bubbleCorners = 'rounded-2xl rounded-tl-md rounded-bl-md';
                                } else if (!hasPrevInCluster && hasNextInCluster) {
                                  bubbleCorners = 'rounded-2xl rounded-bl-md';
                                } else if (hasPrevInCluster && !hasNextInCluster) {
                                  bubbleCorners = 'rounded-2xl rounded-tl-md';
                                } else {
                                  bubbleCorners = 'rounded-2xl';
                                }
                              }

                              // Spacing: tight between clustered bubbles, relaxed when timestamp appears
                              const bubbleMargin = shouldShowTimestamp ? 'mb-2.5' : 'mb-1';

                              // Stable React Key to prevent unmounting/remounting flash
                              const stableKey = msg.clientMsgId || msg.id || `msg-${idx}`;

                              return (
                                <React.Fragment key={stableKey}>
                                  {shouldInsertMeetupBefore && renderActiveMeetupCard()}
                                  {/* Unread divider above first unread message */}
                                  {isFirstUnread && (
                                    <div
                                      ref={firstUnreadRef}
                                      id="first-unread-marker"
                                      className={`flex items-center gap-2.5 my-3.5 px-1 select-none transition-opacity duration-200 motion-reduce:transition-none ${fadingDividerId === String(newMessagesDividerId) ? "opacity-0" : "opacity-100"}`}
                                    >
                                      <div className="flex-1 h-px bg-[#70D100]/30" />
                                      <div className="flex items-center px-2.5 py-0.5 rounded-full bg-[#70D100]/10 border border-[#70D100]/25 shadow-sm">
                                        <span className="text-[10px] font-mono font-bold text-[#70D100] uppercase tracking-wider flex-shrink-0">
                                          New Messages
                                        </span>
                                      </div>
                                      <div className="flex-1 h-px bg-[#70D100]/30" />
                                    </div>
                                  )}
                                  <div
                                    id={isFirstUnread ? 'first-unread-message' : undefined}
                                    className={`flex flex-col group ${isMe ? 'items-end' : 'items-start'} ${bubbleMargin}`}
                                  >
                                    <div className="relative flex items-center gap-2.5 sm:gap-3 max-w-[80%] sm:max-w-[75%] min-w-0">
                                      {/* 3-dots trigger button on hover for sender */}
                                      {isMe && (() => {
                                        const isFullWidth = Boolean(
                                          (msg.text && (msg.text.length > 18 || msg.text.includes('\n'))) ||
                                          msg.imageUrl
                                        );

                                        return (
                                          <div className="relative flex-shrink-0">
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setActiveMenuMsgId((prev) => (prev === msg.id ? null : msg.id));
                                              }}
                                              title="Message options"
                                              aria-label="Message options"
                                              className={`${msg.imageUrl ? 'opacity-85 hover:opacity-100' : 'opacity-75 md:opacity-0 md:group-hover:opacity-100'} transition-opacity p-1.5 rounded-full text-white/40 hover:text-white hover:bg-white/10 cursor-pointer`}
                                            >
                                              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
                                                <circle cx="12" cy="12" r="2.2" />
                                                <circle cx="19" cy="12" r="2.2" />
                                                <circle cx="5" cy="12" r="2.2" />
                                              </svg>
                                            </button>

                                            {/* ── 3-Dots Action Popover Menu (Above 3-dots for full width, beside for normal messages) ── */}
                                            {activeMenuMsgId === msg.id && (
                                              <div
                                                className={`absolute z-30 ${idx <= 1 ? 'top-full mt-2' : 'bottom-full mb-2'} ${isFullWidth ? 'left-0' : 'right-0'} bg-[#191c16] border border-white/20 rounded-2xl shadow-[0_8px_24px_rgba(0,0,0,0.85)] p-1.5 flex flex-col gap-1 min-w-[125px] backdrop-blur-md animate-fadeIn`}
                                                onClick={(e) => e.stopPropagation()}
                                              >
                                                {/* Copy Message Option */}
                                                <button
                                                  type="button"
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    handleCopyMessage(msg);
                                                  }}
                                                  className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-xs font-medium text-white/90 hover:text-white hover:bg-white/10 transition-colors cursor-pointer w-full text-left"
                                                >
                                                  {copiedMsgId === msg.id ? (
                                                    <>
                                                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#70D100" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                        <polyline points="20 6 9 17 4 12" />
                                                      </svg>
                                                      <span className="text-[#70D100] font-semibold text-[11px]">Copied!</span>
                                                    </>
                                                  ) : (
                                                    <>
                                                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-white/60">
                                                        <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                                        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                                                      </svg>
                                                      <span className="text-[11px]">Copy</span>
                                                    </>
                                                  )}
                                                </button>

                                                {/* Unsend Message Option */}
                                                <button
                                                  type="button"
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    setActiveMenuMsgId(null);
                                                    handleUnsendMessage(msg.id);
                                                  }}
                                                  disabled={deletingMsgId === msg.id}
                                                  className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-xs font-medium text-red-400 hover:text-red-300 hover:bg-red-500/10 transition-colors cursor-pointer w-full text-left disabled:opacity-50"
                                                >
                                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                    <path d="M3 6h18" />
                                                    <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                                                    <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                                                  </svg>
                                                  <span className="text-[11px]">{deletingMsgId === msg.id ? 'Unsending…' : 'Unsend'}</span>
                                                </button>
                                              </div>
                                            )}
                                          </div>
                                        );
                                      })()}

                                      {/* Message Bubble Wrapper */}
                                      <div className="relative min-w-0">
                                        {/* Message Bubble */}
                                        <div
                                            title={formattedTime}
                                            className={`w-fit max-w-full text-left ${bubbleCorners} p-2.5 sm:p-3 text-sm sm:text-base leading-relaxed space-y-2 break-words [overflow-wrap:break-word] [word-break:normal] transition-colors duration-150 ${isMe
                                              ? 'bg-[#70D100] text-black font-normal shadow-md'
                                              : 'bg-[#171914] text-white font-normal border border-white/10 shadow-sm'
                                              }`}
                                          >
                                            {/* Image Attachment in Chat Bubble */}
                                            {msg.imageUrl && (
                                              <PrivateChatPhoto
                                                key={msg.id}
                                                messageId={msg.id}
                                                previewUrl={isMe ? msg.imageUrl : null}
                                                eager={idx >= renderedMessages.length - 4}
                                                onOpen={(url, button) => {
                                                  lightboxReturnFocusRef.current = button;
                                                  setLightboxImage(url);
                                                }}
                                              />
                                            )}

                                            {/* Optional Caption Text */}
                                            {msg.text && (
                                              <div className="px-0.5 text-left font-normal break-words [overflow-wrap:break-word] [word-break:normal] whitespace-pre-wrap leading-relaxed select-text">
                                                {activeMeetup && typeof msg.text === 'string' && msg.text.startsWith('📍 Meetup proposed:')
                                                  ? msg.text.replace('📍 Meetup proposed:', '📍 Previous meetup proposal:')
                                                  : msg.text}
                                              </div>
                                            )}
                                          </div>
                                      </div>

                                      {/* 3-dots trigger button for incoming text messages only (pictures 3-dots only seen by sender) */}
                                      {!isMe && !msg.imageUrl && (() => {
                                        const isFullWidth = Boolean(msg.text && (msg.text.length > 18 || msg.text.includes('\n')));

                                        return (
                                          <div className="relative flex-shrink-0">
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setActiveMenuMsgId((prev) => (prev === msg.id ? null : msg.id));
                                              }}
                                              title="Message options"
                                              aria-label="Message options"
                                              className="opacity-75 md:opacity-0 md:group-hover:opacity-100 transition-opacity p-1.5 rounded-full text-white/40 hover:text-white hover:bg-white/10 cursor-pointer"
                                            >
                                              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
                                                <circle cx="12" cy="12" r="2.2" />
                                                <circle cx="19" cy="12" r="2.2" />
                                                <circle cx="5" cy="12" r="2.2" />
                                              </svg>
                                            </button>

                                            {/* 3-dots action menu for incoming message */}
                                            {activeMenuMsgId === msg.id && (
                                              <div
                                                className={`absolute z-30 ${idx <= 1 ? 'top-full mt-2' : 'bottom-full mb-2'} ${isFullWidth ? 'right-0' : 'left-0'} bg-[#191c16] border border-white/20 rounded-2xl shadow-[0_8px_24px_rgba(0,0,0,0.85)] p-1.5 flex flex-col gap-1 min-w-[125px] backdrop-blur-md animate-fadeIn`}
                                                onClick={(e) => e.stopPropagation()}
                                              >
                                                {/* Copy Option */}
                                                <button
                                                  type="button"
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    handleCopyMessage(msg);
                                                  }}
                                                  className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-xs font-medium text-white/90 hover:text-white hover:bg-white/10 transition-colors cursor-pointer w-full text-left"
                                                >
                                                  {copiedMsgId === msg.id ? (
                                                    <>
                                                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#70D100" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                        <polyline points="20 6 9 17 4 12" />
                                                      </svg>
                                                      <span className="text-[#70D100] font-semibold text-[11px]">Copied!</span>
                                                    </>
                                                  ) : (
                                                    <>
                                                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-white/60">
                                                        <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                                        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                                                      </svg>
                                                      <span className="text-[11px]">Copy</span>
                                                    </>
                                                  )}
                                                </button>
                                              </div>
                                            )}
                                          </div>
                                        );
                                      })()}
                                    </div>


                                    {/* Clustered Timestamp & Seen Indicator (Only shown once per 1-minute cluster or on final message) */}
                                    {(shouldShowTimestamp || msg.failed) && (
                                      <div
                                        className={`flex items-center gap-1.5 px-1 mt-1 text-[11px] font-mono tracking-tight select-none ${isMe ? 'justify-end' : 'justify-start'
                                          }`}
                                      >
                                        {msg.failed ? (
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              handleRetryMessage(msg);
                                            }}
                                            className="text-red-400 hover:text-red-300 font-medium flex items-center gap-1 tracking-tight cursor-pointer transition-colors"
                                            title="Message not delivered. Click to retry."
                                          >
                                            <span>⚠️ Not delivered · Tap to retry</span>
                                          </button>
                                        ) : (
                                          <>
                                            <span className="text-white/40">{formattedTime}</span>
                                            {shouldShowSeen && (
                                              <span className="text-[#70D100] font-semibold flex items-center gap-1 tracking-tight">
                                                <span>·</span>
                                                <span>Seen</span>
                                              </span>
                                            )}
                                          </>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </React.Fragment>
                              );
                            });

                            return (
                              <>
                                {renderedItems}
                                {activeMeetup && !hasRenderedMeetup && renderActiveMeetupCard()}
                              </>
                            );
                          } catch (renderErr) {
                            console.error('Chat messages render error:', renderErr);
                            return (
                              <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-white/70 space-y-3 my-auto">
                                <p className="text-xs text-white/70">Unable to display some messages.</p>
                                <button
                                  type="button"
                                  onClick={handleBackToConversations}
                                  className="px-4 py-1.5 bg-[#70D100] text-black font-semibold text-xs rounded-full hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-md"
                                >
                                  Back to Inbox
                                </button>
                              </div>
                            );
                          }
                        })()}
                        <div ref={messagesEndRef} />
                      </div>

                      {/* FLOATING QUICK-JUMP BUTTON (Positioned cleanly outside scroll content) */}
                      {showScrollBottomBtn && (
                        <button
                          type="button"
                          onClick={handleJumpToRelevant}
                          className="absolute bottom-3 right-4 z-30 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#171914]/95 text-white text-xs font-medium border border-white/20 shadow-2xl backdrop-blur-md hover:bg-[#20241b] hover:border-[#70D100]/60 transition-colors cursor-pointer group"
                          aria-label="Scroll to relevant message"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-[#70D100] group-hover:translate-y-0.5 transition-transform">
                            <path d="M12 5v14M19 12l-7 7-7-7" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                          {Boolean(newMessagesDividerId) && !isBannerViewed ? (
                            <span className="text-[#70D100] font-bold text-[11px] tracking-wide">
                              New messages
                            </span>
                          ) : (
                            <span className="text-white/80 font-medium text-[11px]">
                              Latest message
                            </span>
                          )}
                        </button>
                      )}
                    </>
                  )}
                </div>

                {/* MESSAGE INPUT DOCK */}
                {!showUnsendPage && (
                  <form
                    onSubmit={handleSend}
                    className="p-3 sm:p-4 mobile-safe-bottom-lg bg-black border-t border-white/10 flex flex-col gap-2 sm:gap-2.5 flex-shrink-0 relative z-20"
                  >
                    {/* Buyer & Seller Conversation Starter Suggestions */}
                    {!imagePreviewUrl && !uploadingImage && currentConv && (() => {
                      const hasUserReplied = activeMessages.some((m) => checkIsMe(m));
                      const showStrip =
                        activeMessages.length === 1 && !hasUserReplied;
                      if (!showStrip) return null;

                      const isConvDeleted = Boolean(
                        currentConv.isItemDeleted ||
                        currentConv.itemDeleted ||
                        currentConv.status === 'deleted' ||
                        currentConv.status === 'hidden' ||
                        convProduct?.status === 'deleted' ||
                        convProduct?.status === 'hidden' ||
                        convProduct?.isDeleted
                      );
                      const isConvSold = Boolean(
                        convProduct?.status === 'sold' ||
                        convProduct?.status === 'archived' ||
                        currentConv?.status === 'sold' ||
                        currentConv?.status === 'archived'
                      );
                      const starters = getChatStarterSuggestions({
                        isSeller: Boolean(isSellingCurrent),
                        isSold: isConvSold,
                        isDeleted: isConvDeleted,
                        pickupSpot: convProduct?.pickupLocation || convProduct?.pickup_location || currentConv?.listingPickupLocation || '',
                        category: convProduct?.category || currentConv?.listingCategory || '',
                        existingMessages: activeMessages,
                      });
                      if (starters.length === 0) return null;

                      return (
                        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                          <span className="text-[10px] uppercase tracking-wider font-mono text-white/40 flex-shrink-0">
                            {isSellingCurrent ? 'Reply:' : 'Ask:'}
                          </span>
                          {starters.map((starter) => (
                            <button
                              key={starter}
                              type="button"
                              onClick={() => handleSend(null, starter)}
                              className="px-2.5 py-1 rounded-full text-[11px] font-medium bg-[#171914] hover:bg-[#70D100]/15 text-white/85 hover:text-[#70D100] border border-white/15 hover:border-[#70D100]/45 transition-all cursor-pointer flex-shrink-0 whitespace-nowrap active:scale-95"
                            >
                              {starter}
                            </button>
                          ))}
                        </div>
                      );
                    })()}
                    {/* Image Preview Bar before sending */}
                    {imagePreviewUrl && (
                      <div className="flex items-center justify-between p-2 sm:p-2.5 bg-[#171914] border border-[#70D100]/40 rounded-xl animate-fadeIn">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <img
                            src={imagePreviewUrl}
                            alt="Upload preview"
                            onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.src = '/images/placeholder.svg'; }}
                            className="w-12 h-12 rounded-lg object-cover border border-white/15 shadow-sm flex-shrink-0"
                          />
                          <div className="min-w-0 space-y-0.5">
                            <div className="text-white text-xs font-medium truncate max-w-[170px] sm:max-w-[220px]">
                              {selectedFile?.name || 'Selected Image'}
                            </div>
                            <div className="text-[#70D100] text-[10px] font-mono">
                              Photo attached
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={handleRemoveImagePreview}
                          className="p-1.5 rounded-full bg-white/10 hover:bg-red-500/20 text-white/60 hover:text-red-400 transition-colors cursor-pointer"
                          title="Remove photo"
                          aria-label="Remove photo"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <line x1="18" y1="6" x2="6" y2="18" />
                            <line x1="6" y1="6" x2="18" y2="18" />
                          </svg>
                        </button>
                      </div>
                    )}

                    {Array.from(inputText).length >= 1600 && (() => {
                      const maxLen = selectedFile ? 1750 : 2000;
                      const currentLen = Array.from(inputText.trim()).length;
                      const isOver = currentLen > maxLen;
                      const isAtLimit = currentLen === maxLen;
                      return (
                        <div className={`mb-1.5 px-2 flex items-center justify-between text-[11px] font-mono ${isOver ? 'text-red-400 font-semibold' : isAtLimit ? 'text-[#70D100] font-medium' : 'text-white/50'}`}>
                          <span>
                            {isOver
                              ? `Message too long (max ${maxLen.toLocaleString('en-IN')} chars)`
                              : isAtLimit
                                ? 'Character limit reached'
                                : 'Approaching character limit'}
                          </span>
                          <span>{currentLen.toLocaleString('en-IN')} / {maxLen.toLocaleString('en-IN')}</span>
                        </div>
                      );
                    })()}

                    <div className="flex items-center gap-2 sm:gap-2.5">
                      {/* Hidden File Input */}
                      <input
                        type="file"
                        ref={fileInputRef}
                        onChange={handleFileSelect}
                        accept="image/jpeg,image/png,image/webp,image/jpg"
                        className="hidden"
                      />

                      {/* "+" Action Menu (Attach photo / Arrange meetup) */}
                      <div className="relative flex-shrink-0">
                        <button
                          type="button"
                          onClick={() => setShowAttachMenu((v) => !v)}
                          disabled={uploadingImage}
                          className={`w-9 h-9 sm:w-10 sm:h-10 rounded-full border transition-all cursor-pointer flex items-center justify-center ${selectedFile || imagePreviewUrl || showAttachMenu
                            ? 'bg-[#70D100]/20 text-[#70D100] border-[#70D100]/60 shadow-sm'
                            : 'bg-[#171914] text-white/75 hover:text-white border-white/20 hover:border-white/40'
                            }`}
                          title="Add photo or arrange meetup"
                          aria-label="More chat actions"
                          aria-expanded={showAttachMenu}
                        >
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                            <line x1="12" y1="5" x2="12" y2="19" />
                            <line x1="5" y1="12" x2="19" y2="12" />
                          </svg>
                        </button>

                        {showAttachMenu && (
                          <>
                            <div
                              className="fixed inset-0 z-30"
                              onClick={() => setShowAttachMenu(false)}
                              aria-hidden="true"
                            />
                            <div className="absolute bottom-full left-0 mb-2 w-44 rounded-xl bg-[#171914] border border-white/15 shadow-2xl py-1 z-40 text-xs animate-fadeIn">
                              <button
                                type="button"
                                onClick={() => {
                                  setShowAttachMenu(false);
                                  fileInputRef.current?.click();
                                }}
                                className="w-full px-3.5 py-2 text-left text-white/90 hover:bg-white/10 hover:text-[#70D100] flex items-center gap-2 cursor-pointer"
                              >
                                <span>📷</span>
                                <span>Attach photo</span>
                              </button>
                              {!(convProduct?.status === 'sold' || convProduct?.status === 'archived' || currentConv?.status === 'sold' || currentConv?.status === 'archived' || convProduct?.isDeleted || currentConv?.status === 'deleted') && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setShowAttachMenu(false);
                                    const activeStatus = String(activeMeetup?.status || '').toLowerCase();
                                    if (activeMeetup && (activeStatus === 'pending' || activeStatus === 'proposed' || activeStatus === 'confirmed')) {
                                      requestAnimationFrame(() => {
                                        scrollContainerToElement(meetupCardRef.current, 'center', 'smooth');
                                      });
                                      showToast('Respond to or cancel the current meetup first.');
                                      return;
                                    }
                                    setIsMeetupModalOpen(true);
                                  }}
                                  className="w-full px-3.5 py-2 text-left text-white/90 hover:bg-white/10 hover:text-[#70D100] flex items-center gap-2 cursor-pointer"
                                >
                                  <span>📍</span>
                                  <span>Arrange meetup</span>
                                </button>
                              )}
                            </div>
                          </>
                        )}
                      </div>

                      {/* Multi-line Text Composer (preserves pasted newlines & Shift+Enter) */}
                      <textarea
                        rows={1}
                        value={inputText}
                        onChange={handleInputChange}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleSend(e);
                          }
                        }}
                        onFocus={() => {
                          setTimeout(() => {
                            if (!userScrolledRef.current) {
                              scrollToBottom('smooth');
                            }
                          }, 250);
                        }}
                        placeholder={uploadingImage ? 'Sending photo...' : 'Type a message...'}
                        disabled={uploadingImage}
                        className="flex-1 min-w-0 bg-[#171914] border border-white/20 rounded-[24px] px-3.5 sm:px-5 py-2.5 sm:py-3 text-sm sm:text-base text-white placeholder:text-white/40 placeholder:whitespace-nowrap outline-none focus:border-[#70D100] resize-none overflow-y-auto no-scrollbar max-h-28 leading-snug"
                      />

                      {/* Send Button */}
                      <button
                        type="submit"
                        disabled={
                          uploadingImage ||
                          (!inputText.replace(/[\u200B-\u200D\uFEFF\u2060]/g, '').trim() && !selectedFile) ||
                          Array.from(inputText.trim()).length > (selectedFile ? 1750 : 2000)
                        }
                        className="w-11 h-11 rounded-full bg-[#70D100] text-black font-bold flex items-center justify-center hover:bg-[#70D100]/90 hover:scale-105 active:scale-95 transition-all cursor-pointer shadow-md flex-shrink-0 disabled:opacity-40 disabled:hover:scale-100 group"
                        aria-label="Send message"
                      >
                        {uploadingImage ? (
                          <div className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin" />
                        ) : (
                          <svg
                            width="18"
                            height="18"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="text-black transform -rotate-12 translate-x-0.5 group-hover:scale-110 transition-transform"
                          >
                            <path d="M22 2L11 13" />
                            <path d="M22 2L15 22L11 13L2 9L22 2Z" />
                          </svg>
                        )}
                      </button>
                    </div>
                  </form>
                )}

              </div>

            ) : (

              /* CONVERSATIONS LIST VIEW WITH ROLE CATEGORIZATION TABS */
              <div className="flex-1 flex flex-col min-h-0 bg-[#0f110d]">

                {/* ROLE FILTER TAB BAR - Show ALL, MY ITEMS, SELLERS only if user has listed items; otherwise just show chats */}
                {hasListedItems ? (
                  <div className="p-2.5 bg-black/70 border-b border-white/10 flex items-center justify-around gap-1 flex-shrink-0">
                    <button
                      onClick={() => {
                        setActiveRoleFilter('all');
                        setSelectedItemFilter('all');
                      }}
                      className={`flex-1 py-2 rounded-full text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1 ${activeRoleFilter === 'all'
                        ? 'bg-[#70D100] text-black shadow-md font-bold'
                        : 'text-white/70 hover:text-white hover:bg-white/10'
                        }`}
                    >
                      <span>ALL</span>
                      <span className="text-[10px] opacity-80 font-mono">({countAll})</span>
                    </button>

                    <button
                      onClick={() => {
                        setActiveRoleFilter('selling');
                        setSelectedItemFilter('all');
                      }}
                      className={`flex-1 py-2 rounded-full text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1 ${activeRoleFilter === 'selling'
                        ? 'bg-[#70D100] text-black shadow-md font-bold'
                        : 'text-white/70 hover:text-white hover:bg-white/10'
                        }`}
                    >
                      <span>MY ITEMS</span>
                      <span className="text-[10px] opacity-80 font-mono">({countSelling})</span>
                    </button>

                    <button
                      onClick={() => {
                        setActiveRoleFilter('buying');
                        setSelectedItemFilter('all');
                      }}
                      className={`flex-1 py-2 rounded-full text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1 ${activeRoleFilter === 'buying'
                        ? 'bg-[#70D100] text-black shadow-md font-bold'
                        : 'text-white/70 hover:text-white hover:bg-white/10'
                        }`}
                    >
                      <span>SELLERS</span>
                      <span className="text-[10px] opacity-80 font-mono">({countBuying})</span>
                    </button>

                    {countSpam > 0 && (
                      <button
                        onClick={() => {
                          setActiveRoleFilter('spam');
                          setSelectedItemFilter('all');
                        }}
                        className={`flex-1 py-2 rounded-full text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1 ${activeRoleFilter === 'spam'
                          ? 'bg-amber-400 text-black shadow-md font-bold'
                          : 'text-amber-400 hover:text-amber-300 hover:bg-amber-500/10'
                          }`}
                        title="View spam conversations"
                      >
                        <span>SPAM</span>
                        <span className="text-[10px] opacity-80 font-mono">({countSpam})</span>
                      </button>
                    )}
                  </div>
                ) : countSpam > 0 ? (
                  <div className="p-2.5 bg-black/70 border-b border-white/10 flex items-center justify-around gap-1 flex-shrink-0">
                    <button
                      onClick={() => {
                        setActiveRoleFilter('all');
                        setSelectedItemFilter('all');
                      }}
                      className={`flex-1 py-2 rounded-full text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1 ${activeRoleFilter !== 'spam'
                        ? 'bg-[#70D100] text-black shadow-md font-bold'
                        : 'text-white/70 hover:text-white hover:bg-white/10'
                        }`}
                    >
                      <span>CHATS</span>
                      <span className="text-[10px] opacity-80 font-mono">({countAll})</span>
                    </button>
                    <button
                      onClick={() => {
                        setActiveRoleFilter('spam');
                        setSelectedItemFilter('all');
                      }}
                      className={`flex-1 py-2 rounded-full text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1 ${activeRoleFilter === 'spam'
                        ? 'bg-amber-400 text-black shadow-md font-bold'
                        : 'text-amber-400 hover:text-amber-300 hover:bg-amber-500/10'
                        }`}
                    >
                      <span>SPAM</span>
                      <span className="text-[10px] opacity-80 font-mono">({countSpam})</span>
                    </button>
                  </div>
                ) : null}

                {/* SELLER ITEM SELECTION VIEW OR CONVERSATIONS LIST */}
                {activeRoleFilter === 'selling' && (selectedItemFilter === 'all' || !selectedItemFilter) ? (
                  /* CHATS BY ITEM SELECTION LIST */
                  <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 space-y-3 no-scrollbar">
                    {/* Items List */}
                    {myListedItemsList.length > 0 ? (
                      <div className="space-y-2.5">
                        {/* View All Inquiries shortcut */}
                        {countSelling > 0 && (
                          <button
                            type="button"
                            onClick={() => setSelectedItemFilter('show_all_selling')}
                            className="w-full py-2 px-3.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white/80 hover:text-white text-xs font-mono flex items-center justify-between transition-all cursor-pointer mb-2"
                          >
                            <span>View All Selling Inquiries</span>
                            <span className="text-[#70D100] font-bold">({countSelling}) →</span>
                          </button>
                        )}
                        {myListedItemsList.map((item) => {
                          const itemKey = item.id || item.slug;
                          const chatCount = getConvCountForItem(item);
                          const unreadCount = getUnreadCountForItem(item);
                          const isItemDeleted = Boolean(
                            item.status === 'deleted' ||
                            item.isDeleted ||
                            (item.id && String(item.id).startsWith('deleted-')) ||
                            (() => {
                              const k = String(item.id || item.slug || '').toLowerCase();
                              if (!k) return false;
                              const delIds = getDeletedListingIds();
                              if (delIds.has(k) || (item.slug && delIds.has(String(item.slug).toLowerCase())) || (item.id && delIds.has(String(item.id).toLowerCase()))) {
                                return true;
                              }
                              const related = conversations.filter(
                                (c) => c && c.productId && (String(c.productId).toLowerCase() === k || (item.slug && String(c.productId).toLowerCase() === String(item.slug).toLowerCase()))
                              );
                              return related.length > 0 && related.some((c) => c.isItemDeleted || c.itemDeleted || c.status === 'deleted' || c.status === 'hidden');
                            })()
                          );
                          const itemImgCandidates = isItemDeleted ? ['/images/placeholder.svg'] : getChatItemImageCandidates(item);
                          const isItemSoldExpired = !isItemDeleted && (item.status === 'sold' || item.status === 'archived') && (
                            itemImgCandidates.length <= 1 ||
                            item.status === 'archived' ||
                            (item.sold_at && (Date.now() - new Date(item.sold_at).getTime() > 7 * 24 * 60 * 60 * 1000))
                          );

                          return (
                            <div
                              key={itemKey}
                              onClick={() => setSelectedItemFilter(itemKey)}
                              className="p-3 sm:p-3.5 bg-[#171914] hover:bg-white/10 border border-white/10 hover:border-[#70D100]/60 rounded-2xl flex items-center justify-between gap-3 transition-all cursor-pointer group shadow-sm"
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                {isItemDeleted ? (
                                  <div className="w-12 h-12 rounded-xl bg-red-500/15 border border-red-500/30 flex items-center justify-center flex-shrink-0 text-red-400 shadow-md">
                                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                      <path d="M3 6h18" />
                                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                                      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                                      <line x1="10" y1="11" x2="10" y2="17" />
                                      <line x1="14" y1="11" x2="14" y2="17" />
                                    </svg>
                                  </div>
                                ) : isItemSoldExpired ? (
                                  <div className="w-12 h-12 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center flex-shrink-0 text-amber-400 shadow-md">
                                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                      <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
                                      <line x1="7" y1="7" x2="7.01" y2="7" />
                                    </svg>
                                  </div>
                                ) : (
                                  <img
                                    key={`${itemKey}-${itemImgCandidates[0]}`}
                                    src={itemImgCandidates[0]}
                                    alt={item.title}
                                    onError={(e) => {
                                      const el = e.currentTarget;
                                      const nextIdx = Number(el.dataset.fallbackIdx || '0') + 1;
                                      if (nextIdx < itemImgCandidates.length) {
                                        el.dataset.fallbackIdx = String(nextIdx);
                                        el.src = itemImgCandidates[nextIdx];
                                      } else {
                                        el.onerror = null;
                                        el.src = '/images/placeholder.svg';
                                      }
                                    }}
                                    className="w-12 h-12 rounded-xl object-cover border border-white/15 shadow-md flex-shrink-0 bg-[#12140f]"
                                  />
                                )}
                                <div className="min-w-0 space-y-0.5">
                                  <h5 className="font-medium text-xs sm:text-sm text-white group-hover:text-[#70D100] transition-colors truncate max-w-[160px] sm:max-w-[190px]">
                                    {item.title}
                                  </h5>
                                  {isItemDeleted ? (
                                    <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-red-400 bg-red-500/15 border border-red-500/30 px-2 py-0.5 rounded-full inline-block">
                                      Deleted
                                    </span>
                                  ) : (item.status === 'sold' || item.status === 'archived') ? (
                                    <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-amber-400 bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 rounded-full inline-block">
                                      Sold Out
                                    </span>
                                  ) : (
                                    <div className="font-unica text-sm text-[#70D100]">
                                      ₹{Number(item.price || 0).toLocaleString('en-IN')}
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center gap-2 flex-shrink-0">
                                {unreadCount > 0 && (
                                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono font-bold bg-[#70D100]/15 text-[#70D100] border border-[#70D100]/30">
                                    <span className="w-1.5 h-1.5 rounded-full bg-[#70D100]" />
                                    <span>{unreadCount} {unreadCount === 1 ? 'chat' : 'chats'}</span>
                                  </span>
                                )}
                                <span className="text-white/40 group-hover:text-white group-hover:translate-x-1 transition-all text-sm font-bold">
                                  →
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : countSelling > 0 ? (
                      <div className="text-center py-10 px-6 text-white/70 space-y-3 bg-[#171914] rounded-2xl border border-white/10 my-4">
                        <div className="font-unica text-xl text-white uppercase tracking-wider">
                          SELLER CHATS
                        </div>
                        <p className="text-xs text-white/50 max-w-xs mx-auto leading-relaxed">
                          You have {countSelling} {countSelling === 1 ? 'conversation' : 'conversations'} from past or deleted listings.
                        </p>
                        <button
                          type="button"
                          onClick={() => setSelectedItemFilter('show_all_selling')}
                          className="px-5 py-2.5 bg-[#70D100] text-black font-bold text-xs uppercase tracking-wider rounded-full hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-md inline-block"
                        >
                          View Inquiries ({countSelling})
                        </button>
                      </div>
                    ) : (
                      <div className="text-center py-12 px-6 text-white/70 space-y-3 bg-[#171914] rounded-2xl border border-white/10 my-4">
                        <div className="w-12 h-12 rounded-full bg-[#70D100]/10 border border-[#70D100]/30 text-[#70D100] flex items-center justify-center mx-auto">
                          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <line x1="16.5" y1="9.4" x2="7.5" y2="4.21" />
                            <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                            <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
                            <line x1="12" y1="22.08" x2="12" y2="12" />
                          </svg>
                        </div>
                        <div className="font-unica text-xl text-white uppercase tracking-wider">
                          NO LISTINGS YET
                        </div>
                        <p className="text-xs text-white/50 max-w-xs mx-auto leading-relaxed">
                          Items you post on the marketplace will appear here so you can view buyer chats per item.
                        </p>
                        <button
                          onClick={() => {
                            handleClose();
                            afterChatHistorySettles(() => handleNav('/publish'));
                          }}
                          className="px-5 py-2.5 bg-[#70D100] text-black font-bold text-xs uppercase tracking-wider rounded-full hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-md inline-block"
                        >
                          + Publish an Item
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  /* CONVERSATION ITEMS FEED */
                  <div className="flex-1 flex flex-col min-h-0">
                    {/* Back to Items Bar when an item is selected in MY ITEMS tab */}
                    {activeRoleFilter === 'selling' && selectedItemFilter && selectedItemFilter !== 'all' && (
                      <div className="relative px-4 py-2.5 bg-[#171914] border-b border-white/10 flex items-center justify-between text-xs flex-shrink-0">
                        <button
                          onClick={() => {
                            if (window.location.hash === '#chat-item') {
                              isNavigatingRef.current = true;
                              navigatingUntilRef.current = Date.now() + 250;
                              window.history.back();
                            }
                            setSelectedItemFilter('all');
                          }}
                          className="text-xs text-[#70D100] hover:text-[#70D100]/80 font-mono font-bold flex items-center gap-1.5 transition-colors cursor-pointer z-10 flex-shrink-0"
                        >
                          <span>←</span>
                          <span>Back</span>
                        </button>
                        <div className="absolute left-1/2 -translate-x-1/2 text-center text-base sm:text-lg font-extrabold tracking-wide text-[#70D100] font-mono truncate max-w-[55%] sm:max-w-[65%]">
                          {selectedItemFilter === 'show_all_selling'
                            ? 'All Item Chats'
                            : ((products || []).find((p) => String(p.id) === String(selectedItemFilter) || (p.slug && String(p.slug) === String(selectedItemFilter)))?.title ||
                              (myListedItemsList || []).find((item) => String(item.id) === String(selectedItemFilter) || String(item.slug) === String(selectedItemFilter))?.title ||
                              activeChatProduct?.title || 'Item Chats')}
                        </div>
                        <div className="w-10 flex-shrink-0 pointer-events-none" />
                      </div>
                    )}

                    {pullDistance > 0 && (
                      <div
                        style={{ height: `${pullDistance}px` }}
                        className="flex items-center justify-center overflow-hidden transition-all duration-75 text-xs text-[#70D100] font-mono font-bold flex-shrink-0"
                      >
                        <div className="flex items-center gap-1.5 bg-black/80 px-3 py-1 rounded-full border border-[#70D100]/40 shadow-lg">
                          <svg
                            width="13"
                            height="13"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className={`transition-transform duration-200 ${pullDistance >= 50 ? 'rotate-180 text-[#70D100]' : 'text-white/60'}`}
                          >
                            <path d="M12 5v14M19 12l-7 7-7-7" />
                          </svg>
                          <span className="text-[10px] uppercase tracking-wider">
                            {pullDistance >= 50 ? 'Release to reload' : 'Pull to reload'}
                          </span>
                        </div>
                      </div>
                    )}

                    <div
                      onTouchStart={handleTouchStart}
                      onTouchMove={handleTouchMove}
                      onTouchEnd={handleTouchEnd}
                      className="flex-1 min-h-0 overflow-y-auto overscroll-contain divide-y divide-white/10 no-scrollbar"
                    >
                      {/* PERMANENT SPAM FOLDER BANNER */}
                      {activeRoleFilter === 'spam' && (
                        <div className="p-3 m-3 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-200 text-xs flex items-center gap-2.5 shadow-sm">
                          <span className="text-base flex-shrink-0">⚠️</span>
                          <span>Chats marked as spam are permanently isolated here. Notifications are muted until you restore them.</span>
                        </div>
                      )}

                      {sortedConversations.length > 0 ? (
                        sortedConversations.map((conv) => {
                          const isPinned = (pinnedConvIds || []).includes(conv.id);
                          const cid = String(conv.id);
                          const isCurrentlyActive = isChatDrawerOpen && String(currentConvId) === cid;

                          const unsentIds = chatService.getUnsentMessageIds();
                          const validMsgs = (conv.messages || []).filter(
                            (m) => m && !unsentIds.has(String(m.id)) && (!m.clientMsgId || !unsentIds.has(String(m.clientMsgId))) && m.text !== '[UNSENT]' && !m.text?.startsWith?.('[UNSENT]')
                          );
                          const sortedMsgs = [...validMsgs].sort(
                            (a, b) => getMsgTimeMs(a) - getMsgTimeMs(b)
                          );
                          const lastMsg = sortedMsgs.length > 0 ? sortedMsgs[sortedMsgs.length - 1] : null;
                          const convLastTime = conv.lastMessageAt ? new Date(conv.lastMessageAt).getTime() : 0;
                          const lastMsgTime = lastMsg ? getMsgTimeMs(lastMsg) : 0;
                          const hasNewerConvMessage = Boolean(conv.lastMessage && convLastTime > (lastMsgTime + 1000));

                          // Deduplicate unread notifications for this conversation
                          const seenNotifKeys = new Set();
                          let uniqueNotifsCount = 0;
                          (notifications || [])
                            .filter((n) => {
                              if (n.read) return false;
                              if (n.type && n.type !== 'chat' && n.type !== 'message') return false;
                              if (String(n.conversationId || n.conversation_id) !== cid) return false;
                              if (currentUser?.id && String(n.sender_id || n.senderId || '') === String(currentUser.id)) return false;
                              if (n.messageId && (unsentIds?.has(String(n.messageId)) || chatService?.isMessageUnsent?.(n.messageId))) return false;
                              if (n.id && (unsentIds?.has(String(n.id)) || chatService?.isMessageUnsent?.(n.id))) return false;
                              if (Array.isArray(conv.messages) && conv.messages.length > 0 && validMsgs.length === 0) return false;
                              if (sortedMsgs.length > 0 && !sortedMsgs.some((m) => !m.read && !checkIsMe(m))) return false;
                              if (!conv.unread && Number(conv.unreadCount || 0) === 0 && sortedMsgs.length === 0) return false;
                              return true;
                            })
                            .forEach((n) => {
                              const key = n.messageId ? String(n.messageId) : (n.body ? `${String(n.body).trim()}_${Math.floor(new Date(n.created_at || n.createdAt || 0).getTime() / 15000)}` : String(n.id));
                              if (!seenNotifKeys.has(key)) {
                                seenNotifKeys.add(key);
                                uniqueNotifsCount++;
                              }
                            });

                          // Deduplicate unread messages by message ID and by sender+content+time
                          const seenMsgKeys = new Set();
                          const unreadMsgs = sortedMsgs.filter((m) => {
                            if (m.read || m.sender === 'me' || (currentUser?.id && String(m.sender_id) === String(currentUser.id))) {
                              return false;
                            }
                            if (!m.imageUrl && typeof m.text === 'string' && m.text.startsWith('📍 Previous meetup proposal:')) {
                              return false;
                            }
                            const mTime = getMsgTimeMs(m);
                            const mId = m.id ? String(m.id) : null;
                            const contentKey = `${m.sender_id || m.sender}_${String(m.text || '').trim()}_${Math.floor(mTime / 15000)}`;
                            if (mId && seenMsgKeys.has(mId)) return false;
                            if (!mId && contentKey && seenMsgKeys.has(contentKey)) return false;
                            if (mId) seenMsgKeys.add(mId);
                            else seenMsgKeys.add(contentKey);
                            return true;
                          });

                          const localUnreadCount = unreadMsgs.length;
                          const serverUnreadCount = Number(conv.unreadCount || 0);
                          const hasUnread = !isCurrentlyActive && (localUnreadCount > 0 || serverUnreadCount > 0 || uniqueNotifsCount > 0 || Boolean(conv.unread));

                          let isUnread = false;
                          let unreadCount = 0;

                          if (hasUnread) {
                            unreadCount = Math.max(localUnreadCount, serverUnreadCount);
                            if (unreadCount === 0 && uniqueNotifsCount > 0) {
                              unreadCount = uniqueNotifsCount;
                            }
                            if (unreadCount === 0 && Boolean(conv.unread)) {
                              unreadCount = 1;
                            }
                            isUnread = unreadCount > 0;
                          }

                          // Check if last message was sent by me (ONLY applicable when conversation is NOT unread)
                          let isFromMe = false;
                          if (!isUnread) {
                            const rawSnippetCheck = String(conv.lastMessage || '').trim();
                            if (rawSnippetCheck.startsWith('You: ')) {
                              isFromMe = true;
                            } else if (lastMsg) {
                              isFromMe = lastMsg.sender === 'me' || (currentUser?.id && String(lastMsg.sender_id) === String(currentUser.id));
                            } else if (conv.lastSenderId && currentUser?.id && String(conv.lastSenderId) === String(currentUser.id)) {
                              isFromMe = true;
                            }
                          }

                          let isPhotoMsg = false;
                          let rawSnippet = '';
                          if (hasNewerConvMessage || !lastMsg) {
                            const rawLast = String(conv.lastMessage || '').trim();
                            if (rawLast.includes('[IMAGE:')) {
                              isPhotoMsg = true;
                              rawSnippet = 'Photo';
                            } else if (rawLast.includes('📷 Photo') || rawLast.startsWith('Photo')) {
                              isPhotoMsg = true;
                              rawSnippet = 'Photo';
                            } else {
                              rawSnippet = rawLast.replace(/\s+/g, ' ').trim();
                            }
                          } else {
                            const parsed = chatService.parseMessageContent(lastMsg.text);
                            if (parsed.imageUrl || lastMsg.imageUrl) {
                              isPhotoMsg = true;
                              rawSnippet = 'Photo';
                            } else {
                              rawSnippet = (lastMsg.text || '').replace(/\s+/g, ' ').trim();
                            }
                          }
                          if (rawSnippet === '[UNSENT]' || rawSnippet.startsWith('[UNSENT]')) {
                            rawSnippet = '';
                          }

                          return (
                            <div
                              key={conv.id}
                              role="button"
                              tabIndex={0}
                              onClick={() => handleOpenConversation(conv)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  handleOpenConversation(conv);
                                }
                              }}
                              className={`p-4 sm:p-5 flex items-center gap-4 hover:bg-[#171914] transition-colors cursor-pointer group relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#70D100] ${isPinned ? 'bg-[#70D100]/5 border-l-2 border-[#70D100]' : ''
                                }`}
                            >
                              {/* Dual-Avatar: 48x48 rounded-square listing thumbnail + 18x18 circular user avatar */}
                              {(() => {
                                const isSellingConv = isListerOfConv(conv);
                                const isFreshInquiry = checkIsFreshInquiry(conv, sortedMsgs, isUnread);
                                const myId = currentUser?.id ? String(currentUser.id).trim().toLowerCase() : null;
                                const isConfirmedSeller = myId && conv.sellerId && String(conv.sellerId).trim().toLowerCase() === myId;
                                const isConfirmedBuyer = myId && conv.buyerId && String(conv.buyerId).trim().toLowerCase() === myId;
                                const effectivelySelling = isConfirmedSeller ? true : (isConfirmedBuyer ? false : isSellingConv);

                                const cardOtherName = effectivelySelling
                                  ? (conv.buyerName || conv.buyer?.full_name || (conv.sellerName && conv.sellerName !== currentUser?.name ? conv.sellerName : 'Buyer'))
                                  : (conv.sellerName || conv.seller?.full_name || (conv.buyerName && conv.buyerName !== currentUser?.name ? conv.buyerName : 'Seller'));
                                const rawCardAvatar = effectivelySelling
                                  ? (conv.buyerAvatar || conv.buyer?.avatar_url || (conv.sellerAvatar && conv.sellerAvatar !== currentUser?.avatar ? conv.sellerAvatar : null))
                                  : (conv.sellerAvatar || conv.seller?.avatar_url || (conv.buyerAvatar && conv.buyerAvatar !== currentUser?.avatar ? conv.buyerAvatar : null));
                                const cardOtherAvatar = sanitizeAvatar(rawCardAvatar);

                                const convProduct = (products || []).find((pr) => pr && (String(pr.id) === String(conv.productId) || (pr.slug && String(pr.slug) === String(conv.productId))));
                                const isRelistedAvailable = Boolean(
                                  convProduct &&
                                  (convProduct.status === 'available' || convProduct.status === 'sold') &&
                                  !convProduct.isDeleted &&
                                  convProduct.status !== 'deleted' &&
                                  convProduct.status !== 'hidden'
                                );
                                const isListingDeleted = !isRelistedAvailable && (
                                  conv.isItemDeleted ||
                                  conv.itemDeleted ||
                                  conv.status === 'deleted' ||
                                  conv.status === 'hidden' ||
                                  (() => {
                                    if (!conv.productId) return false;
                                    const k = String(conv.productId).toLowerCase();
                                    if (getDeletedListingIds().has(k)) return true;
                                    if (convProduct) return Boolean(convProduct.status === 'deleted' || convProduct.status === 'hidden' || convProduct.isDeleted);
                                    return false;
                                  })()
                                );
                                const listingImgCandidates = isListingDeleted
                                  ? []
                                  : getChatItemImageCandidates(convProduct, conv).filter((u) => u && !u.includes('placeholder'));
                                const primaryListingImg = listingImgCandidates[0] || null;
                                const cardInitial = String(cardOtherName || 'U').trim().charAt(0).toUpperCase() || 'U';

                                return (
                                  <>
                                    <div className="relative w-12 h-12 flex-shrink-0">
                                      {isListingDeleted ? (
                                        <div
                                          title="Listing deleted"
                                          className={`w-12 h-12 rounded-xl bg-amber-500/10 border flex items-center justify-center text-amber-400/90 transition-all ${isUnread
                                            ? 'border-[#70D100] ring-2 ring-[#70D100]/40 shadow-[0_0_14px_rgba(112,209,0,0.35)]'
                                            : 'border-amber-500/30'
                                            }`}
                                        >
                                          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
                                            <path d="m3.3 7 8.7 5 8.7-5" />
                                            <path d="M12 22V12" />
                                          </svg>
                                        </div>
                                      ) : (
                                        <>
                                          {primaryListingImg ? (
                                            <img
                                              src={primaryListingImg}
                                              alt={convProduct?.title || conv.productTitle || 'Listing'}
                                              data-img-idx="0"
                                              onError={(e) => {
                                                const idx = Number(e.target.dataset.imgIdx || 0) + 1;
                                                if (idx < listingImgCandidates.length) {
                                                  e.target.dataset.imgIdx = String(idx);
                                                  e.target.src = listingImgCandidates[idx];
                                                } else {
                                                  e.target.style.display = 'none';
                                                  if (e.target.nextElementSibling) e.target.nextElementSibling.style.display = 'flex';
                                                }
                                              }}
                                              className={`w-12 h-12 rounded-xl object-cover border transition-all ${isUnread
                                                ? 'border-[#70D100] ring-2 ring-[#70D100]/40 shadow-[0_0_14px_rgba(112,209,0,0.35)]'
                                                : 'border-white/15 group-hover:border-[#70D100]/50'
                                                }`}
                                            />
                                          ) : null}
                                          <div
                                            style={{ display: primaryListingImg ? 'none' : 'flex' }}
                                            className={`w-12 h-12 rounded-xl bg-[#1a1d17] border items-center justify-center text-white/35 transition-all ${isUnread
                                              ? 'border-[#70D100] ring-2 ring-[#70D100]/40 shadow-[0_0_14px_rgba(112,209,0,0.35)]'
                                              : 'border-white/15 group-hover:border-[#70D100]/50'
                                              }`}
                                          >
                                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                              <rect x="3" y="3" width="18" height="18" rx="3" />
                                              <circle cx="9" cy="9" r="2" />
                                              <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
                                            </svg>
                                          </div>
                                        </>
                                      )}

                                      {/* 18x18 circular user profile avatar overlay */}
                                      <div className="absolute -bottom-0.5 -right-0.5 w-[18px] h-[18px] rounded-full overflow-hidden border-2 border-[#0f110d] bg-[#1a1d17] shadow-sm flex items-center justify-center">
                                        {cardOtherAvatar ? (
                                          <img
                                            src={getOptimizedImageUrl(cardOtherAvatar)}
                                            alt={cardOtherName}
                                            onError={(e) => {
                                              e.target.style.display = 'none';
                                              if (e.target.nextElementSibling) e.target.nextElementSibling.style.display = 'flex';
                                            }}
                                            className="w-full h-full object-cover"
                                          />
                                        ) : null}
                                        <div
                                          style={{ display: cardOtherAvatar ? 'none' : 'flex' }}
                                          className="w-full h-full items-center justify-center font-unica text-[9px] font-bold uppercase bg-[#70D100] text-black leading-none"
                                        >
                                          {cardInitial}
                                        </div>
                                      </div>
                                    </div>

                                    {/* Info & Last Snippet */}
                                    <div className="flex-1 min-w-0 space-y-1">
                                      <div className="flex items-center justify-between">
                                        <div className="flex items-center gap-1.5 min-w-0 pr-1">
                                          <span className={`text-base truncate transition-colors ${isUnread ? 'font-black text-white' : 'font-bold text-white/90 group-hover:text-[#70D100]'}`}>
                                            {cardOtherName}
                                          </span>
                                          {effectivelySelling && (
                                            <span className="inline-flex items-center gap-1 text-[9px] font-extrabold font-mono px-2 py-0.5 rounded-full bg-[#70D100]/20 text-[#70D100] border border-[#70D100]/40 uppercase tracking-wider flex-shrink-0 shadow-xs">
                                              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
                                                <line x1="3" y1="6" x2="21" y2="6" />
                                                <path d="M16 10a4 4 0 0 1-8 0" />
                                              </svg>
                                              BUYER
                                            </span>
                                          )}
                                          {isFreshInquiry && (
                                            <span className="inline-flex items-center text-[9px] font-extrabold font-mono px-2 py-0.5 rounded-full bg-[#70D100] text-black uppercase tracking-wider flex-shrink-0 shadow-[0_0_10px_rgba(112,209,0,0.45)]">
                                              NEW
                                            </span>
                                          )}
                                          {isPinned && (
                                            <span className="inline-flex items-center gap-1 text-[9px] font-bold font-mono px-1.5 py-0.5 rounded bg-[#70D100]/20 text-[#70D100] border border-[#70D100]/40 flex-shrink-0 uppercase">
                                              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                <line x1="12" y1="17" x2="12" y2="22" />
                                                <path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a1 1 0 0 0 0-2H8a1 1 0 0 0 0 2h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" />
                                              </svg>
                                              PINNED
                                            </span>
                                          )}
                                        </div>

                                        <div className="flex items-center gap-1.5 flex-shrink-0">
                                          <span className={`text-xs font-mono ${isUnread ? 'text-[#70D100] font-bold' : 'text-white/50'}`}>
                                            {formatInboxTime(
                                              conv.lastMessageAt ||
                                              conv.last_message_at ||
                                              conv.created_at ||
                                              (conv.messages?.[conv.messages.length - 1]?.createdAt) ||
                                              (conv.messages?.[conv.messages.length - 1]?.created_at) ||
                                              conv.lastTime,
                                              conv.messages
                                            )}
                                          </span>
                                          {isUnread && unreadCount > 0 && (
                                            <span className="min-w-[18px] h-4.5 px-1.5 flex items-center justify-center text-[10px] font-bold font-mono text-black bg-[#70D100] rounded-full shadow-[0_0_10px_rgba(112,209,0,0.5)]">
                                              {unreadCount}
                                            </span>
                                          )}
                                          <button
                                            type="button"
                                            onClick={(e) => togglePinConv(conv.id, e)}
                                            onKeyDown={(e) => e.stopPropagation()}
                                            className={`p-1.5 rounded-full transition-all cursor-pointer text-xs flex items-center justify-center ${isPinned
                                              ? 'bg-[#70D100]/20 text-[#70D100] border border-[#70D100]/40 shadow-sm'
                                              : 'text-white/30 hover:text-white hover:bg-white/10'
                                              }`}
                                            title={isPinned ? 'Unpin chat' : 'Pin chat to top'}
                                            aria-label={isPinned ? 'Unpin conversation' : 'Pin conversation'}
                                          >
                                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                                              <line x1="12" y1="17" x2="12" y2="22" />
                                              <path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a1 1 0 0 0 0-2H8a1 1 0 0 0 0 2h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" />
                                            </svg>
                                          </button>
                                        </div>
                                      </div>

                                      {(() => {
                                        const p = (products || []).find((pr) => pr && (String(pr.id) === String(conv.productId) || (pr.slug && String(pr.slug) === String(conv.productId))));
                                        const isRelistedAvailable = Boolean(
                                          p &&
                                          (p.status === 'available' || p.status === 'sold') &&
                                          !p.isDeleted &&
                                          p.status !== 'deleted' &&
                                          p.status !== 'hidden'
                                        );
                                        const isDeleted = !isRelistedAvailable && (conv.isItemDeleted || conv.itemDeleted || conv.status === 'deleted' || conv.status === 'hidden' || (() => {
                                          if (!conv.productId) return false;
                                          const k = String(conv.productId).toLowerCase();
                                          if (getDeletedListingIds().has(k)) return true;
                                          if (p) return Boolean(p.status === 'deleted' || p.status === 'hidden' || p.isDeleted);
                                          return false;
                                        })());

                                        if (isDeleted) {
                                          return (
                                            <div className="text-xs font-mono text-red-400/90 truncate font-medium pr-3 tracking-tight flex items-center gap-1.5">
                                              <span className="w-1.5 h-1.5 rounded-full bg-red-400 flex-shrink-0"></span>
                                              Item has been deleted
                                            </div>
                                          );
                                        }

                                        return (
                                          <div className="text-xs font-mono text-[#70D100] truncate font-medium pr-3 tracking-tight flex items-center gap-2">
                                            <span className="truncate">{p?.title || conv.productTitle}</span>
                                          </div>
                                        );
                                      })()}

                                      <p className={`text-xs truncate pr-3 break-all [overflow-wrap:anywhere] leading-snug flex items-center gap-1.5 ${isUnread ? 'font-medium text-white' : 'font-normal text-white/55 group-hover:text-white/75'} transition-colors`}>
                                        <span className="truncate flex items-center gap-1.5">
                                          {isFromMe && <span className="text-white/40 font-normal flex-shrink-0">You: </span>}
                                          {isPhotoMsg ? (
                                            <span className="inline-flex items-center gap-1 flex-shrink-0">
                                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0 inline-block opacity-80">
                                                <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
                                                <circle cx="9" cy="9" r="2" />
                                                <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
                                              </svg>
                                              <span>Photo</span>
                                            </span>
                                          ) : (
                                            <span className="truncate">{rawSnippet}</span>
                                          )}
                                        </span>
                                      </p>
                                    </div>
                                  </>);
                              })()}
                            </div>
                          );
                        })
                      ) : (
                        <div className="text-center py-16 px-6 text-white/70 space-y-2">
                          <div className="font-unica text-2xl uppercase tracking-wider text-white">NO CONVERSATIONS YET</div>
                          <p className="text-xs text-white/50">
                            {activeRoleFilter === 'selling' && selectedItemFilter !== 'all'
                              ? 'No buyer inquiries for this specific item yet.'
                              : 'Start a conversation from a listing.'}
                          </p>
                        </div>
                      )}
                      {(conversations.length >= 100 || inboxPage.cursor) && inboxPage.status !== 'done' && (
                        <div className="flex justify-center py-4">
                          <button type="button" onClick={loadOlderInbox} disabled={inboxPage.status === 'loading'}
                            className="rounded-full border border-white/20 px-4 py-2 text-sm text-white disabled:opacity-60">
                            {inboxPage.status === 'loading' ? 'Loading conversations…' :
                              inboxPage.status === 'error' ? 'Retry loading older conversations' : 'Load older conversations'}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

              </div>

            )}

          </>
        ))}

        {isChatDrawerOpen && toastMessage && (
          <div
            role="alert"
            aria-live="assertive"
            className="pointer-events-none absolute left-3 right-3 top-[64px] sm:top-[76px] z-50 flex justify-center animate-fadeIn"
          >
            <div className="pointer-events-auto max-w-full px-3.5 py-2 rounded-xl bg-[#181b15]/95 border border-red-400/35 text-white text-xs font-medium shadow-xl backdrop-blur-md flex items-center gap-2">
              <span className="text-[#70D100] font-bold">•</span>
              <span className="break-words">{toastMessage}</span>
            </div>
          </div>
        )}

      </div>

      {/* Compact Meetup Popup Modal */}
      <ChatMeetupModal
        isOpen={isMeetupModalOpen}
        onClose={() => setIsMeetupModalOpen(false)}
        conversationId={currentConvId}
        conversation={currentConv}
        product={convProduct}
        currentUser={currentUser}
        onMeetupSaved={(nextMeetup) => {
          meetupLoadSeqRef.current += 1;
          setActiveMeetup(featureService.normalizeMeetupRow(nextMeetup));
          requestAnimationFrame(() => {
            scrollContainerToElement(meetupCardRef.current, 'end', 'smooth');
          });
        }}
        showToast={showToast}
      />

      {/* Lightbox Modal for Chat Image Zoom with Interactive Controls */}
      <ImageLightboxModal
        isOpen={Boolean(lightboxImage)}
        onClose={() => {
          setLightboxImage(null);
        }}
        returnFocusTo={lightboxReturnFocusRef}
        images={lightboxImage ? [lightboxImage] : []}
        initialIndex={0}
        title="Chat Photo"
      />


    </>
  );
}
