import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useMarketplace } from '../context/MarketplaceContext';
import { supabase } from '../lib/supabaseClient';
import { listingService } from '../services/listingService';
import { compressImage } from '../utils/imageCompressor';
import ProductCard from '../components/ProductCard';
import { useSEO } from '../hooks/useSEO';
import { normalizeError } from '../utils/errorHandler';
import { isGoogleAvatar } from '../utils/avatarUtils';

const DEPARTMENTS = [
  'CTech Department',
  'DSBS Department',
  'CINTEL Department',
  'NWC Department',
  'Electronics & Comm (ECE)',
  'Electrical & Electronics (EEE)',
  'Mechanical Eng (MECH)',
  'Civil Eng',
  'Biotechnology',
  'Aerospace',
  'MBA',
  'Medical',
  'Humanities',
  'Other',
];

const YEARS_OF_STUDY = [
  '1st Year',
  '2nd Year',
  '3rd Year',
  '4th Year',
  'Postgraduate',
  'PhD',
];

export default function MySpacePage({ onNavigate, currentPath }) {
  useSEO({
    title: 'My Space — Srmart',
    canonicalPath: '/myspace',
    noindex: true,
  });

  const {
    currentUser,
    logoutUser,
    updateUserProfile,
    products,
    savedProductIds,
    toggleSoldStatus,
    deleteListing,
    isSupabaseConfigured,
    refreshUserData,
  } = useMarketplace();

  const getInitialTab = () => {
    try {
      const search = window.location.search || (currentPath && currentPath.includes('?') ? '?' + currentPath.split('?')[1] : '');
      const tabParam = new URLSearchParams(search).get('tab');
      if (tabParam === 'my-items' || tabParam === 'saved') {
        return tabParam;
      }
      if (currentPath && (currentPath.includes('/my-items') || currentPath.includes('/myitems'))) {
        return 'my-items';
      }
    } catch (e) {}
    return 'saved';
  };

  const [activeTab, setActiveTab] = useState(getInitialTab);
  const [toastMessage, setToastMessage] = useState(null);
  const [copiedFeedback, setCopiedFeedback] = useState(false);
  const [isFeedbackModalOpen, setIsFeedbackModalOpen] = useState(false);
  const fileInputRef = useRef(null);

  const feedbackEmail = 'reck16148@gmail.com';
  const feedbackSubject = encodeURIComponent('SRMART Feedback & Suggestions');
  const feedbackMailto = `mailto:${feedbackEmail}?subject=${feedbackSubject}`;
  const feedbackGmail = `https://mail.google.com/mail/?view=cm&fs=1&to=${feedbackEmail}&su=${feedbackSubject}`;

  const copyFeedbackEmail = () => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(feedbackEmail);
      }
    } catch (err) {}
    setCopiedFeedback(true);
    setTimeout(() => setCopiedFeedback(false), 3000);
  };

  const handleFeedbackClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    copyFeedbackEmail();

    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (isMobile) {
      window.location.href = feedbackMailto;
    } else {
      setIsFeedbackModalOpen(true);
    }
  };

  useEffect(() => {
    try {
      const search = window.location.search || (currentPath && currentPath.includes('?') ? '?' + currentPath.split('?')[1] : '');
      const tabParam = new URLSearchParams(search).get('tab');
      if (tabParam === 'my-items' || tabParam === 'saved') {
        setActiveTab(tabParam);
      } else if (currentPath && (currentPath.includes('/my-items') || currentPath.includes('/myitems'))) {
        setActiveTab('my-items');
      }
      const stored = sessionStorage.getItem('myspace_toast');
      if (stored) {
        sessionStorage.removeItem('myspace_toast');
        const parsed = JSON.parse(stored);
        if (parsed?.tab) {
          setActiveTab(parsed.tab);
        }
        if (parsed) {
          setToastMessage(parsed);
          setTimeout(() => setToastMessage(null), 5000);
        }
      }
    } catch (e) {}
  }, [currentPath]);

  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [soldModalItem, setSoldModalItem] = useState(null);
  const [deleteModalItem, setDeleteModalItem] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDepartment, setEditDepartment] = useState('');
  const [editYear, setEditYear] = useState('');
  const [editError, setEditError] = useState('');
  const [editSuccess, setEditSuccess] = useState('');
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [deptDropdownOpen, setDeptDropdownOpen] = useState(false);
  const [yearDropdownOpen, setYearDropdownOpen] = useState(false);
  const deptRef = useRef(null);
  const yearRef = useRef(null);

  // Automatically refresh user's listings and saved items on visit without requiring a manual reload
  useEffect(() => {
    if (currentUser?.id) {
      refreshUserData?.();
      listingService.cleanupExpiredSoldImages(currentUser.id).catch(() => {});
    }
  }, [currentUser?.id]);

  const isPastGracePeriod = (item) => {
    if (!item || item.status !== 'sold') return false;
    const soldTime = item.sold_at
      ? new Date(item.sold_at).getTime()
      : item.auto_delete_at
      ? new Date(item.auto_delete_at).getTime() - 7 * 24 * 60 * 60 * 1000
      : null;
    const hasImages = Array.isArray(item.images) && item.images.length > 0 && !item.images[0]?.includes?.('placeholder');
    if (!hasImages) return true;
    if (!soldTime) return false;
    return (Date.now() - soldTime) > 7 * 24 * 60 * 60 * 1000;
  };

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (deptRef.current && !deptRef.current.contains(e.target)) {
        setDeptDropdownOpen(false);
      }
      if (yearRef.current && !yearRef.current.contains(e.target)) {
        setYearDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, []);

  useEffect(() => {
    setImgError(false);
  }, [currentUser?.avatar]);

  useEffect(() => {
    if (isEditModalOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isEditModalOpen]);

  const handleOpenEditModal = () => {
    setEditName(currentUser?.name || '');
    const userDept = currentUser?.department;
    let initialDept = '';
    if (userDept && userDept !== 'Engineering') {
      if (DEPARTMENTS.includes(userDept)) {
        initialDept = userDept;
      } else if (userDept === 'Computer Science & Eng (CSE)' || userDept === 'Computer Science' || userDept === 'CSE') {
        initialDept = 'CTech Department';
      } else if (userDept === 'Management / MBA' || userDept === 'Management') {
        initialDept = 'MBA';
      } else if (userDept === 'Aerospace / Automotive') {
        initialDept = 'Aerospace';
      }
    }
    setEditDepartment(initialDept);

    let initialYear = '';
    const userYear = currentUser?.year;
    if (userYear && userYear !== 'Student') {
      if (YEARS_OF_STUDY.includes(userYear)) {
        initialYear = userYear;
      } else if (userYear.toLowerCase().includes('postgraduate') || userYear.toLowerCase().includes('post graduate') || userYear.includes('M.Tech')) {
        initialYear = 'Postgraduate';
      } else if (userYear.toLowerCase().includes('phd') || userYear.toLowerCase().includes('scholar')) {
        initialYear = 'PhD';
      }
    }
    setEditYear(initialYear);
    setEditError('');
    setEditSuccess('');
    setIsEditModalOpen(true);
  };

  // Auto-open Edit Profile modal if ?edit=true is present in query parameters
  useEffect(() => {
    if (!currentUser) return;
    try {
      const search = window.location.search || (currentPath && currentPath.includes('?') ? '?' + currentPath.split('?')[1] : '');
      const editParam = new URLSearchParams(search).get('edit');
      if (editParam === 'true') {
        handleOpenEditModal();
        try {
          const tabParam = new URLSearchParams(search).get('tab');
          const cleanUrl = window.location.pathname + (tabParam ? `?tab=${tabParam}` : '');
          window.history.replaceState({}, '', cleanUrl);
        } catch (e) {}
      }
    } catch (e) {}
  }, [currentPath, currentUser]);

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setEditError('');
    setEditSuccess('');

    if (!editName.trim()) {
      setEditError('Please enter your full name.');
      return;
    }
    if (editName.trim().length < 2) {
      setEditError('Full name must be at least 2 characters long.');
      return;
    }
    if (!editDepartment || editDepartment === 'Engineering' || !DEPARTMENTS.includes(editDepartment)) {
      setEditError('Please select your academic department.');
      return;
    }
    if (!editYear || editYear === 'Student' || !YEARS_OF_STUDY.includes(editYear)) {
      setEditError('Please select your year of study.');
      return;
    }

    try {
      setIsSavingProfile(true);
      await updateUserProfile({
        name: editName.trim(),
        department: editDepartment,
        year: editYear,
      });
      setEditSuccess('Profile updated successfully!');
      setTimeout(() => {
        setIsEditModalOpen(false);
        setEditSuccess('');
      }, 800);
    } catch (err) {
      setEditError(normalizeError(err, 'profile').userMessage || 'Failed to update profile.');
    } finally {
      setIsSavingProfile(false);
    }
  };

  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);

  const handleAvatarChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setToastMessage({
        type: 'error',
        title: 'Offline',
        text: "You're offline. Please check your connection and try again.",
      });
      setTimeout(() => setToastMessage(null), 5000);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    try {
      setIsUploadingAvatar(true);
      setImgError(false);

      // Client-side compress image (max 400px, quality 0.85)
      const compressedFile = await compressImage(file, 400, 0.85);

      let avatarUrl = null;

      // If Supabase Storage is configured, upload to bucket
      if (isSupabaseConfigured && currentUser?.id) {
        try {
          const fileName = `${currentUser.id}/avatar_${Date.now()}.webp`;
          const { error: uploadErr } = await supabase.storage
            .from('listing-images')
            .upload(fileName, compressedFile, {
              cacheControl: '3600',
              upsert: true,
            });

          if (!uploadErr) {
            const { data } = supabase.storage
              .from('listing-images')
              .getPublicUrl(fileName);
            if (data?.publicUrl) {
              avatarUrl = data.publicUrl;
            }
          }
        } catch (storageErr) {
          console.warn('Avatar storage upload fallback notice:', storageErr);
        }
      }

      // If storage did not produce a URL, fallback to compact compressed dataUrl
      if (!avatarUrl) {
        avatarUrl = await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result);
          reader.readAsDataURL(compressedFile);
        });
      }

      await updateUserProfile({ avatar: avatarUrl });
    } catch (err) {
      console.error('Failed to update avatar photo:', err);
      setToastMessage({
        type: 'error',
        title: 'Upload Failed',
        text: 'Could not update profile photo. Please try again.',
      });
      setTimeout(() => setToastMessage(null), 5000);
    } finally {
      setIsUploadingAvatar(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const [isPhotoModalOpen, setIsPhotoModalOpen] = useState(false);
  const [isRemovingPhoto, setIsRemovingPhoto] = useState(false);

  const handleAvatarClick = () => {
    if (currentUser?.avatar && !isGoogleAvatar(currentUser.avatar)) {
      setIsPhotoModalOpen(true);
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleRemovePhoto = async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setToastMessage({
        type: 'error',
        title: 'Offline',
        text: "You're offline. Please check your connection and try again.",
      });
      setTimeout(() => setToastMessage(null), 5000);
      return;
    }

    try {
      setIsRemovingPhoto(true);
      setImgError(false);
      setIsPhotoModalOpen(false);
      await updateUserProfile({ avatar: null });
    } catch (err) {
      console.error('Failed to remove avatar photo:', err);
      setToastMessage({
        type: 'error',
        title: 'Removal Failed',
        text: 'Could not remove profile photo. Please try again.',
      });
      setTimeout(() => setToastMessage(null), 5000);
    } finally {
      setIsRemovingPhoto(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const savedProducts = useMemo(() => {
    return products.filter((p) => p && savedProductIds.includes(p.id) && p.status !== 'deleted' && !p.isDeleted);
  }, [products, savedProductIds]);
  
  // My listed items (excluding deleted items)
  const myListedItems = products.filter((p) => {
    if (!p || !currentUser?.id) return false;
    if (p.status === 'deleted' || p.isDeleted) return false;
    const sellerId = p.seller?.id || p.seller_id;
    return Boolean(sellerId && String(sellerId) === String(currentUser.id));
  });

  // Active items (only available, strictly excluding sold and deleted items)
  const activeItemsCount = myListedItems.filter(
    (item) => item && item.status !== 'sold' && item.status !== 'deleted' && !item.isDeleted
  ).length;

  // Count sold items (strictly sold and not deleted)
  const soldItemsCount = myListedItems.filter(
    (item) => item && item.status === 'sold' && item.status !== 'deleted' && !item.isDeleted
  ).length;

  const handleMouseMove = (e) => {
    const card = e.currentTarget;
    const rect = card.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    card.style.setProperty('--mouse-x', `${x}px`);
    card.style.setProperty('--mouse-y', `${y}px`);
  };

  const renderToastNotification = () => {
    if (!toastMessage) return null;
    const isError = typeof toastMessage === 'object' && toastMessage?.type === 'error';
    const title = typeof toastMessage === 'object' && toastMessage?.title
      ? toastMessage.title
      : (isError ? 'Action Failed' : 'Listing Deleted');
    const messageText = typeof toastMessage === 'string'
      ? toastMessage
      : (toastMessage?.text || 'Operation completed successfully.');

    return (
      <div className="fixed top-20 sm:top-24 left-1/2 -translate-x-1/2 z-[100] w-[92%] max-w-md animate-fadeIn">
        <div className={`p-4 rounded-2xl shadow-[0_20px_50px_rgba(0,0,0,0.6)] backdrop-blur-xl border flex items-start gap-3.5 ${
          isError
            ? 'bg-[#150a0a]/95 border-red-500/50 text-white shadow-red-950/30'
            : 'bg-[#0f120a]/95 border-[#70D100]/60 text-white shadow-[0_10px_35px_rgba(112,209,0,0.15)]'
        }`}>
          {/* Icon */}
          <div className={`w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0 mt-0.5 ${
            isError
              ? 'bg-red-500/20 text-red-400 border border-red-500/40'
              : 'bg-[#70D100]/20 text-[#70D100] border border-[#70D100]/40 shadow-[0_0_15px_rgba(112,209,0,0.3)]'
          }`}>
            {isError ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="15" y1="9" x2="9" y2="15" />
                <line x1="9" y1="9" x2="15" y2="15" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
          </div>

          {/* Content */}
          <div className="flex-1 min-w-0 pr-1">
            <h4 className="text-xs sm:text-sm font-bold uppercase tracking-wider font-unica flex items-center gap-2">
              <span className={isError ? 'text-red-400' : 'text-[#70D100]'}>{title}</span>
              <span className="text-[10px] lowercase tracking-normal font-sans text-white/50">• just now</span>
            </h4>
            <p className="text-xs text-white/85 leading-relaxed mt-0.5 break-words">
              {messageText}
            </p>
          </div>

          {/* Close button */}
          <button
            onClick={() => setToastMessage(null)}
            className="text-white/40 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer flex-shrink-0"
            aria-label="Dismiss notification"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>
    );
  };

  if (!currentUser) {
    return (
      <div className="min-h-screen bg-off-white font-supreme pt-28 sm:pt-36 lg:pt-40 pb-28 relative flex flex-col items-center justify-center px-4 text-center">
        {renderToastNotification()}
        <div className="bg-black text-white max-w-md w-full rounded-[32px] border border-white/15 p-8 sm:p-10 shadow-2xl space-y-6 animate-fadeIn relative overflow-hidden">
          <div className="w-20 h-20 rounded-full bg-[#70D100]/20 border border-[#70D100]/50 text-[#70D100] flex items-center justify-center mx-auto text-3xl shadow-[0_0_30px_rgba(112,209,0,0.25)]">
            🔒
          </div>

          <div className="space-y-2">
            <h2 className="font-unica text-3xl uppercase tracking-wider text-white">
              MySpace Locked
            </h2>
            <p className="text-white/70 text-sm leading-relaxed">
              Please sign in to view your personal dashboard, saved wishlist items, and manage your campus listings.
            </p>
          </div>

          <div className="flex flex-col gap-3 pt-2">
            <button
              onClick={() => {
                try { sessionStorage.setItem('authRedirectUrl', '/myspace'); } catch (e) {}
                onNavigate('/login');
              }}
              className="w-full py-3.5 bg-[#70D100] text-black font-bold text-xs uppercase tracking-wider rounded-full hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-[0_0_20px_rgba(112,209,0,0.3)] hover:scale-[1.02]"
            >
              Sign In / Create Account
            </button>
            <button
              onClick={() => onNavigate('/')}
              className="w-full py-3 bg-white/10 text-white hover:bg-white/20 border border-white/15 font-semibold text-xs uppercase tracking-wider rounded-full transition-all cursor-pointer"
            >
              ← Back to Marketplace
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-off-white font-supreme pt-safe-top-spacious sm:pt-36 lg:pt-40 pb-16 sm:pb-28 relative overflow-hidden flex flex-col justify-between">
      {renderToastNotification()}
      {/* Hidden File Input for Profile Photo Upload */}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleAvatarChange}
        accept="image/jpeg,image/png,image/webp,image/jpg"
        className="hidden"
      />

      {/* Background Matrix Pattern Header */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[200%] max-w-[2368px] h-[520px] pointer-events-none opacity-50 z-0">
        <img 
          alt="LED Matrix pattern" 
          src="/images/led-matrix.png" 
          className="w-full h-full object-cover scale-y-[-1]" 
        />
      </div>

      <div className="relative z-10 max-w-6xl w-full mx-auto px-4 sm:px-6 flex-1 flex flex-col justify-between">
        <div className="space-y-8 flex-1">
        
        {/* ========================================================================= */}
        {/* HERO PROFILE HEADER CARD                                                  */}
        {/* ========================================================================= */}
        <div className="bg-black rounded-[28px] border border-white/15 overflow-hidden shadow-2xl relative text-white">
          
          {/* Top Banner Accent with Ambient Glow */}
          <div className="h-32 sm:h-44 bg-gradient-to-r from-[#171914] via-[#242b1d] to-[#12160e] relative overflow-hidden border-b border-white/10">
            <div className="absolute -top-10 right-10 w-96 h-96 bg-[#70D100]/20 rounded-full blur-3xl pointer-events-none" />
            <div className="absolute bottom-0 left-0 w-80 h-80 bg-[#70D100]/10 rounded-full blur-2xl pointer-events-none" />
          </div>

          {/* Main Profile Info Section */}
          <div className="px-6 sm:px-10 pb-8 pt-0 relative">
            <div className="flex flex-col md:flex-row items-center md:items-end justify-between gap-6 -mt-16 sm:-mt-20 mb-6">
              
              {/* Left Side: Avatar + Details */}
              <div className="flex flex-col sm:flex-row items-center sm:items-end gap-5 text-center sm:text-left">
                
                {/* Avatar Circle with Change Photo Hover Button */}
                {/* Avatar with Change / Remove Options */}
                <div className="flex flex-col items-center gap-1.5 flex-shrink-0">
                  <div 
                    onClick={handleAvatarClick}
                    className="relative group cursor-pointer"
                    title={currentUser?.avatar && !isGoogleAvatar(currentUser.avatar) ? "Click to change profile photo" : "Click to upload profile photo"}
                  >
                    <div className="w-28 h-28 sm:w-36 sm:h-36 rounded-full bg-[#171914] border-4 border-[#70D100] shadow-[0_0_25px_rgba(112,209,0,0.35)] flex items-center justify-center text-[#70D100] font-unica text-5xl sm:text-6xl font-bold transition-transform duration-300 group-hover:scale-105 overflow-hidden select-none">
                      {currentUser?.avatar && !isGoogleAvatar(currentUser.avatar) && !imgError ? (
                        <img 
                          src={currentUser.avatar} 
                          alt="" 
                          onError={() => setImgError(true)}
                          className="w-full h-full object-cover" 
                        />
                      ) : (
                        <span className="leading-none flex items-center justify-center">
                          {currentUser?.name ? currentUser.name.trim().charAt(0).toUpperCase() : 'R'}
                        </span>
                      )}
                    </div>
                    
                    {/* Camera / Edit Photo Trigger Badge */}
                    <div className="absolute bottom-1 right-1 w-9 h-9 rounded-full bg-[#70D100] text-black border-2 border-black flex items-center justify-center font-bold text-sm shadow-lg hover:scale-110 transition-transform">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
                        <circle cx="12" cy="13" r="4"/>
                      </svg>
                    </div>

                    {/* Hover Overlay Text */}
                    <div className="absolute inset-0 bg-black/60 rounded-full flex items-center justify-center text-white text-[11px] font-bold uppercase tracking-wider opacity-0 group-hover:opacity-100 transition-opacity">
                      {currentUser?.avatar && !isGoogleAvatar(currentUser.avatar) ? 'Change Photo' : 'Upload Photo'}
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5 pb-1">
                  <div className="flex items-center justify-center sm:justify-start gap-2">
                    <h1 className="font-unica text-3xl sm:text-5xl text-white uppercase tracking-wider">
                      {currentUser?.name || 'Student Name'}
                    </h1>
                  </div>
                  <p className="text-white/60 text-xs sm:text-sm font-medium">
                    {currentUser?.email}
                  </p>
                  
                  {/* Badges Row - Department & Year of Study */}
                  <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-1">
                    {currentUser?.department && currentUser.department !== 'Engineering' ? (
                      <span className="px-3.5 py-1 rounded-full bg-[#70D100]/15 text-[#70D100] border border-[#70D100]/30 text-xs font-semibold uppercase tracking-wider">
                        {currentUser.department === 'Computer Science & Eng (CSE)' || currentUser.department === 'Computer Science' || currentUser.department === 'CSE'
                          ? 'CTech Department'
                          : currentUser.department === 'Management / MBA' || currentUser.department === 'Management'
                          ? 'MBA'
                          : currentUser.department === 'Aerospace / Automotive'
                          ? 'Aerospace'
                          : currentUser.department}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={handleOpenEditModal}
                        className="px-3 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/40 text-xs font-semibold uppercase tracking-wider hover:bg-amber-500/25 transition-colors cursor-pointer flex items-center gap-1.5"
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse"></span>
                        + Set Department
                      </button>
                    )}

                    {currentUser?.year && currentUser.year !== 'Student' ? (
                      <span className="px-3.5 py-1 rounded-full bg-white/10 text-white/90 border border-white/15 text-xs font-semibold uppercase tracking-wider">
                        {currentUser.year === 'Postgraduate / M.Tech / MBA' || currentUser.year === 'Post Graduate'
                          ? 'Postgraduate'
                          : currentUser.year === 'PhD / Scholar'
                          ? 'PhD'
                          : currentUser.year}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={handleOpenEditModal}
                        className="px-3 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/40 text-xs font-semibold uppercase tracking-wider hover:bg-amber-500/25 transition-colors cursor-pointer flex items-center gap-1.5"
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse"></span>
                        + Set Year
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Right Side: Quick Action CTA Buttons */}
              <div className="flex flex-wrap items-center justify-center sm:justify-end gap-2.5 w-full sm:w-auto">
                <button
                  onClick={handleOpenEditModal}
                  className="w-full sm:w-auto px-5 py-3 bg-white/10 text-white border border-white/20 hover:bg-white/20 font-bold text-xs sm:text-sm rounded-full uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                  </svg>
                  <span>Edit Profile</span>
                </button>

                <button
                  onClick={() => onNavigate('/publish')}
                  className="w-full sm:w-auto px-6 py-3 bg-[#70D100] text-black font-bold text-xs sm:text-sm rounded-full uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-[0_0_20px_rgba(112,209,0,0.3)] flex items-center justify-center gap-2 hover:scale-105"
                >
                  <span>+ Sell an Item</span>
                </button>

                <button
                  onClick={async () => {
                    await logoutUser();
                    window.history.pushState({}, '', '/login');
                    onNavigate('/login');
                  }}
                  className="w-full sm:w-auto px-5 py-3 bg-white/10 text-white border border-white/20 hover:bg-red-500/20 hover:border-red-500/40 hover:text-red-400 font-bold text-xs sm:text-sm rounded-full uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2"
                  title="Sign Out"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                    <polyline points="16 17 21 12 16 7" />
                    <line x1="21" y1="12" x2="9" y2="12" />
                  </svg>
                  <span>Logout</span>
                </button>
              </div>

            </div>

            {/* Quick Stat Counter Bar */}
            <div className="grid grid-cols-3 gap-2 sm:gap-4 pt-5 sm:pt-6 border-t border-white/10">
              <div className="bg-[#171914] border border-white/10 rounded-2xl p-2.5 sm:p-4 text-center sm:text-left hover:border-[#70D100]/50 transition-colors">
                <div className="text-white/50 text-[10px] sm:text-[11px] uppercase tracking-wider font-semibold mb-1 leading-tight">
                  <span className="sm:hidden">Saved</span>
                  <span className="hidden sm:inline">Saved Items</span>
                </div>
                <div className="font-unica text-2xl sm:text-3xl text-[#70D100]">{savedProducts.length}</div>
              </div>

              <div className="bg-[#171914] border border-white/10 rounded-2xl p-2.5 sm:p-4 text-center sm:text-left hover:border-[#70D100]/50 transition-colors">
                <div className="text-white/50 text-[10px] sm:text-[11px] uppercase tracking-wider font-semibold mb-1 leading-tight">
                  Active Items
                </div>
                <div className="font-unica text-2xl sm:text-3xl text-[#70D100]">{activeItemsCount}</div>
              </div>

              <div className="bg-[#171914] border border-white/10 rounded-2xl p-2.5 sm:p-4 text-center sm:text-left hover:border-[#70D100]/50 transition-colors">
                <div className="text-white/50 text-[10px] sm:text-[11px] uppercase tracking-wider font-semibold mb-1 leading-tight">
                  Items Sold
                </div>
                <div className="font-unica text-2xl sm:text-3xl text-[#70D100]">{soldItemsCount}</div>
              </div>
            </div>

          </div>
        </div>

        {/* ========================================================================= */}
        {/* TAB SWITCHER (SAVED ITEMS & MY LISTED ITEMS ONLY)                         */}
        {/* ========================================================================= */}
        <div className="bg-black rounded-2xl p-2 border border-white/15 shadow-xl flex items-center justify-between gap-2">
          <button
            onClick={() => setActiveTab('saved')}
            className={`flex-1 py-3.5 rounded-xl font-bold text-xs sm:text-sm uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2 ${
              activeTab === 'saved'
                ? 'bg-[#70D100] text-black shadow-[0_0_15px_rgba(112,209,0,0.4)]'
                : 'text-white/70 hover:text-white hover:bg-white/10'
            }`}
          >
            <span>Saved Items</span>
            <span className={`text-[10px] px-2 py-0.5 rounded-full font-mono ${
              activeTab === 'saved' ? 'bg-black text-[#70D100]' : 'bg-white/15 text-white'
            }`}>
              {savedProducts.length}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('my-items')}
            className={`flex-1 py-3.5 rounded-xl font-bold text-xs sm:text-sm uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2 ${
              activeTab === 'my-items'
                ? 'bg-[#70D100] text-black shadow-[0_0_15px_rgba(112,209,0,0.4)]'
                : 'text-white/70 hover:text-white hover:bg-white/10'
            }`}
          >
            <span>My Listed Items</span>
            <span className={`text-[10px] px-2 py-0.5 rounded-full font-mono ${
              activeTab === 'my-items' ? 'bg-black text-[#70D100]' : 'bg-white/15 text-white'
            }`}>
              {myListedItems.length}
            </span>
          </button>
        </div>

        {/* ========================================================================= */}
        {/* TAB 1: SAVED ITEMS GRID                                                  */}
        {/* ========================================================================= */}
        {activeTab === 'saved' && (
          <div className="space-y-4 animate-fadeIn">
            {savedProducts.length > 0 ? (
              <div>
                <div className="mb-4 px-1">
                  <h2 className="font-unica text-2xl text-black uppercase tracking-wider whitespace-nowrap">
                    Saved Items ({savedProducts.length})
                  </h2>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 sm:gap-6">
                  {savedProducts.map((product) => (
                    <ProductCard key={product.id} product={product} onNavigate={onNavigate} />
                  ))}
                </div>
              </div>
            ) : (
              <div className="text-center py-20 bg-black rounded-3xl border border-white/15 p-8 text-white shadow-2xl space-y-4">
                <div className="w-16 h-16 rounded-2xl bg-[#70D100]/10 text-[#70D100] flex items-center justify-center mx-auto mb-2 text-3xl font-bold border border-[#70D100]/30 shadow-[0_0_15px_rgba(112,209,0,0.2)]">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
                  </svg>
                </div>
                <h3 className="font-unica text-3xl text-white uppercase tracking-wider">NOTHING SAVED YET</h3>
                <p className="text-white/60 text-sm max-w-md mx-auto font-medium">
                  Find something worth coming back for.
                </p>
                <div className="pt-4">
                  <button
                    onClick={() => onNavigate('/browse')}
                    className="px-8 py-3.5 bg-[#70D100] text-black font-bold text-xs rounded-full uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-[0_0_20px_rgba(112,209,0,0.3)] hover:scale-105"
                  >
                    Explore Campus Marketplace
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 2: MY ITEMS                                                          */}
        {/* ========================================================================= */}
        {activeTab === 'my-items' && (
          <div className="space-y-4 animate-fadeIn">
            <div className="flex items-center justify-between mb-4 px-1">
              <h2 className="font-unica text-2xl text-black uppercase tracking-wider">
                My Items ({myListedItems.length})
              </h2>
              <button 
                onClick={() => onNavigate('/publish')}
                className="text-xs font-bold text-[#3F7700] hover:underline uppercase tracking-wider"
              >
                + Add New Listing
              </button>
            </div>

            {myListedItems.length > 0 ? (
              myListedItems.map((item) => (
              <div
                key={item.id}
                onMouseMove={handleMouseMove}
                className="group relative overflow-hidden bg-black border border-white/15 rounded-2xl p-5 text-white flex flex-col sm:flex-row items-center justify-between gap-5 hover:border-[#70D100]/60 transition-all shadow-xl"
              >
                <div 
                  className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-500 pointer-events-none"
                  style={{
                    background: 'radial-gradient(circle at var(--mouse-x, 50%) var(--mouse-y, 50%), rgba(112, 209, 0, 0.16) 0%, transparent 65%)'
                  }}
                />

                <div className="flex items-center gap-5 relative z-10 w-full sm:w-auto">
                  <div 
                    onClick={() => onNavigate(`/product/${item.slug || item.id}`)}
                    className="relative flex-shrink-0 cursor-pointer group/img"
                    title={`View ${item.title}`}
                  >
                    {item.status === 'sold' && isPastGracePeriod(item) ? (
                      <div className="w-24 h-24 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex flex-col items-center justify-center text-amber-400 shadow-md group-hover/img:scale-105 transition-transform duration-300">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
                          <line x1="7" y1="7" x2="7.01" y2="7" />
                        </svg>
                        <span className="text-[10px] font-mono font-bold uppercase tracking-wider mt-1.5">Sold Out</span>
                      </div>
                    ) : (
                      <img
                        src={item.coverImage || item.specifications?.coverImage || item.image || item.images?.[0] || '/images/placeholder.svg'}
                        alt={item.title}
                        onError={(e) => {
                          e.target.onerror = null;
                          e.target.src = '/images/placeholder.svg';
                        }}
                        className="w-24 h-24 rounded-2xl object-cover border border-white/10 shadow-md group-hover/img:scale-105 transition-transform duration-300"
                      />
                    )}
                    <span className={`absolute top-2 left-2 px-2 py-0.5 rounded-md text-[9px] font-bold uppercase tracking-wider shadow-md ${
                      item.status === 'sold'
                        ? isPastGracePeriod(item)
                          ? 'bg-amber-500/80 text-black border border-amber-400/30'
                          : 'bg-amber-500 text-black'
                        : 'bg-[#70D100] text-black'
                    }`}>
                      {item.status === 'sold' ? (isPastGracePeriod(item) ? 'Sold Out' : 'Sold') : 'Active'}
                    </span>
                  </div>

                  <div className="space-y-1 truncate">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-[#70D100] font-mono">
                        {item.isEdited || (item.lastUpdated && item.lastUpdated !== item.listedDate)
                          ? `Updated ${item.lastUpdated}`
                          : `Listed ${item.listedDate || 'Recently'}`}
                      </span>
                    </div>
                    
                    <h3 
                      onClick={() => onNavigate(`/product/${item.slug || item.id}`)}
                      className="font-medium text-lg text-white truncate max-w-xs sm:max-w-md cursor-pointer hover:text-[#70D100] transition-colors"
                      title={item.title}
                    >
                      {item.title}
                    </h3>
                    
                    <div className="flex items-center gap-3">
                      <span className="font-unica text-2xl text-[#70D100]">₹{item.price}</span>
                      <span className="text-xs text-white/50 bg-white/5 px-2.5 py-1 rounded-full border border-white/10">
                        {item.pickupLocation}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 sm:gap-2.5 relative z-10 w-full sm:w-auto justify-end pt-3 sm:pt-0 border-t sm:border-t-0 border-white/10 flex-wrap">
                  <button
                    onClick={() => setSoldModalItem(item)}
                    className={`px-3.5 sm:px-4 py-2 sm:py-2.5 rounded-full text-xs font-bold uppercase tracking-wider transition-all cursor-pointer ${
                      item.status === 'sold'
                        ? 'bg-white/10 text-white hover:bg-white/20 border border-white/20'
                        : 'bg-red-500/20 text-red-300 hover:bg-red-500/30 border border-red-500/40'
                    }`}
                  >
                    {item.status === 'sold' ? 'Re-List Item' : 'Mark as Sold'}
                  </button>

                  <button
                    onClick={() => onNavigate(`/publish?edit=${item.id || item.slug}`)}
                    className="px-3.5 sm:px-4 py-2 sm:py-2.5 bg-[#70D100]/15 hover:bg-[#70D100]/25 text-[#70D100] border border-[#70D100]/40 rounded-full text-xs font-bold uppercase tracking-wider transition-all cursor-pointer"
                  >
                    Edit
                  </button>

                  <button
                    onClick={() => setDeleteModalItem(item)}
                    className="px-3.5 sm:px-4 py-2 sm:py-2.5 bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/30 rounded-full text-xs font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center gap-1.5"
                    title="Delete listing permanently"
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polyline points="3 6 5 6 21 6" />
                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                    </svg>
                    <span>Delete</span>
                  </button>

                  <button
                    onClick={() => onNavigate(`/product/${item.slug || item.id}`)}
                    className="hidden sm:inline-flex items-center px-4 sm:px-5 py-2 sm:py-2.5 bg-[#70D100] text-black font-bold text-xs rounded-full uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-md"
                  >
                    View →
                  </button>
                </div>
              </div>
            ))
          ) : (
            <div className="text-center py-20 bg-black rounded-3xl border border-white/15 p-8 text-white shadow-2xl space-y-4">
              <div className="w-16 h-16 rounded-2xl bg-[#70D100]/10 text-[#70D100] flex items-center justify-center mx-auto mb-2 text-3xl font-bold border border-[#70D100]/30 shadow-[0_0_15px_rgba(112,209,0,0.2)]">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="8" x2="12" y2="16" />
                  <line x1="8" y1="12" x2="16" y2="12" />
                </svg>
              </div>
              <h3 className="font-unica text-3xl text-white uppercase tracking-wider">NO ITEMS YET</h3>
              <p className="text-white/60 text-sm max-w-md mx-auto font-medium">
                Got something students might need?
              </p>
              <div className="pt-4">
                <button
                  onClick={() => onNavigate('/publish')}
                  className="px-8 py-3.5 bg-[#70D100] text-black font-bold text-xs rounded-full uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-[0_0_20px_rgba(112,209,0,0.3)] hover:scale-105"
                >
                  + Sell An Item
                </button>
              </div>
            </div>
          )}
          </div>
        )}
        </div>

        {/* Subtle Feedback Pill (Phone / Mobile only, right-aligned in bottom corner just above navbar) */}
        <div className="flex md:hidden justify-end mt-auto pt-6 pb-2">
          <a
            href="mailto:reck16148@gmail.com?subject=SRMART%20Feedback%20%26%20Suggestions"
            onClick={handleFeedbackClick}
            className="inline-flex items-center gap-2 bg-[#171914] text-white/90 hover:text-[#70D100] border border-white/15 hover:border-[#70D100]/50 rounded-full px-3.5 py-1.5 shadow-md transition-all duration-200 group cursor-pointer text-xs font-mono"
            title="Send feedback or suggestions to reck16148@gmail.com (Click to email / copy)"
          >
            <span className="text-xs leading-none">💡</span>
            <span className="text-white/70 group-hover:text-white font-sans text-xs">
              Feedback:
            </span>
            <span className="text-[#70D100] font-semibold underline group-hover:no-underline text-xs">
              reck16148@gmail.com
            </span>
            {copiedFeedback ? (
              <span className="text-[10px] text-black bg-[#70D100] px-1.5 py-0.5 rounded-full font-sans font-bold animate-fadeIn">
                Copied!
              </span>
            ) : (
              <span className="text-[#70D100] text-xs">↗</span>
            )}
          </a>
        </div>

      </div>

      {/* FEEDBACK & SUGGESTIONS MODAL */}
      {isFeedbackModalOpen && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fadeIn"
          onClick={() => setIsFeedbackModalOpen(false)}
        >
          <div 
            className="relative w-full max-w-md bg-[#121411] rounded-3xl border border-white/15 p-6 sm:p-7 text-white shadow-2xl space-y-5 animate-fadeIn"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between pb-3 border-b border-white/10">
              <div className="flex items-center gap-2.5">
                <span className="text-xl">💡</span>
                <h3 className="font-unica text-2xl uppercase tracking-wider text-white">
                  Feedback & Suggestions
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsFeedbackModalOpen(false)}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white/70 hover:text-white flex items-center justify-center transition-colors cursor-pointer text-sm font-bold"
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            <p className="text-white/70 text-xs sm:text-sm leading-relaxed">
              Found a bug, have an idea, or want to suggest a new feature for SRMART? We'd love to hear from you!
            </p>

            {/* Email display & 1-click copy */}
            <div className="flex items-center justify-between gap-3 p-3 bg-black/60 border border-white/10 rounded-2xl">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[#70D100] text-sm">✉️</span>
                <span className="font-mono text-xs sm:text-sm text-white/90 truncate select-all">
                  {feedbackEmail}
                </span>
              </div>
              <button
                type="button"
                onClick={copyFeedbackEmail}
                className="px-3 py-1.5 bg-white/10 hover:bg-white/20 active:scale-95 text-white text-xs font-semibold rounded-xl transition-all cursor-pointer flex-shrink-0 flex items-center gap-1.5"
              >
                {copiedFeedback ? (
                  <span className="text-[#70D100] flex items-center gap-1 font-bold">✓ Copied!</span>
                ) : (
                  <span>Copy</span>
                )}
              </button>
            </div>

            {/* Action Buttons */}
            <div className="flex flex-col gap-2.5 pt-1">
              <a
                href={feedbackGmail}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setIsFeedbackModalOpen(false)}
                className="w-full py-3 bg-[#70D100] hover:bg-[#70D100]/90 text-black font-bold text-xs uppercase tracking-wider rounded-xl transition-all cursor-pointer flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(112,209,0,0.25)] hover:scale-[1.01]"
              >
                <span>Compose in Gmail (Web)</span>
                <span>↗</span>
              </a>

              <a
                href={feedbackMailto}
                onClick={() => setIsFeedbackModalOpen(false)}
                className="w-full py-2.5 bg-white/5 hover:bg-white/10 text-white/80 hover:text-white font-medium text-xs rounded-xl border border-white/10 transition-all cursor-pointer flex items-center justify-center gap-2 text-center"
              >
                <span>Open Default Mail App</span>
              </a>
            </div>
          </div>
        </div>
      )}

      {/* EDIT PROFILE MODAL */}
      {isEditModalOpen && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/80 backdrop-blur-md animate-fadeIn overflow-y-auto"
          onClick={() => setIsEditModalOpen(false)}
        >
          <div 
            className="relative w-full max-w-md bg-[#0F1115] rounded-[24px] border border-white/15 p-5 sm:p-6 text-white shadow-[0_25px_80px_rgba(0,0,0,0.85)] my-auto max-h-[92vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-white/10 flex-shrink-0">
              <div className="flex items-center gap-2">
                <span className="text-lg">✏️</span>
                <h3 className="font-unica text-xl sm:text-2xl uppercase tracking-wider text-white">
                  Edit Profile
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsEditModalOpen(false)}
                className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-white/10 hover:bg-white/20 text-white/70 hover:text-white flex items-center justify-center transition-colors cursor-pointer text-sm font-bold"
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            {/* Profile Completion Guidance Banner */}
            {(!currentUser?.department || currentUser?.department === 'Engineering' || !currentUser?.year || currentUser?.year === 'Student') && (
              <div className="mb-3 p-3 bg-[#70D100]/10 border border-[#70D100]/30 rounded-xl text-left flex items-start gap-2.5 animate-fadeIn flex-shrink-0">
                <span className="text-[#70D100] text-sm leading-none mt-0.5">ℹ️</span>
                <div>
                  <p className="text-xs font-semibold text-white">Complete Your Campus Profile</p>
                  <p className="text-[11px] text-white/70 mt-0.5 leading-relaxed">
                    Please select your SRM Department and Year of Study below so other students know who they are trading with.
                  </p>
                </div>
              </div>
            )}

            {/* Error & Success Messages */}
            {editError && (
              <div className="mb-3 p-2.5 bg-red-500/15 border border-red-500/40 text-red-200 rounded-xl text-xs font-medium animate-fadeIn flex-shrink-0">
                ⚠️ {editError}
              </div>
            )}
            {editSuccess && (
              <div className="mb-3 p-2.5 bg-[#70D100]/20 border border-[#70D100]/60 text-[#70D100] rounded-xl text-xs font-semibold text-center animate-fadeIn flex-shrink-0">
                ✓ {editSuccess}
              </div>
            )}

            <form onSubmit={handleSaveProfile} className="space-y-3.5 flex-1 min-h-0 flex flex-col justify-between">
              <div className="space-y-3">
                {/* Full Name Input */}
                <div className="space-y-1">
                  <label className="block text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-white/70">
                    Full Name
                  </label>
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="Enter your full name"
                    className="w-full bg-[#171914] border border-white/15 rounded-xl px-3.5 py-2.5 sm:py-3 text-sm text-white placeholder-white/40 focus:outline-none focus:border-[#70D100] transition-colors"
                  />
                </div>

                {/* Department Select (Custom perfectly sized dropdown) */}
                <div className="space-y-1 relative" ref={deptRef}>
                  <label className="block text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-white/70">
                    Academic Department
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setDeptDropdownOpen(prev => !prev);
                      setYearDropdownOpen(false);
                    }}
                    className={`w-full bg-[#171914] border ${
                      deptDropdownOpen ? 'border-[#70D100] ring-2 ring-[#70D100]/25' : 'border-white/15 hover:border-white/30'
                    } rounded-xl px-3.5 py-2.5 sm:py-3 text-sm text-white flex items-center justify-between transition-all cursor-pointer text-left shadow-inner`}
                  >
                    <span className="truncate">{editDepartment || 'Select Department'}</span>
                    <svg
                      width="12"
                      height="8"
                      viewBox="0 0 12 8"
                      fill="none"
                      className={`text-[#70D100] transition-transform duration-200 flex-shrink-0 ml-2 ${
                        deptDropdownOpen ? 'rotate-180' : ''
                      }`}
                    >
                      <path d="M1.5 2L6 6.5L10.5 2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>

                  {/* Perfectly sized popup list */}
                  {deptDropdownOpen && (
                    <div 
                      style={{ scrollbarWidth: 'thin', scrollbarColor: 'rgba(112, 209, 0, 0.4) transparent' }}
                      className="absolute left-0 right-0 top-full mt-1.5 z-50 bg-[#161813] border border-white/20 rounded-xl shadow-[0_15px_40px_rgba(0,0,0,0.85)] max-h-48 overflow-y-auto p-1.5 space-y-0.5 backdrop-blur-xl animate-fadeIn"
                    >
                      {DEPARTMENTS.map((dept) => {
                        const isSelected = editDepartment === dept;
                        return (
                          <button
                            key={dept}
                            type="button"
                            onClick={() => {
                              setEditDepartment(dept);
                              setDeptDropdownOpen(false);
                            }}
                            className={`w-full text-left px-3 py-2.5 rounded-lg text-xs sm:text-sm transition-all flex items-center justify-between cursor-pointer ${
                              isSelected
                                ? 'bg-[#70D100]/20 text-[#70D100] font-semibold'
                                : 'text-white/80 hover:bg-white/10 hover:text-white'
                            }`}
                          >
                            <span className="truncate">{dept}</span>
                            {isSelected && <span className="text-[#70D100] font-bold ml-2">✓</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Year of Study Select (Dropup opening upwards to prevent clipping at bottom) */}
                <div className="space-y-1 relative" ref={yearRef}>
                  <label className="block text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-white/70">
                    Year of Study
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setYearDropdownOpen(prev => !prev);
                      setDeptDropdownOpen(false);
                    }}
                    className={`w-full bg-[#171914] border ${
                      yearDropdownOpen ? 'border-[#70D100] ring-2 ring-[#70D100]/25' : 'border-white/15 hover:border-white/30'
                    } rounded-xl px-3.5 py-2.5 sm:py-3 text-sm text-white flex items-center justify-between transition-all cursor-pointer text-left shadow-inner`}
                  >
                    <span className="truncate">{editYear || 'Select Year'}</span>
                    <svg
                      width="12"
                      height="8"
                      viewBox="0 0 12 8"
                      fill="none"
                      className={`text-[#70D100] transition-transform duration-200 flex-shrink-0 ml-2 ${
                        yearDropdownOpen ? 'rotate-180' : ''
                      }`}
                    >
                      <path d="M1.5 2L6 6.5L10.5 2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>

                  {/* Dropup popup list opening upwards above button */}
                  {yearDropdownOpen && (
                    <div 
                      style={{ scrollbarWidth: 'thin', scrollbarColor: 'rgba(112, 209, 0, 0.4) transparent' }}
                      className="absolute left-0 right-0 bottom-full mb-1.5 z-50 bg-[#161813] border border-white/20 rounded-xl shadow-[0_-15px_40px_rgba(0,0,0,0.85)] max-h-52 overflow-y-auto p-1.5 space-y-0.5 backdrop-blur-xl animate-fadeIn"
                    >
                      {YEARS_OF_STUDY.map((year) => {
                        const isSelected = editYear === year;
                        return (
                          <button
                            key={year}
                            type="button"
                            onClick={() => {
                              setEditYear(year);
                              setYearDropdownOpen(false);
                            }}
                            className={`w-full text-left px-3 py-2.5 rounded-lg text-xs sm:text-sm transition-all flex items-center justify-between cursor-pointer ${
                              isSelected
                                ? 'bg-[#70D100]/20 text-[#70D100] font-semibold'
                                : 'text-white/80 hover:bg-white/10 hover:text-white'
                            }`}
                          >
                            <span className="truncate">{year}</span>
                            {isSelected && <span className="text-[#70D100] font-bold ml-2">✓</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex gap-2.5 pt-2 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setIsEditModalOpen(false)}
                  className="flex-1 py-2.5 sm:py-3 bg-white/10 hover:bg-white/20 rounded-xl text-xs font-bold uppercase tracking-wider text-white transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingProfile}
                  className="flex-1 py-2.5 sm:py-3 bg-[#70D100] hover:bg-[#70D100]/90 text-black font-bold text-xs uppercase tracking-wider rounded-xl transition-all cursor-pointer shadow-lg hover:scale-[1.01] active:scale-95 disabled:opacity-50"
                >
                  {isSavingProfile ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Profile Photo Options Modal (Change / Remove Photo) */}
      {isPhotoModalOpen && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fadeIn"
          onClick={() => setIsPhotoModalOpen(false)}
        >
          <div 
            className="relative w-full max-w-sm bg-[#171914] rounded-3xl border border-white/15 p-6 text-white shadow-2xl text-center space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-24 h-24 rounded-full border-2 border-[#70D100] mx-auto overflow-hidden shadow-[0_0_20px_rgba(112,209,0,0.3)] select-none">
              <img src={currentUser?.avatar} alt="Profile" className="w-full h-full object-cover" />
            </div>
            <div>
              <h3 className="font-unica text-2xl font-bold uppercase tracking-wider text-white">Profile Photo</h3>
              <p className="text-xs text-white/60 mt-1">Choose an action for your profile picture.</p>
            </div>
            <div className="space-y-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  setIsPhotoModalOpen(false);
                  fileInputRef.current?.click();
                }}
                className="w-full py-3 bg-[#70D100] text-black font-bold text-xs uppercase tracking-wider rounded-xl hover:bg-[#7ce600] transition-all cursor-pointer flex items-center justify-center gap-2 shadow-md"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
                  <circle cx="12" cy="13" r="4"/>
                </svg>
                Upload New Photo
              </button>
              <button
                type="button"
                onClick={handleRemovePhoto}
                disabled={isRemovingPhoto}
                className="w-full py-3 bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/30 font-bold text-xs uppercase tracking-wider rounded-xl transition-all cursor-pointer flex items-center justify-center gap-2"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="3 6 5 6 21 6"/>
                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                </svg>
                {isRemovingPhoto ? 'Removing Photo...' : 'Remove Photo'}
              </button>
              <button
                type="button"
                onClick={() => setIsPhotoModalOpen(false)}
                className="w-full py-2.5 text-xs text-white/50 hover:text-white transition-colors cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Standardized Mark Sold / Re-List Confirmation Modal */}
      {soldModalItem && (() => {
        const pastGrace = isPastGracePeriod(soldModalItem);
        const isCurrentlySold = soldModalItem.status === 'sold';

        return (
          <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn">
            <div className="bg-[#0f110d] text-white border border-white/15 rounded-[22px] p-5 sm:p-6 max-w-sm w-full shadow-2xl space-y-4">
              {/* Header */}
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <h3 className="font-unica text-xl text-white uppercase tracking-wider">
                  {isCurrentlySold ? 'Re-List Listing' : 'Mark As Sold'}
                </h3>
                <button
                  onClick={() => setSoldModalItem(null)}
                  className="text-white/50 hover:text-white p-1 rounded-full hover:bg-white/10 transition-colors cursor-pointer text-sm"
                  aria-label="Close"
                >
                  ✕
                </button>
              </div>

              {/* Content Body */}
              <div className="space-y-4 text-xs">
                <p className="text-white/80 leading-relaxed">
                  {isCurrentlySold
                    ? pastGrace
                      ? `Photos for "${soldModalItem.title}" were permanently cleared after the 7-day retention period to conserve campus storage. Please upload new photos to re-list this item.`
                      : `Are you sure you want to re-list "${soldModalItem.title}"? It will become AVAILABLE on the campus marketplace.`
                    : `Are you sure you want to mark "${soldModalItem.title}" as SOLD? Its photos will be automatically removed after 7 days. You can relist it anytime before then.`}
                </p>

                <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-white/10">
                  <button
                    type="button"
                    onClick={() => setSoldModalItem(null)}
                    className="px-4 py-2 rounded-full text-white/60 hover:text-white bg-white/5 hover:bg-white/10 font-bold uppercase text-[11px] tracking-wider transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  {isCurrentlySold && pastGrace ? (
                    <button
                      type="button"
                      onClick={() => {
                        const targetId = soldModalItem.id || soldModalItem.slug;
                        setSoldModalItem(null);
                        onNavigate(`/publish?edit=${targetId}`);
                      }}
                      className="px-5 py-2 font-bold uppercase text-[11px] tracking-wider rounded-full bg-[#70D100] text-black hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-md"
                    >
                      Upload Photos & Re-List
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        const wasSold = isCurrentlySold;
                        toggleSoldStatus(soldModalItem.id);
                        setSoldModalItem(null);
                        if (!wasSold) {
                          setToastMessage({
                            type: 'success',
                            title: 'Item Marked as Sold',
                            text: 'Listing marked as sold. Its photos will be automatically removed after 7 days. You can relist it anytime before then.',
                          });
                          setTimeout(() => setToastMessage(null), 6000);
                        } else {
                          setToastMessage({
                            type: 'success',
                            title: 'Item Relisted',
                            text: 'Listing re-marked as Available!',
                          });
                          setTimeout(() => setToastMessage(null), 4000);
                        }
                      }}
                      className={`px-5 py-2 font-bold uppercase text-[11px] tracking-wider rounded-full transition-all cursor-pointer shadow-md ${
                        isCurrentlySold
                          ? 'bg-[#70D100] text-black hover:bg-[#70D100]/90'
                          : 'bg-red-500 text-white hover:bg-red-600'
                      }`}
                    >
                      {isCurrentlySold ? 'Re-List Item' : 'Mark Sold'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Standardized Delete Confirmation Modal */}
      {deleteModalItem && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-[#0f110d] text-white border border-white/15 rounded-[22px] p-5 sm:p-6 max-w-sm w-full shadow-2xl space-y-4">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="font-unica text-xl text-red-400 uppercase tracking-wider">
                Delete Listing
              </h3>
              <button
                onClick={() => setDeleteModalItem(null)}
                className="text-white/50 hover:text-white p-1 rounded-full hover:bg-white/10 transition-colors cursor-pointer text-sm"
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            {/* Content Body */}
            <div className="space-y-4 text-xs">
              <p className="text-white/80 leading-relaxed">
                Are you sure you want to permanently delete <strong className="text-white">"{deleteModalItem.title}"</strong>? This item will be removed permanently from SRMART.
              </p>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => setDeleteModalItem(null)}
                  className="px-4 py-2 rounded-full text-white/60 hover:text-white bg-white/5 hover:bg-white/10 font-bold uppercase text-[11px] tracking-wider transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={async () => {
                    if (!deleteModalItem || isDeleting) return;
                    const itemTitle = deleteModalItem.title || 'Item';
                    const itemId = deleteModalItem.id || deleteModalItem.slug;
                    setIsDeleting(true);
                    try {
                      await deleteListing(itemId);
                      setDeleteModalItem(null);
                      setIsDeleting(false);
                      setToastMessage({
                        type: 'success',
                        title: 'Listing Deleted',
                        text: `"${itemTitle}" was successfully removed from your listings.`,
                        tab: 'my-items',
                      });
                      setTimeout(() => setToastMessage(null), 5000);
                    } catch (err) {
                      console.error('Error deleting listing:', err);
                      setIsDeleting(false);
                      setToastMessage({
                        type: 'error',
                        title: 'Delete Failed',
                        text: `Could not delete "${itemTitle}". Please try again.`,
                      });
                      setTimeout(() => setToastMessage(null), 5000);
                    }
                  }}
                  className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white font-bold uppercase text-[11px] tracking-wider rounded-full transition-all cursor-pointer shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isDeleting ? 'Deleting...' : 'Delete Permanently'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
