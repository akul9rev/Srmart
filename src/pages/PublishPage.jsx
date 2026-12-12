import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useMarketplace, unmarkListingAsDeletedLocal } from '../context/MarketplaceContext';
import { CATEGORIES } from '../data/products';
import { compressImage } from '../utils/imageCompressor';
import ImageCropModal from '../components/ImageCropModal';
import ImageLightboxModal from '../components/ImageLightboxModal';
import CoverViewModal from '../components/CoverViewModal';
import BoostListingModal from '../components/BoostListingModal';
import AppSelect from '../components/AppSelect';
import { getActiveBoostInfo } from '../services/paymentService';
import { useSEO } from '../hooks/useSEO';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';
import { normalizeError } from '../utils/errorHandler';
import { copyTextToClipboard } from '../utils/clipboardUtils';
import { isGoogleAvatar } from '../utils/avatarUtils';
import { getOptimizedImageUrl } from '../utils/cdnUtils';
import { listingService } from '../services/listingService';
import {
  checkPostTextSafety,
  checkDailyPostLimit,
  moderateListingWithAI,
} from '../utils/postSafetyCheck';
import {
  getInitialPublishDraft,
  savePublishDraft,
  loadPublishDraftIndexedDB,
  clearPublishDraft,
} from '../utils/publishDraftStorage';

const cleanRupeeInput = (val) => String(val ?? '').replace(/[₹,\s]/g, '').slice(0, 12);
const formatWholeRupees = (val) => {
  const raw = cleanRupeeInput(val);
  if (!raw) return '';
  return /^\d+$/.test(raw) ? Number(raw).toLocaleString('en-IN') : raw;
};

function FieldError({ error, id, className = "mt-1.5" }) {
  if (!error) return null;
  return (
    <p id={id} role="alert" className={`text-red-400 text-xs flex items-center gap-1.5 font-medium animate-fadeIn ${className}`}>
      <svg
        className="w-3.5 h-3.5 shrink-0 text-red-400"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="10" />
        <line x1="12" y1="8" x2="12" y2="12" />
        <line x1="12" y1="16" x2="12.01" y2="16" />
      </svg>
      <span>{error}</span>
    </p>
  );
}

export default function PublishPage(props) {
  const marketplace = useMarketplace();
  const { currentPath } = props;
  const querySearch = typeof window !== 'undefined'
    ? (currentPath && currentPath.includes('?') ? '?' + currentPath.split('?')[1] : window.location.search)
    : '';
  const editId = new URLSearchParams(querySearch).get('edit');
  const formKey = JSON.stringify([marketplace.currentUser?.id, editId]);
  return <PublishForm key={formKey} {...props} marketplace={marketplace} editId={editId} />;
}

function PublishForm({ onNavigate, registerNavGuard, marketplace, editId }) {
  useSEO({
    title: 'Sell an Item — Srmart',
    canonicalPath: '/publish',
    noindex: true,
  });

  const { addProduct, updateProduct, applyListingBoost, currentUser } = marketplace;
  const MAX_IMAGES = 5;
  const [editingItem, setEditingItem] = useState(null);

  // Synchronous draft loading for instant zero-loss repopulation on reload across PC & mobile
  const initialDraft = useMemo(() => {
    return getInitialPublishDraft(currentUser?.id, editId);
  }, [currentUser?.id, editId]);

  const [title, setTitle] = useState(() => initialDraft?.title || '');
  const [category, setCategory] = useState(() => initialDraft?.category || '');
  const [price, setPrice] = useState(() => (initialDraft?.price !== undefined && initialDraft.price !== null ? String(initialDraft.price) : ''));
  const [condition, setCondition] = useState(() => initialDraft?.condition || 'Good');
  const [description, setDescription] = useState(() => initialDraft?.description || '');
  const [locationSelect, setLocationSelect] = useState(() => initialDraft?.locationSelect || 'Arch Gate');
  const [customLocation, setCustomLocation] = useState(() => initialDraft?.customLocation || '');
  const [isNegotiable, setIsNegotiable] = useState(() => (initialDraft?.isNegotiable !== undefined ? Boolean(initialDraft.isNegotiable) : true));

  // Dynamic Category-Specific Specifications State
  const [brand, setBrand] = useState(() => initialDraft?.brand || '');
  const [model, setModel] = useState(() => initialDraft?.model || '');
  const [usageDuration, setUsageDuration] = useState(() => initialDraft?.usageDuration || '');
  const [accessories, setAccessories] = useState(() => initialDraft?.accessories || '');
  const [projectCourse, setProjectCourse] = useState(() => initialDraft?.projectCourse || '');
  const [components, setComponents] = useState(() => initialDraft?.components || '');
  const [projectStatus, setProjectStatus] = useState(() => initialDraft?.projectStatus || 'Tested & Working');
  const [gearCount, setGearCount] = useState(() => initialDraft?.gearCount || '');
  const [engine, setEngine] = useState(() => initialDraft?.engine || '');
  const [age, setAge] = useState(() => initialDraft?.age || '');
  const [material, setMaterial] = useState(() => initialDraft?.material || '');
  const [dimensions, setDimensions] = useState(() => initialDraft?.dimensions || '');
  const [size, setSize] = useState(() => initialDraft?.size || 'L');
  const [departmentSpec, setDepartmentSpec] = useState(() => initialDraft?.departmentSpec || '');
  const [author, setAuthor] = useState(() => initialDraft?.author || '');
  const [edition, setEdition] = useState(() => initialDraft?.edition || '');
  const [subject, setSubject] = useState(() => initialDraft?.subject || '');
  const [notesIncluded, setNotesIncluded] = useState(() => initialDraft?.notesIncluded || '');

  // Flat Deals Specific Specifications State
  const [brokerage, setBrokerage] = useState(() => (initialDraft?.brokerage !== undefined && initialDraft.brokerage !== null ? String(initialDraft.brokerage) : '0'));
  const [securityDeposit, setSecurityDeposit] = useState(() => (initialDraft?.securityDeposit !== undefined && initialDraft.securityDeposit !== null ? String(initialDraft.securityDeposit) : ''));
  const [peopleCount, setPeopleCount] = useState(() => initialDraft?.peopleCount || '1 BHK (2 Members)');

  // Semester / Move-out Bundle State
  const [isBundle, setIsBundle] = useState(() => Boolean(initialDraft?.isBundle));
  const [bundleItems, setBundleItems] = useState(() => (Array.isArray(initialDraft?.bundleItems) ? initialDraft.bundleItems : []));
  const [bundleItemInput, setBundleItemInput] = useState('');
  const [canSplitBundle, setCanSplitBundle] = useState(() => Boolean(initialDraft?.canSplitBundle));

  // Drag and drop image upload & cover state
  const [images, setImages] = useState(() => (Array.isArray(initialDraft?.images) ? initialDraft.images : []));
  const [originalImages, setOriginalImages] = useState(() => (Array.isArray(initialDraft?.originalImages) ? initialDraft.originalImages : (Array.isArray(initialDraft?.images) ? initialDraft.images : [])));
  const [coverIndex, setCoverIndex] = useState(() => (typeof initialDraft?.coverIndex === 'number' ? initialDraft.coverIndex : 0));
  const [isDragging, setIsDragging] = useState(false);
  const [draggedThumbIdx, setDraggedThumbIdx] = useState(null);
  const [dragOverThumbIdx, setDragOverThumbIdx] = useState(null);
  const [isCompressing, setIsCompressing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = React.useRef(false);

  const [cropTargetIndex, setCropTargetIndex] = useState(null); // index or null
  const [cropSuccessToast, setCropSuccessToast] = useState(false);
  const [cropToastMessage, setCropToastMessage] = useState('');
  const [savedCropConfigs, setSavedCropConfigs] = useState(() => initialDraft?.savedCropConfigs || {});

  // Preview fit mode state (was missing, causing crash)
  const [previewFitMode, setPreviewFitMode] = useState(() => initialDraft?.previewFitMode || 'cover');

  // Discard edits confirmation modal state
  const [showDiscardConfirmModal, setShowDiscardConfirmModal] = useState(false);
  const [discardConfirmMode, setDiscardConfirmMode] = useState('leave'); // 'leave' | 'inline'
  const [isCoverModalOpen, setIsCoverModalOpen] = useState(false);

  const handleNav = (path, e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (typeof onNavigate === 'function') {
      onNavigate(path);
    } else if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new Event('popstate'));
    }
  };
  const [coverViewConfigs, setCoverViewConfigs] = useState(() => initialDraft?.coverViewConfigs || {});
  const [coverViewImages, setCoverViewImages] = useState(() => initialDraft?.coverViewImages || {});
  const [showPreview, setShowPreview] = useState(() => {
    try {
      const sp = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
      if (sp.get('preview') === 'true' || sp.get('preview') === '1') return true;
      const eId = sp.get('edit') || 'new';
      return sessionStorage.getItem(`srmart_publish_preview_${eId}`) === 'true';
    } catch {
      return false;
    }
  });
  const [previewActiveImageIndex, setPreviewActiveImageIndex] = useState(0);
  const [previewCardAspectRatio, setPreviewCardAspectRatio] = useState(null);
  const [isPreviewLightboxOpen, setIsPreviewLightboxOpen] = useState(false);
  const previewTouchStartXRef = React.useRef(null);
  const previewTouchStartYRef = React.useRef(null);
  const [errors, setErrors] = useState({});
  const [publishedItem, setPublishedItem] = useState(null);
  const [boostPublishedModalOpen, setBoostPublishedModalOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [hasRestoredDraft, setHasRestoredDraft] = useState(() => Boolean(initialDraft && (initialDraft.title || initialDraft.category || initialDraft.price || (initialDraft.images && initialDraft.images.length > 0))));
  const [editLoadError, setEditLoadError] = useState('');
  const [editRetry, setEditRetry] = useState(0);
  const initialEditSnapshotRef = React.useRef(null);
  const isInitialEditLoadedRef = React.useRef(false);
  const isDiscardedRef = React.useRef(false);
  const pendingNavigationRef = React.useRef(null);

  const handleSaveCrop = (croppedDataUrl, targetIdx, cropConfig) => {
    if (targetIdx === null || targetIdx === undefined || targetIdx < 0 || targetIdx >= images.length) return;

    // Resolve the pristine uncropped original photo
    const localOrig = originalImages[targetIdx];
    const specOrig = editingItem?.specifications?.originalImages?.[targetIdx];
    const editImg = editingItem?.images?.[targetIdx];
    const editImgUrl = typeof editImg === 'string' ? editImg : editImg?.image_url;
    const pristineOriginal =
      (typeof localOrig === 'string' && localOrig && !localOrig.includes('placeholder') ? localOrig : null) ||
      (typeof specOrig === 'string' && specOrig && !specOrig.includes('placeholder') ? specOrig : null) ||
      (typeof editImgUrl === 'string' && editImgUrl && !editImgUrl.includes('placeholder') ? editImgUrl : null) ||
      images[targetIdx] ||
      croppedDataUrl;

    // Ensure originalImages[targetIdx] retains the pristine uncropped photo
    setOriginalImages((prev) => {
      const copy = [...(prev || [])];
      while (copy.length < images.length) {
        copy.push(images[copy.length] || pristineOriginal);
      }
      if (copy.length > images.length) {
        copy.length = images.length;
      }
      if (pristineOriginal && (!copy[targetIdx] || copy[targetIdx].includes('placeholder') || (typeof copy[targetIdx] === 'string' && copy[targetIdx].startsWith('data:image/') && typeof pristineOriginal === 'string' && !pristineOriginal.startsWith('data:image/')))) {
        copy[targetIdx] = pristineOriginal;
      }
      return copy;
    });

    // In 'full' mode (Fit to Full), the user chose to keep the full original uncropped photo.
    // Use the pristine original photo directly so it never gets removed, blanked, or bloated with base64!
    const effectiveImage = (cropConfig?.mode === 'full')
      ? pristineOriginal
      : (croppedDataUrl || pristineOriginal);

    if (!effectiveImage) {
      console.warn('[CROP] Cannot save crop: effective image is missing for index', targetIdx);
      return;
    }

    setImages((prev) => {
      const copy = [...prev];
      if (copy[targetIdx] !== undefined) {
        copy[targetIdx] = effectiveImage;
      }
      return copy;
    });
    // Invalidate stale Cover View framing for this slot when its cropped source photo changes
    setCoverViewImages((prev) => {
      if (!prev || prev[targetIdx] === undefined) return prev;
      const next = { ...prev };
      delete next[targetIdx];
      return next;
    });
    setCoverViewConfigs((prev) => {
      if (!prev || prev[targetIdx] === undefined) return prev;
      const next = { ...prev };
      delete next[targetIdx];
      return next;
    });
    if (cropConfig) {
      setSavedCropConfigs((prev) => ({
        ...prev,
        [targetIdx]: cropConfig,
      }));
      // If user chose Fit to Full or Custom Sizing, automatically set fitMode to 'contain'
      // so the complete picture is shown dynamically without cropping!
      if (cropConfig.mode === 'full' || cropConfig.mode === 'custom') {
        setPreviewFitMode('contain');
      }
    }
    setCropToastMessage(cropConfig?.mode === 'full' ? 'Photo updated to full size!' : 'Photo cropped & updated for listing!');
    setCropSuccessToast(true);
    setTimeout(() => setCropSuccessToast(false), 2800);
  };

  const handleSaveCoverView = (adjustedDataUrl, config) => {
    const targetIdx = (coverIndex >= 0 && coverIndex < images.length) ? coverIndex : 0;

    // Decoupled: Update Cover View exclusively for marketplace cards without altering the listing photos on Product Details Page!
    setCoverViewImages((prev) => ({
      ...prev,
      [targetIdx]: adjustedDataUrl,
    }));

    setCoverViewConfigs((prev) => ({
      ...prev,
      [targetIdx]: config,
    }));

    setCropToastMessage('Feed thumbnail saved!');
    setCropSuccessToast(true);
    setTimeout(() => setCropSuccessToast(false), 2800);
  };

  const handleCloseCoverModal = useCallback(() => {
    setIsCoverModalOpen(false);
  }, []);

  useEffect(() => {
    const reordered = getReorderedImages();
    const active = reordered[previewActiveImageIndex] || reordered[0];
    if (!active) return;
    let cancelled = false;
    const img = new Image();
    const handleOrientation = () => {
      if (cancelled) return;
      if (img.naturalWidth && img.naturalHeight) {
        const rawRatio = img.naturalWidth / img.naturalHeight;
        setPreviewCardAspectRatio(Math.max(0.4, Math.min(2.5, rawRatio)));
      }
    };
    img.onload = handleOrientation;
    img.src = active;
    if (img.complete && img.naturalWidth) {
      handleOrientation();
    }
    return () => {
      cancelled = true;
      img.onload = null;
    };
  }, [images, coverIndex, previewActiveImageIndex, coverViewImages]);

  const applyDraftToForm = (d) => {
    if (!d || typeof d !== 'object') return;
    if (d.title !== undefined) setTitle(d.title);
    if (d.category !== undefined) setCategory(d.category);
    if (d.price !== undefined) setPrice(String(d.price));
    if (d.condition !== undefined) setCondition(d.condition);
    if (d.description !== undefined) setDescription(d.description);
    if (d.locationSelect !== undefined) setLocationSelect(d.locationSelect);
    if (d.customLocation !== undefined) setCustomLocation(d.customLocation);
    if (d.isNegotiable !== undefined) setIsNegotiable(Boolean(d.isNegotiable));
    if (d.brand !== undefined) setBrand(d.brand);
    if (d.model !== undefined) setModel(d.model);
    if (d.usageDuration !== undefined) setUsageDuration(d.usageDuration);
    if (d.accessories !== undefined) setAccessories(d.accessories);
    if (d.projectCourse !== undefined) setProjectCourse(d.projectCourse);
    if (d.components !== undefined) setComponents(d.components);
    if (d.projectStatus !== undefined) setProjectStatus(d.projectStatus);
    if (d.gearCount !== undefined) setGearCount(d.gearCount);
    if (d.engine !== undefined) setEngine(d.engine);
    if (d.age !== undefined) setAge(d.age);
    if (d.material !== undefined) setMaterial(d.material);
    if (d.dimensions !== undefined) setDimensions(d.dimensions);
    if (d.size !== undefined) setSize(d.size);
    if (d.departmentSpec !== undefined) setDepartmentSpec(d.departmentSpec);
    if (d.author !== undefined) setAuthor(d.author);
    if (d.edition !== undefined) setEdition(d.edition);
    if (d.subject !== undefined) setSubject(d.subject);
    if (d.notesIncluded !== undefined) setNotesIncluded(d.notesIncluded);
    if (d.brokerage !== undefined) setBrokerage(String(d.brokerage));
    if (d.securityDeposit !== undefined) setSecurityDeposit(String(d.securityDeposit));
    if (d.peopleCount !== undefined) setPeopleCount(d.peopleCount);
    if (d.isBundle !== undefined) setIsBundle(Boolean(d.isBundle));
    if (Array.isArray(d.bundleItems)) setBundleItems(d.bundleItems);
    if (d.canSplitBundle !== undefined) setCanSplitBundle(Boolean(d.canSplitBundle));
    if (d.previewFitMode !== undefined) setPreviewFitMode(d.previewFitMode);
    if (Array.isArray(d.images)) {
      const gallery = [];
      const originals = [];
      d.images.forEach((entry, index) => {
        const img = typeof entry === 'string' ? entry : entry?.image_url;
        if (!img || img.includes('placeholder')) return;
        const original = d.originalImages?.[index];
        const url = typeof original === 'string' ? original : original?.image_url;
        gallery.push(img);
        originals.push(url && !url.includes('placeholder') ? url : img);
      });
      setImages(gallery);
      setOriginalImages(originals);
    }
    if (d.savedCropConfigs && typeof d.savedCropConfigs === 'object') {
      setSavedCropConfigs(d.savedCropConfigs);
    }
    if (d.coverViewConfigs && typeof d.coverViewConfigs === 'object') {
      setCoverViewConfigs(d.coverViewConfigs);
    }
    if (d.coverViewImages && typeof d.coverViewImages === 'object') {
      const cleanCoverViews = {};
      Object.entries(d.coverViewImages).forEach(([k, v]) => {
        if (v && typeof v === 'string' && !v.includes('placeholder')) {
          cleanCoverViews[k] = v;
        }
      });
      setCoverViewImages(cleanCoverViews);
    }
    if (d.coverIndex !== undefined && typeof d.coverIndex === 'number') {
      setCoverIndex(d.coverIndex);
    }
  };

  const buildItemSnapshot = useCallback((found) => {
    if (!found) return null;
    const specs = found.specifications || {};
    const standardLocs = ['Arch Gate', 'Abode Valley', 'Estancia', 'Potheri', 'Tech Park', 'Tech Park / Java Canteen', 'Java Canteen', 'Library', 'Boys Hostel', 'Girls Hostel', 'Clock Tower Area', 'UB Building Main Entrance', 'Potheri Station Area'];
    let pickupLocation = 'Arch Gate';
    if (found.pickupLocation && standardLocs.includes(found.pickupLocation)) {
      pickupLocation = found.pickupLocation;
    } else if (found.pickupLocation) {
      pickupLocation = found.pickupLocation;
    }
    const rawFoundImgs = (Array.isArray(found.images) ? found.images : (found.image ? [found.image] : []))
      .map((img) => (typeof img === 'string' ? img : (img?.image_url || '')))
      .filter((img) => typeof img === 'string' && img.trim() && !img.includes('placeholder'));
    const loadedImgs = rawFoundImgs.slice(0, MAX_IMAGES);
    const rawSavedOriginals = (Array.isArray(specs.originalImages) ? specs.originalImages : (Array.isArray(found.originalImages) ? found.originalImages : (Array.isArray(found.original_images) ? found.original_images : [])))
      .map((img) => (typeof img === 'string' ? img : (img?.image_url || '')));
    const cleanOriginals = loadedImgs.map((img, i) => {
      const orig = rawSavedOriginals[i];
      if (orig && typeof orig === 'string' && orig.trim() && !orig.includes('placeholder')) {
        return orig;
      }
      return img;
    });
    const cleanCoverViews = {};
    if (specs.coverViewImages && typeof specs.coverViewImages === 'object') {
      Object.entries(specs.coverViewImages).forEach(([k, v]) => {
        if (v && typeof v === 'string' && !v.includes('placeholder')) {
          cleanCoverViews[k] = v;
        }
      });
    }

    return {
      title: (found.title || '').trim(),
      category: found.category || '',
      price: String(found.price ?? '').trim(),
      condition: found.condition || 'Good',
      description: (found.description || found.short_description || '').trim(),
      pickupLocation: pickupLocation.trim(),
      isNegotiable: Boolean(found.negotiable ?? true),
      brand: (found.brand || specs.brand || '').trim(),
      model: (found.model || specs.model || '').trim(),
      usageDuration: (found.usageDuration || specs.usageDuration || '').trim(),
      accessories: (found.accessories || specs.accessories || '').trim(),
      gearCount: (found.gearCount || specs.gearCount || '').trim(),
      engine: (found.engine || specs.engine || '').trim(),
      age: (found.age || specs.age || '').trim(),
      material: (found.material || specs.material || '').trim(),
      dimensions: (found.dimensions || specs.dimensions || '').trim(),
      size: found.size || specs.size || 'L',
      departmentSpec: (found.departmentSpec || specs.departmentSpec || found.department || specs.department || '').trim(),
      author: (found.author || specs.author || '').trim(),
      edition: (found.edition || specs.edition || '').trim(),
      subject: (found.subject || specs.subject || '').trim(),
      notesIncluded: (found.notesIncluded || specs.notesIncluded || '').trim(),
      brokerage: (() => {
        const rawB = found.brokerage !== undefined && found.brokerage !== null ? found.brokerage : (specs.brokerage ?? '0');
        const strB = String(rawB).trim().toLowerCase();
        return (strB === 'zero' || strB === 'nil' || strB === 'none') ? '0' : String(rawB);
      })(),
      securityDeposit: (() => {
        const rawD = found.securityDeposit !== undefined && found.securityDeposit !== null ? found.securityDeposit : (specs.securityDeposit ?? '');
        const strD = String(rawD).trim().toLowerCase();
        return (strD === 'zero' || strD === 'nil' || strD === 'none') ? '0' : String(rawD);
      })(),
      peopleCount: found.peopleCount || specs.peopleCount || '1 BHK (2 Members)',
      previewFitMode: found.fitMode || found.fit_mode || specs.fitMode || 'cover',
      projectCourse: (found.projectCourse || specs.projectCourse || found.projectType || specs.projectType || '').trim(),
      components: (found.components || specs.components || '').trim(),
      projectStatus: found.projectStatus || specs.projectStatus || 'Tested & Working',
      isBundle: Boolean(specs.isBundle ?? found.isBundle),
      bundleItems: Array.isArray(specs.bundleItems || found.bundleItems) ? (specs.bundleItems || found.bundleItems) : [],
      canSplitBundle: Boolean(specs.canSplitBundle ?? found.canSplitBundle),
      images: loadedImgs,
      originalImages: cleanOriginals,
      coverIndex: 0,
      coverViewImages: cleanCoverViews,
      coverViewConfigs: (specs.coverViewConfigs && typeof specs.coverViewConfigs === 'object') ? specs.coverViewConfigs : {},
      savedCropConfigs: (specs.savedCropConfigs && typeof specs.savedCropConfigs === 'object') ? specs.savedCropConfigs : {},
    };
  }, []);

  const applyDatabaseItemToForm = (found) => {
    if (!found) return;
    const specs = found.specifications || {};

    setTitle(found.title || '');
    setCategory(found.category || '');
    setPrice(String(found.price ?? ''));
    setCondition(found.condition || 'Good');
    setDescription(found.description || found.short_description || '');

    const standardLocs = ['Arch Gate', 'Abode Valley', 'Estancia', 'Potheri', 'Tech Park', 'Tech Park / Java Canteen', 'Java Canteen', 'Library', 'Boys Hostel', 'Girls Hostel', 'Clock Tower Area', 'UB Building Main Entrance', 'Potheri Station Area'];
    if (found.pickupLocation && standardLocs.includes(found.pickupLocation)) {
      setLocationSelect(found.pickupLocation);
      setCustomLocation('');
    } else if (found.pickupLocation) {
      setLocationSelect('Custom');
      setCustomLocation(found.pickupLocation);
    } else {
      setLocationSelect('Arch Gate');
      setCustomLocation('');
    }

    setIsNegotiable(found.negotiable ?? true);

    // Reset ALL specifications unconditionally (clearing any edited values if not in original item)
    setBrand(found.brand || specs.brand || '');
    setModel(found.model || specs.model || '');
    setGearCount(found.gearCount || specs.gearCount || '');
    setEngine(found.engine || specs.engine || '');
    setAge(found.age || specs.age || '');
    setUsageDuration(found.usageDuration || specs.usageDuration || '');
    setAccessories(found.accessories || specs.accessories || '');
    setMaterial(found.material || specs.material || '');
    setDimensions(found.dimensions || specs.dimensions || '');
    setSize(found.size || specs.size || 'L');
    setDepartmentSpec(found.departmentSpec || specs.departmentSpec || found.department || specs.department || '');
    setAuthor(found.author || specs.author || '');
    setEdition(found.edition || specs.edition || '');
    setSubject(found.subject || specs.subject || '');
    setNotesIncluded(found.notesIncluded || specs.notesIncluded || '');

    const effectiveBrokerageRaw = found.brokerage !== undefined && found.brokerage !== null ? found.brokerage : specs.brokerage;
    const effectiveBrokerageLower = String(effectiveBrokerageRaw ?? '0').trim().toLowerCase();
    setBrokerage((effectiveBrokerageLower === 'zero' || effectiveBrokerageLower === 'nil' || effectiveBrokerageLower === 'none') ? '0' : String(effectiveBrokerageRaw ?? '0'));

    const effectiveDepositRaw = found.securityDeposit !== undefined && found.securityDeposit !== null ? found.securityDeposit : specs.securityDeposit;
    const effectiveDepositLower = String(effectiveDepositRaw ?? '').trim().toLowerCase();
    setSecurityDeposit((effectiveDepositLower === 'zero' || effectiveDepositLower === 'nil' || effectiveDepositLower === 'none') ? '0' : String(effectiveDepositRaw ?? ''));

    const effectivePeople = found.peopleCount || specs.peopleCount;
    setPeopleCount(effectivePeople || '1 BHK (2 Members)');

    setProjectCourse(found.projectCourse || specs.projectCourse || found.projectType || specs.projectType || '');
    setComponents(found.components || specs.components || '');
    setProjectStatus(found.projectStatus || specs.projectStatus || 'Tested & Working');
    setIsBundle(Boolean(specs.isBundle ?? found.isBundle));
    setBundleItems(Array.isArray(specs.bundleItems || found.bundleItems) ? (specs.bundleItems || found.bundleItems) : []);
    setBundleItemInput('');
    setCanSplitBundle(Boolean(specs.canSplitBundle ?? found.canSplitBundle));

    // Images and visual modes
    const rawFoundImgs = (Array.isArray(found.images) ? found.images : (found.image ? [found.image] : []))
      .map((img) => (typeof img === 'string' ? img : (img?.image_url || '')))
      .filter((img) => typeof img === 'string' && img.trim() && !img.includes('placeholder'));

    if (rawFoundImgs.length > 0) {
      const loadedImgs = rawFoundImgs.slice(0, MAX_IMAGES);
      const rawSavedOriginals = (Array.isArray(found.specifications?.originalImages) ? found.specifications.originalImages : (Array.isArray(found.originalImages) ? found.originalImages : (Array.isArray(found.original_images) ? found.original_images : [])))
        .map((img) => (typeof img === 'string' ? img : (img?.image_url || '')));
      const cleanOriginals = loadedImgs.map((img, i) => {
        const orig = rawSavedOriginals[i];
        if (orig && typeof orig === 'string' && orig.trim() && !orig.includes('placeholder')) {
          return orig;
        }
        return img;
      });

      setImages(loadedImgs);
      setOriginalImages(cleanOriginals);

      if (found.specifications?.savedCropConfigs && typeof found.specifications.savedCropConfigs === 'object') {
        setSavedCropConfigs(found.specifications.savedCropConfigs);
      } else {
        setSavedCropConfigs({});
      }
      if (found.specifications?.coverViewConfigs && typeof found.specifications.coverViewConfigs === 'object') {
        setCoverViewConfigs(found.specifications.coverViewConfigs);
      } else {
        setCoverViewConfigs({});
      }
      const cleanCoverViews = {};
      if (found.specifications?.coverViewImages && typeof found.specifications.coverViewImages === 'object') {
        Object.entries(found.specifications.coverViewImages).forEach(([k, v]) => {
          if (v && typeof v === 'string' && !v.includes('placeholder')) {
            cleanCoverViews[k] = v;
          }
        });
      }
      setCoverViewImages(cleanCoverViews);
    } else {
      setImages([]);
      setOriginalImages([]);
      setSavedCropConfigs({});
      setCoverViewConfigs({});
      setCoverViewImages({});
    }

    setPreviewFitMode(found.fitMode || found.fit_mode || specs.fitMode || 'cover');
    setCoverIndex(0);
    setCropTargetIndex(null);
    setErrors({});

    // Synchronize initial baseline snapshot
    initialEditSnapshotRef.current = buildItemSnapshot(found);
    isInitialEditLoadedRef.current = true;
  };

  useEffect(() => {
    let cancelled = false;
    if (editId) return;
    loadPublishDraftIndexedDB(currentUser?.id, null).then((indexed) => {
      if (cancelled) return;
      const cached = getInitialPublishDraft(currentUser?.id, null);
      const draft = indexed && (!cached || (indexed.updatedAt || 0) >= (cached.updatedAt || 0))
        ? indexed : cached;
      if (draft) applyDraftToForm(draft);
      setHasRestoredDraft(Boolean(draft));
    });
    return () => { cancelled = true; };
  }, [editId, currentUser?.id]);

  const hasUnsavedEdits = useMemo(() => {
    // If not in edit mode or item is still loading, never treat as unsaved edits
    if (!editId || !editingItem || !isInitialEditLoadedRef.current || !initialEditSnapshotRef.current) {
      return false;
    }
    const snap = initialEditSnapshotRef.current;
    const currentLoc = (locationSelect === 'Custom' ? customLocation : locationSelect).trim();

    if (title.trim() !== snap.title) return true;
    if (category !== snap.category) return true;
    if (price.trim() !== snap.price) return true;
    if (condition !== snap.condition) return true;
    if (description.trim() !== snap.description) return true;
    if (currentLoc !== snap.pickupLocation) return true;
    if (Boolean(isNegotiable) !== snap.isNegotiable) return true;
    if (brand.trim() !== snap.brand) return true;
    if (model.trim() !== snap.model) return true;
    if (usageDuration.trim() !== snap.usageDuration) return true;
    if (accessories.trim() !== snap.accessories) return true;
    if (gearCount.trim() !== snap.gearCount) return true;
    if (engine.trim() !== snap.engine) return true;
    if (age.trim() !== snap.age) return true;
    if (material.trim() !== snap.material) return true;
    if (dimensions.trim() !== snap.dimensions) return true;
    if (size !== snap.size) return true;
    if (departmentSpec.trim() !== snap.departmentSpec) return true;
    if (author.trim() !== snap.author) return true;
    if (edition.trim() !== snap.edition) return true;
    if (subject.trim() !== snap.subject) return true;
    if (notesIncluded.trim() !== snap.notesIncluded) return true;
    if (brokerage.trim() !== snap.brokerage) return true;
    if (securityDeposit.trim() !== snap.securityDeposit) return true;
    if (peopleCount !== snap.peopleCount) return true;
    if (previewFitMode !== snap.previewFitMode) return true;
    if (projectCourse.trim() !== snap.projectCourse) return true;
    if (components.trim() !== snap.components) return true;
    if (projectStatus !== snap.projectStatus) return true;
    if (Boolean(isBundle) !== Boolean(snap.isBundle)) return true;
    if (Boolean(canSplitBundle) !== Boolean(snap.canSplitBundle)) return true;
    if (JSON.stringify(bundleItems || []) !== JSON.stringify(snap.bundleItems || [])) return true;

    // Saved crop configs comparison
    const currentCropConfigs = savedCropConfigs || {};
    const snapCropConfigs = snap.savedCropConfigs || {};
    const currentCropKeys = Object.keys(currentCropConfigs).filter((k) => Boolean(currentCropConfigs[k]));
    const snapCropKeys = Object.keys(snapCropConfigs).filter((k) => Boolean(snapCropConfigs[k]));
    if (currentCropKeys.length !== snapCropKeys.length) return true;
    if (currentCropKeys.some((k) => JSON.stringify(currentCropConfigs[k]) !== JSON.stringify(snapCropConfigs[k]))) return true;

    // Cover selection comparison
    if (coverIndex !== (snap.coverIndex ?? 0)) return true;

    // Cover View images comparison
    const currentCoverViews = coverViewImages || {};
    const snapCoverViews = snap.coverViewImages || {};
    const currentCvKeys = Object.keys(currentCoverViews).filter((k) => Boolean(currentCoverViews[k]));
    const snapCvKeys = Object.keys(snapCoverViews).filter((k) => Boolean(snapCoverViews[k]));
    if (currentCvKeys.length !== snapCvKeys.length) return true;
    if (currentCvKeys.some((k) => currentCoverViews[k] !== snapCoverViews[k])) return true;

    // Cover View configs comparison
    const currentCvConfigs = coverViewConfigs || {};
    const snapCvConfigs = snap.coverViewConfigs || {};
    const currentCfgKeys = Object.keys(currentCvConfigs).filter((k) => Boolean(currentCvConfigs[k]));
    const snapCfgKeys = Object.keys(snapCvConfigs).filter((k) => Boolean(snapCvConfigs[k]));
    if (currentCfgKeys.length !== snapCfgKeys.length) return true;
    if (currentCfgKeys.some((k) => JSON.stringify(currentCvConfigs[k]) !== JSON.stringify(snapCvConfigs[k]))) return true;

    // Images comparison (clean non-placeholder URLs)
    const cleanCurrentImgs = (images || []).filter((img) => typeof img === 'string' && img.trim() && !img.includes('placeholder'));
    if (cleanCurrentImgs.length !== snap.images.length) return true;
    if (cleanCurrentImgs.some((img, idx) => img !== snap.images[idx])) return true;

    return false;
  }, [
    editId, editingItem, title, category, price, condition, description,
    locationSelect, customLocation, isNegotiable, brand, model, usageDuration,
    accessories, gearCount, engine, age, material, dimensions, size, departmentSpec,
    author, edition, subject, notesIncluded, brokerage, securityDeposit,
    peopleCount, previewFitMode, projectCourse, components, projectStatus,
    isBundle, bundleItems, canSplitBundle,
    savedCropConfigs, images, coverIndex, coverViewImages, coverViewConfigs,
  ]);

  const hasFormContent = Boolean(
    hasRestoredDraft ||
    title.trim() ||
    category ||
    price.trim() ||
    description.trim() ||
    customLocation.trim() ||
    brand.trim() ||
    model.trim() ||
    usageDuration.trim() ||
    accessories.trim() ||
    projectCourse.trim() ||
    components.trim() ||
    gearCount.trim() ||
    engine.trim() ||
    age.trim() ||
    material.trim() ||
    dimensions.trim() ||
    departmentSpec.trim() ||
    author.trim() ||
    edition.trim() ||
    subject.trim() ||
    notesIncluded.trim() ||
    securityDeposit.trim() ||
    isBundle ||
    (bundleItems && bundleItems.length > 0) ||
    (brokerage && brokerage !== '0') ||
    (images && images.length > 0)
  );

  const hasUnsavedChanges = Boolean(editId ? hasUnsavedEdits : hasFormContent);

  const showDiscardButton = hasUnsavedChanges;

  // Auto-save form data to storage whenever user inputs or updates details
  useEffect(() => {
    if (publishedItem) return; // Don't persist once published/updated
    if (editId && (!editingItem || !hasUnsavedEdits || !isInitialEditLoadedRef.current)) return; // Wait until editingItem loads & user actually modifies details

    // In edit mode: only auto-save if user actually has unsaved edits
    if (editId) {
      if (!hasUnsavedEdits) return;
      if (isDiscardedRef.current) {
        isDiscardedRef.current = false;
        const discardKey = `discarded_draft_${editingItem?.id || editId}`;
        try {
          localStorage.removeItem(discardKey);
          sessionStorage.removeItem(discardKey);
        } catch (e) { }
      }
    }

    // Only save if user has inputted something
    if (!hasFormContent && !editId) return;

    const draft = {
      title, category, price, condition, description,
      locationSelect, customLocation, isNegotiable,
      brand, model, usageDuration, accessories,
      projectCourse, components, projectStatus,
      gearCount, engine, age, material, dimensions, size,
      departmentSpec, author, edition, subject, notesIncluded,
      brokerage, securityDeposit, peopleCount, previewFitMode,
      isBundle, bundleItems, canSplitBundle,
      images, originalImages, savedCropConfigs, coverViewConfigs, coverViewImages, coverIndex,
      updatedAt: Date.now(),
    };

    savePublishDraft(currentUser?.id, editId ? (editingItem?.id || editId) : null, draft);
  }, [
    title, category, price, condition, description,
    locationSelect, customLocation, isNegotiable,
    brand, model, usageDuration, accessories,
    projectCourse, components, projectStatus,
    gearCount, engine, age, material, dimensions, size,
    departmentSpec, author, edition, subject, notesIncluded,
    brokerage, securityDeposit, peopleCount, previewFitMode,
    isBundle, bundleItems, canSplitBundle,
    images, originalImages, savedCropConfigs, coverViewConfigs, coverViewImages, coverIndex,
    editId, editingItem, publishedItem, currentUser?.id, hasUnsavedEdits,
  ]);

  const resetForm = () => {
    setTitle('');
    setCategory('');
    setPrice('');
    setCondition('Good');
    setDescription('');
    setLocationSelect('Arch Gate');
    setCustomLocation('');
    setIsNegotiable(true);
    setBrand('');
    setModel('');
    setUsageDuration('');
    setAccessories('');
    setProjectCourse('');
    setComponents('');
    setProjectStatus('Tested & Working');
    setGearCount('');
    setEngine('');
    setAge('');
    setMaterial('');
    setDimensions('');
    setSize('L');
    setDepartmentSpec('');
    setAuthor('');
    setEdition('');
    setSubject('');
    setNotesIncluded('');
    setBrokerage('0');
    setSecurityDeposit('');
    setPeopleCount('1 BHK (2 Members)');
    setIsBundle(false);
    setBundleItems([]);
    setBundleItemInput('');
    setCanSplitBundle(false);
    setImages([]);
    setOriginalImages([]);
    setCoverIndex(0);
    setSavedCropConfigs({});
    setCoverViewConfigs({});
    setCoverViewImages({});
    setPreviewFitMode('cover');
    setShowPreview(false);
    clearPublishDraft(currentUser?.id, editId);
    clearPublishDraft(currentUser?.id, null);
    try {
      const eId = editId || 'new';
      sessionStorage.removeItem(`srmart_publish_preview_${eId}`);
      sessionStorage.removeItem('srmart_publish_preview_new');
      const currentUrl = new URL(window.location.href);
      currentUrl.searchParams.delete('preview');
      window.history.replaceState({}, '', currentUrl.toString());
    } catch (e) { }
    setPreviewActiveImageIndex(0);
    setErrors({});
    setPublishedItem(null);
    setHasRestoredDraft(false);
    initialEditSnapshotRef.current = null;
    isInitialEditLoadedRef.current = false;
  };

  const handleSellAnotherItem = () => {
    setBoostPublishedModalOpen(false);
    setPublishedItem(null);
    setEditingItem(null);
    initialEditSnapshotRef.current = null;
    isInitialEditLoadedRef.current = false;
    if (editId) handleNav('/publish');
    else if (window.location.search) window.history.replaceState({}, '', '/publish');
    clearPublishDraft(currentUser?.id, editId);
    clearPublishDraft(currentUser?.id, null);
    resetForm();
    setShowPreview(false);
    try {
      sessionStorage.removeItem('srmart_publish_preview_new');
      if (editId) sessionStorage.removeItem(`srmart_publish_preview_${editId}`);
    } catch (e) { }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSellAnotherRef = useRef(null);
  handleSellAnotherRef.current = handleSellAnotherItem;

  useEffect(() => {
    const handleReset = () => {
      handleSellAnotherRef.current?.();
    };
    window.addEventListener('srmart_reset_publish', handleReset);
    return () => window.removeEventListener('srmart_reset_publish', handleReset);
  }, []);

  const handleDiscardEditDraft = () => {
    if (!editingItem) return;
    isDiscardedRef.current = true;
    const discardKey = `discarded_draft_${editingItem.id}`;
    try {
      localStorage.setItem(discardKey, 'true');
      sessionStorage.setItem(discardKey, 'true');
      const eId = editingItem.id || editId || 'new';
      sessionStorage.removeItem(`srmart_publish_preview_${eId}`);
      const currentUrl = new URL(window.location.href);
      currentUrl.searchParams.delete('preview');
      window.history.replaceState({}, '', currentUrl.toString());
    } catch (e) { }
    setShowPreview(false);
    clearPublishDraft(currentUser?.id, editingItem.id);
    if (editingItem.slug) clearPublishDraft(currentUser?.id, editingItem.slug);
    if (editId) clearPublishDraft(currentUser?.id, editId);
    setHasRestoredDraft(false);
    setErrors({});
    applyDatabaseItemToForm(editingItem);
  };

  const handleDiscardNewDraft = () => {
    isDiscardedRef.current = true;
    clearPublishDraft(currentUser?.id, null);
    try {
      const currentUrl = new URL(window.location.href);
      currentUrl.searchParams.delete('preview');
      window.history.replaceState({}, '', currentUrl.toString());
    } catch (e) { }
    setShowPreview(false);
    resetForm();
  };

  const handleKeepEditing = () => {
    setShowDiscardConfirmModal(false);
    pendingNavigationRef.current = null;
  };

  const handleRequestInlineDiscard = () => {
    setDiscardConfirmMode('inline');
    setShowDiscardConfirmModal(true);
  };

  const handleConfirmDiscardAndLeave = () => {
    const mode = discardConfirmMode;
    setShowDiscardConfirmModal(false);
    if (editingItem) {
      handleDiscardEditDraft();
    } else {
      handleDiscardNewDraft();
    }
    if (mode === 'inline') {
      pendingNavigationRef.current = null;
      return;
    }
    const proceed = pendingNavigationRef.current;
    pendingNavigationRef.current = null;
    if (typeof proceed === 'function') {
      proceed();
    } else {
      if (editingItem) {
        handleNav(`/product/${editingItem.slug || editingItem.id}`);
      } else {
        handleNav('/browse');
      }
    }
  };

  // Register navigation guard for browser Back and in-app navigation
  useEffect(() => {
    if (!registerNavGuard) return;

    if (hasUnsavedChanges && !isSubmitting && !publishedItem && !(editId && (!editingItem || !isInitialEditLoadedRef.current))) {
      return registerNavGuard((onConfirmLeave, targetPath) => {
        // Navigating within /publish or staying on the same route after modal history pop needs no discard confirmation
        if (targetPath && (targetPath.startsWith('/publish') || targetPath.includes('edit='))) {
          return true;
        }
        // Only intercept Preview Back-step when targetPath isn't an explicit Navbar route transition
        if (showPreview && !targetPath) {
          handleBackToEdit();
          return false;
        }
        pendingNavigationRef.current = onConfirmLeave;
        setDiscardConfirmMode('leave');
        setShowDiscardConfirmModal(true);
        return false;
      });
    } else {
      return registerNavGuard(null);
    }
  }, [registerNavGuard, hasUnsavedChanges, isSubmitting, publishedItem, editId, editingItem, showPreview]);

  // If editId changes or initial edit is loading, dismiss any accidental discard modal
  useEffect(() => {
    if (showDiscardConfirmModal && editId && (!editingItem || !isInitialEditLoadedRef.current)) {
      setShowDiscardConfirmModal(false);
      pendingNavigationRef.current = null;
    }
  }, [showDiscardConfirmModal, editId, editingItem]);

  // Prevent accidental tab close or page reload when there are unsaved edits
  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if ((hasUnsavedChanges || isSubmitting) && !publishedItem) {
        e.preventDefault();
        e.returnValue = '';
        return '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasUnsavedChanges, isSubmitting, publishedItem]);

  const discardModalRef = React.useRef(null);
  useModalFocusTrap(showDiscardConfirmModal, discardModalRef, handleKeepEditing);

  const handleCopyLink = async () => {
    if (!publishedItem) return;
    const url = `${window.location.origin}/product/${publishedItem.slug || publishedItem.id}`;
    const copied = await copyTextToClipboard(url);
    if (copied) {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  // Load existing item for Edit Mode
  useEffect(() => {
    let cancelled = false;
    setEditingItem(null);
    setEditLoadError('');
    initialEditSnapshotRef.current = null;
    isInitialEditLoadedRef.current = false;
    if (!editId || !currentUser?.id) return;

    const loadEdit = async () => {
      const item = await listingService.getListingBySlug(editId, true);
      if (cancelled) return;
      if (!item) throw new Error('This listing is no longer available to edit.');
      const sellerId = item.seller?.id || item.seller_id;
      const isOwner = Boolean(
        currentUser?.id &&
        sellerId &&
        String(currentUser.id) === String(sellerId)
      );

      if (!isOwner) {
        // Unauthorized: Cannot edit another user's listing (IDOR Protection)
        setEditingItem(null);
        try {
          sessionStorage.setItem('myspace_toast', JSON.stringify({
            type: 'error',
            title: 'Unauthorized',
            text: 'You can only edit your own listings.',
            tab: 'my-items',
          }));
        } catch (e) { }
        if (typeof onNavigate === 'function') {
          onNavigate('/browse');
        } else {
          handleNav('/browse');
        }
        return;
      }

      if (item.status === 'deleted' || item.isDeleted) {
        // Permanently deleted items cannot be edited
        setEditingItem(null);
        try {
          sessionStorage.setItem('myspace_toast', JSON.stringify({
            type: 'error',
            title: 'Listing Deleted',
            text: 'This listing has been deleted and cannot be edited.',
            tab: 'my-items',
          }));
        } catch (e) { }
        handleNav('/myspace');
        return;
      }

      const isItemPastGrace = Boolean(
        (item.status === 'sold' || item.status === 'archived') &&
        (item.specifications?.photos_purged ||
          item.photos_purged ||
          (item.auto_delete_at && new Date(item.auto_delete_at).getTime() <= Date.now()) ||
          (item.sold_at && (Date.now() - new Date(item.sold_at).getTime()) > 7 * 24 * 60 * 60 * 1000))
      );
      if (isItemPastGrace) {
        setEditingItem(null);
        try {
          sessionStorage.setItem('myspace_toast', JSON.stringify({
            type: 'error',
            title: 'Listing Expired',
            text: 'This listing has passed its 7-day post-sold period and can no longer be edited.',
            tab: 'my-items',
          }));
        } catch (e) { }
        handleNav('/myspace?tab=my-items');
        return;
      }

      const keys = [...new Set([item.id, editId, item.slug].filter(Boolean))];
      const discarded = keys.some(key => {
        try {
          return localStorage.getItem(`discarded_draft_${key}`) === 'true' ||
            sessionStorage.getItem(`discarded_draft_${key}`) === 'true';
        } catch { return false; }
      });
      let draft = null;
      if (!discarded) {
        const candidates = await Promise.all(keys.map(async key => {
          const indexed = await loadPublishDraftIndexedDB(currentUser.id, key);
          return [indexed, getInitialPublishDraft(currentUser.id, key)];
        }));
        if (cancelled) return;
        // Prefer the full IndexedDB copy for equal timestamps. Gallery length says
        // nothing about freshness because removing a photo is a valid draft edit.
        draft = candidates.flat().filter(Boolean)
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
      }
      applyDatabaseItemToForm(item);
      if (draft) applyDraftToForm(draft);
      setHasRestoredDraft(Boolean(draft));
      setEditingItem(item);
    };
    loadEdit().catch(err => {
      if (!cancelled) {
        const isMalformedUri = err instanceof URIError || String(err?.message || '').toLowerCase().includes('uri malformed');
        setEditLoadError(
          isMalformedUri
            ? 'This edit link is invalid or incomplete. Please open your listing from MySpace or Browse and try again.'
            : (err.message || 'Could not load your listing.')
        );
      }
    });
    return () => { cancelled = true; };
  }, [editId, currentUser?.id, editRetry]);

  const handleImageFiles = async (files) => {
    if (!files || files.length === 0) return;
    const emptyFile = Array.from(files).find((file) => file.size === 0);
    if (emptyFile) {
      setErrors((prev) => ({
        ...prev,
        images: 'One or more selected image files are empty (0 bytes). Please choose valid photos.',
      }));
      return;
    }
    const MAX_RAW_IMAGE_BYTES = 15 * 1024 * 1024; // 15MB ceiling
    const oversized = Array.from(files).find((file) => file.size > MAX_RAW_IMAGE_BYTES);
    if (oversized) {
      setErrors((prev) => ({
        ...prev,
        images: 'Photos must be under 15MB each. Please select a compressed or smaller image.',
      }));
      return;
    }

    const validFiles = Array.from(files).filter((file) => file.type && file.type.startsWith('image/'));

    if (validFiles.length === 0) {
      setErrors((prev) => ({ ...prev, images: 'Please select valid image files (PNG, JPG, JPEG, WEBP, HEIC).' }));
      return;
    }

    const currentCount = images.length;
    const availableSlots = MAX_IMAGES - currentCount;

    if (availableSlots <= 0) {
      setErrors((prev) => ({
        ...prev,
        images: `Maximum limit of ${MAX_IMAGES} photos reached. Remove a photo to upload another.`
      }));
      return;
    }

    let filesToProcess = validFiles;
    if (validFiles.length > availableSlots) {
      filesToProcess = validFiles.slice(0, availableSlots);
      setErrors((prev) => ({
        ...prev,
        images: `Maximum ${MAX_IMAGES} photos allowed per listing. Added ${availableSlots} of ${validFiles.length} selected photos.`
      }));
    } else {
      setErrors((prev) => ({ ...prev, images: null }));
    }

    setIsCompressing(true);
    const newItems = [];
    let failedCount = 0;
    let lastImageError = '';
    try {
      for (const file of filesToProcess) {
        try {
          // High-definition balanced compression (1600px, WebP, quality 0.85, visually lossless ~100-180KB)
          const compressed = await compressImage(file, 1600, 0.85);

          const dataUrl = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = (e) => {
              const res = e.target.result;
              if (res && typeof res === 'string' && res.length >= 50) {
                resolve(res);
              } else {
                resolve(null);
              }
            };
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(compressed);
          });

          if (dataUrl) {
            newItems.push(dataUrl);
          } else {
            failedCount++;
            lastImageError = 'Could not load one of the selected photos. Please choose a valid JPG, PNG, or WebP photo.';
          }
        } catch (singleFileErr) {
          failedCount++;
          lastImageError = singleFileErr?.message || 'Could not process selected photo. Please try a different image.';
          console.warn('Error processing single image file:', singleFileErr);
        }
      }

      if (failedCount > 0) {
        setErrors((prev) => ({
          ...prev,
          images: lastImageError || 'Some selected photos could not be loaded.',
        }));
      }

      // Batch state update: single re-render for all newly uploaded photos
      if (newItems.length > 0) {
        setImages((prev) => {
          if (prev.length === 0) {
            setCoverIndex(0);
          }
          return [...prev, ...newItems].slice(0, MAX_IMAGES);
        });
        setOriginalImages((prev) => [...prev, ...newItems].slice(0, MAX_IMAGES));
        setCoverViewImages((prev) => {
          const clean = {};
          Object.entries(prev).forEach(([k, v]) => {
            if (v && typeof v === 'string' && !v.includes('placeholder')) {
              clean[k] = v;
            }
          });
          return clean;
        });
      }
    } catch (err) {
      console.error('Error compressing selected photos:', err);
      setErrors((prev) => ({ ...prev, images: err?.message || 'Failed to load selected photos. Please try again.' }));
    } finally {
      setIsCompressing(false);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleImageFiles(e.dataTransfer.files);
    }
  };

  const handleFileInput = (e) => {
    if (e.target.files && e.target.files.length > 0) {
      handleImageFiles(e.target.files);
    }
    try {
      e.target.value = '';
    } catch { }
  };

  const removeImage = (indexToRemove) => {
    setImages((prev) => prev.filter((_, idx) => idx !== indexToRemove));
    setOriginalImages((prev) => prev.filter((_, idx) => idx !== indexToRemove));
    setSavedCropConfigs((prev) => {
      const next = {};
      Object.keys(prev).forEach((key) => {
        const k = Number(key);
        if (k < indexToRemove) {
          next[k] = prev[k];
        } else if (k > indexToRemove) {
          next[k - 1] = prev[k];
        }
      });
      return next;
    });
    setCoverViewConfigs((prev) => {
      const next = {};
      Object.keys(prev).forEach((key) => {
        const k = Number(key);
        if (k < indexToRemove) {
          next[k] = prev[k];
        } else if (k > indexToRemove) {
          next[k - 1] = prev[k];
        }
      });
      return next;
    });
    setCoverViewImages((prev) => {
      const next = {};
      Object.keys(prev).forEach((key) => {
        const k = Number(key);
        if (k < indexToRemove) {
          next[k] = prev[k];
        } else if (k > indexToRemove) {
          next[k - 1] = prev[k];
        }
      });
      return next;
    });
    setCoverIndex((prev) => {
      if (indexToRemove === prev) return 0;
      if (indexToRemove < prev) return prev - 1;
      return prev;
    });
    setErrors((prev) => ({ ...prev, images: null }));
  };

  const handleThumbDragStart = (e, index) => {
    setDraggedThumbIdx(index);
    try {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(index));
    } catch (err) { }
  };

  const handleThumbDragOver = (e, index) => {
    e.preventDefault();
    try {
      e.dataTransfer.dropEffect = 'move';
    } catch (err) { }
    if (dragOverThumbIdx !== index) {
      setDragOverThumbIdx(index);
    }
  };

  const handleThumbDragLeave = () => {
    setDragOverThumbIdx(null);
  };

  const handleThumbDragEnd = () => {
    setDraggedThumbIdx(null);
    setDragOverThumbIdx(null);
  };

  const handleThumbDrop = (e, targetIndex) => {
    e.preventDefault();
    e.stopPropagation();
    const sourceIndex = draggedThumbIdx;
    setDraggedThumbIdx(null);
    setDragOverThumbIdx(null);

    if (sourceIndex === null || sourceIndex === undefined || sourceIndex === targetIndex) return;
    if (sourceIndex < 0 || targetIndex < 0 || sourceIndex >= images.length || targetIndex >= images.length) return;

    const reorderArr = (arr, baseList = images) => {
      const copy = [...(arr || [])];
      if (baseList && Array.isArray(baseList)) {
        while (copy.length < baseList.length) {
          copy.push(baseList[copy.length]);
        }
        if (copy.length > baseList.length) {
          copy.length = baseList.length;
        }
      }
      const [moved] = copy.splice(sourceIndex, 1);
      copy.splice(targetIndex, 0, moved);
      return copy;
    };

    const remapObj = (obj) => {
      const arr = [];
      for (let i = 0; i < images.length; i++) {
        arr.push(obj[i] ?? null);
      }
      const [moved] = arr.splice(sourceIndex, 1);
      arr.splice(targetIndex, 0, moved);
      const next = {};
      arr.forEach((v, idx) => {
        if (v !== null && v !== undefined) next[idx] = v;
      });
      return next;
    };

    setImages((prev) => reorderArr(prev, images));
    setOriginalImages((prev) => reorderArr(prev, images));
    setSavedCropConfigs((prev) => remapObj(prev));
    setCoverViewImages((prev) => remapObj(prev));
    setCoverViewConfigs((prev) => remapObj(prev));

    // First photo is strictly the thumbnail
    setCoverIndex(0);
    setPreviewActiveImageIndex(0);
  };

  const getFullPhoto = (targetIdx) => {
    if (targetIdx === null || targetIdx === undefined || targetIdx < 0 || targetIdx >= images.length) return null;
    const fromOriginals = originalImages[targetIdx];
    if (fromOriginals && typeof fromOriginals === 'string' && !fromOriginals.includes('placeholder')) {
      return fromOriginals;
    }
    return images[targetIdx] || null;
  };

  const getReorderedImages = () => {
    if (!images || images.length === 0) return [];
    const safeCoverIndex = (coverIndex >= 0 && coverIndex < images.length) ? coverIndex : 0;
    const cover = images[safeCoverIndex];
    const others = images.filter((_, idx) => idx !== safeCoverIndex);
    return [cover, ...others];
  };

  const getReorderedIndices = () => {
    if (!images || images.length === 0) return [];
    const safeCoverIndex = (coverIndex >= 0 && coverIndex < images.length) ? coverIndex : 0;
    const indices = [safeCoverIndex];
    for (let i = 0; i < images.length; i++) {
      if (i !== safeCoverIndex) indices.push(i);
    }
    return indices;
  };

  const getTitleFieldInfo = (cat) => {
    switch (cat) {
      case 'Flat Deals':
        return {
          label: 'Flat / Listing Title *',
          placeholder: 'e.g. 2 BHK Semi-Furnished Flat in Estancia / Abode Valley',
          errorMsg: 'Please provide a title for this flat / listing.'
        };
      case 'Bike & Scooty':
        return {
          label: 'Bike / Scooty Title *',
          placeholder: 'e.g. TVS Jupiter 110cc / Royal Enfield Classic 350',
          errorMsg: 'Please provide a title for your bike or scooty.'
        };
      case 'Books':
        return {
          label: 'Book Title *',
          placeholder: 'e.g. Higher Engineering Mathematics - B.S. Grewal',
          errorMsg: 'Please provide the book title.'
        };
      case 'Calculators':
        return {
          label: 'Calculator Model / Title *',
          placeholder: 'e.g. Casio FX-991ES Plus Scientific Calculator',
          errorMsg: 'Please specify the calculator model.'
        };
      case 'Projects':
        return {
          label: 'Project Title *',
          placeholder: 'e.g. IoT Smart Home Automation Kit using ESP32',
          errorMsg: 'Please provide a project title.'
        };
      case 'Electronics':
        return {
          label: 'Gadget / Item Title *',
          placeholder: 'e.g. Sony WH-CH720N Wireless ANC Headphones',
          errorMsg: 'Please provide a title for this electronic item.'
        };
      case 'Furniture':
        return {
          label: 'Furniture Title *',
          placeholder: 'e.g. Ergonomic Study Chair / Foldable Study Table',
          errorMsg: 'Please provide a title for this furniture item.'
        };
      case 'Lab & Uniforms':
        return {
          label: 'Uniform / Lab Item Title *',
          placeholder: 'e.g. SRM Mechanical Lab Coat & Goggles (Size L)',
          errorMsg: 'Please provide a title for this uniform or lab item.'
        };
      case 'Hostel Essentials':
        return {
          label: 'Hostel Item Title *',
          placeholder: 'e.g. High-Density Single Bed Hostel Foam Mattress',
          errorMsg: 'Please provide a title for this hostel essential.'
        };
      case 'Flat Essentials':
        return {
          label: 'Flat Essential Title *',
          placeholder: 'e.g. Multi-tier Shoe Rack & Utensils Set',
          errorMsg: 'Please provide a title for this flat essential.'
        };
      default:
        return {
          label: 'Product Title *',
          placeholder: 'e.g. Casio FX-991ES Plus Scientific Calculator',
          errorMsg: 'Please provide a clear title.'
        };
    }
  };

  const titleFieldInfo = getTitleFieldInfo(category);

  const scrollToFirstError = (errs) => {
    if (!errs || Object.keys(errs).length === 0) return;
    const errorFieldOrder = ['general', 'images', 'title', 'category', 'price', 'brokerage', 'securityDeposit', 'location', 'description'];
    const firstKey = errorFieldOrder.find((k) => errs[k]);
    if (firstKey) {
      const scrollAttempt = (attempt = 0) => {
        const el = document.getElementById(`field-${firstKey}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          const inputEl = el.querySelector('input, textarea, select, button');
          if (inputEl && typeof inputEl.focus === 'function') {
            inputEl.focus({ preventScroll: true });
          }
        } else if (attempt < 6) {
          setTimeout(() => scrollAttempt(attempt + 1), 50);
        } else {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      };
      setTimeout(() => scrollAttempt(0), 40);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const validateForm = (shouldScroll = true) => {
    const errs = {};
    const validImages = (images || []).filter((img) => typeof img === 'string' && img.trim() && !img.includes('placeholder'));
    if (validImages.length === 0) {
      errs.images = 'At least one photo is required to list your item on the marketplace.';
    }

    const cleanText = (val) => String(val || '').replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '').trim();
    const cleanedTitle = cleanText(title);
    if (!cleanedTitle) {
      errs.title = titleFieldInfo.errorMsg;
    } else if ([...cleanedTitle].length < 2) {
      errs.title = 'Title must be at least 2 characters long.';
    } else if ([...cleanedTitle].length > 150) {
      errs.title = 'Title cannot exceed 150 characters.';
    }

    if (!category || category === 'All') {
      errs.category = 'Please select a valid category.';
    }

    const rawPrice = cleanRupeeInput(price).trim();
    if (!rawPrice) {
      errs.price = 'Please enter a valid price in ₹.';
    } else if (!/^\d+$/.test(rawPrice)) {
      errs.price = 'Please enter whole rupees only (no decimals, negative signs, or letters).';
    } else if (Number(rawPrice) < 1) {
      errs.price = 'Price must be at least ₹1.';
    } else if (Number(rawPrice) > 1000000) {
      errs.price = 'Price cannot exceed ₹10,00,000 (₹10 lakh).';
    }

    if (category === 'Flat Deals') {
      const rawBrokerage = cleanRupeeInput(brokerage).trim();
      if (rawBrokerage && !/^\d+$/.test(rawBrokerage)) {
        errs.brokerage = 'Please enter whole rupees only (no decimals, negative signs, or letters).';
      } else if (rawBrokerage && Number(rawBrokerage) > 1000000) {
        errs.brokerage = 'Brokerage cannot exceed ₹10,00,000.';
      }
      const rawDeposit = cleanRupeeInput(securityDeposit).trim();
      if (rawDeposit && !/^\d+$/.test(rawDeposit)) {
        errs.securityDeposit = 'Please enter whole rupees only (no decimals, negative signs, or letters).';
      } else if (rawDeposit && Number(rawDeposit) > 1000000) {
        errs.securityDeposit = 'Security deposit cannot exceed ₹10,00,000.';
      }
    }

    const cleanedDescription = cleanText(description);
    if (!cleanedDescription) {
      errs.description = 'Please write a brief description of your item.';
    } else if ([...cleanedDescription].length < 10) {
      errs.description = 'Description should be at least 10 characters long.';
    } else if ([...cleanedDescription].length > 3000) {
      errs.description = 'Description cannot exceed 3,000 characters.';
    }

    if (locationSelect === 'Custom' && !cleanText(customLocation)) {
      errs.location = 'Please specify your custom pickup location.';
    }

    setErrors(errs);
    const isValid = Object.keys(errs).length === 0;
    if (!isValid && shouldScroll) {
      scrollToFirstError(errs);
    }
    return { isValid, errs };
  };

  const executePublish = async () => {
    if (isSubmittingRef.current || isSubmitting) return;

    const { isValid, errs } = validateForm(false);
    if (!isValid) {
      if (showPreview) {
        setShowPreview(false);
      }
      scrollToFirstError(errs);
      return;
    }

    if (!currentUser) {
      const authErr = { general: 'Please sign in with your student account to publish an item.' };
      setErrors((prev) => ({ ...prev, ...authErr }));
      setShowPreview(false);
      scrollToFirstError(authErr);
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const offlineErr = { general: "You're offline. Please check your connection and try again." };
      setErrors((prev) => ({ ...prev, ...offlineErr }));
      setShowPreview(false);
      scrollToFirstError(offlineErr);
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {
      const reorderedImages = getReorderedImages();

      // 1. Instant local text safety check (normalize invisible formatting characters)
      const sanitizeInvisible = (v) => String(v || '').replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '').trim();
      const extraDetails = [
        brand, model, usageDuration, accessories, gearCount, engine, age, material,
        dimensions, size, departmentSpec, author, edition, subject, notesIncluded,
        locationSelect === 'Custom' ? customLocation : '', projectCourse, components, projectStatus,
        ...(isBundle ? bundleItems : []),
      ].map(sanitizeInvisible).filter(Boolean).join(', ');
      const textSafety = checkPostTextSafety({
        title: sanitizeInvisible(title),
        description: `${sanitizeInvisible(description)} ${extraDetails}`.trim(),
      });
      if (!textSafety.allowed) {
        const safetyErr = { general: textSafety.reason };
        setErrors((prev) => ({ ...prev, ...safetyErr }));
        setShowPreview(false);
        scrollToFirstError(safetyErr);
        return;
      }

      // 2. Anti-spam daily limit check (max 3 new posts per 24h)
      if (!editingItem) {
        const limitRes = await checkDailyPostLimit(currentUser.id);
        if (!limitRes.allowed) {
          const limitErr = { general: limitRes.reason };
          setErrors((prev) => ({ ...prev, ...limitErr }));
          setShowPreview(false);
          scrollToFirstError(limitErr);
          return;
        }
      }

      // 3. Server-side AI safety check (/api/moderate)
      // Skip re-moderating if editing an existing listing and title, description, details, and photos are unchanged
      const existingImgs = Array.isArray(editingItem?.images)
        ? editingItem.images.map((im) => (typeof im === 'string' ? im : im?.image_url || '')).filter(Boolean)
        : [];
      const isEditContentUnchanged = Boolean(
        editingItem &&
        sanitizeInvisible(title) === sanitizeInvisible(editingItem.title) &&
        sanitizeInvisible(description) === sanitizeInvisible(editingItem.description) &&
        !extraDetails &&
        JSON.stringify(reorderedImages) === JSON.stringify(existingImgs)
      );

      if (!isEditContentUnchanged) {
        const aiSafety = await moderateListingWithAI({
          title: sanitizeInvisible(title),
          description: sanitizeInvisible(description),
          category,
          details: extraDetails,
          images: reorderedImages,
        });
        if (!aiSafety.allowed) {
          const aiErr = { general: aiSafety.reason };
          setErrors((prev) => ({ ...prev, ...aiErr }));
          setShowPreview(false);
          scrollToFirstError(aiErr);
          return;
        }
      }
      const reorderedIndices = getReorderedIndices();
      const reorderedOriginalImages = reorderedIndices.map((idx) => originalImages[idx] || images[idx]);
      const reorderedCropConfigs = {};
      reorderedIndices.forEach((origIdx, newIdx) => {
        if (savedCropConfigs[origIdx]) {
          reorderedCropConfigs[newIdx] = savedCropConfigs[origIdx];
        }
      });

      const safeCoverIndex = (coverIndex >= 0 && coverIndex < images.length) ? coverIndex : 0;
      const cleanCoverImage = (reorderedImages.length > 0 ? reorderedImages[0] : '/images/placeholder.svg');
      const defaultImage = cleanCoverImage;

      // Remap Cover View configs & images to new reordered indices so cover view stays strictly pinned to its photo
      const reorderedCoverViewConfigs = {};
      const reorderedCoverViewImages = {};
      reorderedIndices.forEach((origIdx, newIdx) => {
        if (coverViewConfigs[origIdx]) {
          reorderedCoverViewConfigs[newIdx] = coverViewConfigs[origIdx];
        }
        if (coverViewImages[origIdx] && typeof coverViewImages[origIdx] === 'string' && !coverViewImages[origIdx].includes('placeholder')) {
          reorderedCoverViewImages[newIdx] = coverViewImages[origIdx];
        }
      });
      const customCoverViewForActive = coverViewImages[safeCoverIndex];
      if (customCoverViewForActive && typeof customCoverViewForActive === 'string' && !customCoverViewForActive.includes('placeholder')) {
        reorderedCoverViewImages[0] = customCoverViewForActive;
      }

      // Authoritative cover thumbnail: prefer custom 1:1 Cover View crop if set, otherwise uncropped cover photo
      const effectiveCoverThumbnail = (reorderedCoverViewImages[0] && typeof reorderedCoverViewImages[0] === 'string' && !reorderedCoverViewImages[0].includes('placeholder'))
        ? reorderedCoverViewImages[0]
        : cleanCoverImage;

      const finalPickupLocation = locationSelect === 'Custom'
        ? customLocation.trim()
        : locationSelect;

      // Category specific properties scoped strictly to the active category
      let categorySpecs = {};
      if (category === 'Calculators') {
        categorySpecs = {
          ...(brand && { brand }),
          ...(usageDuration && { usageDuration }),
          ...(accessories && { accessories }),
        };
      } else if (category === 'Projects') {
        categorySpecs = {
          ...(projectCourse && { projectCourse }),
          ...(components && { components }),
          ...(projectStatus && { projectStatus }),
        };
      } else if (category === 'Bike & Scooty') {
        categorySpecs = {
          ...(brand && { brand }),
          ...(gearCount && { gearCount }),
          ...(age && { age }),
          ...(engine && { engine }),
        };
      } else if (category === 'Furniture') {
        categorySpecs = {
          ...(material && { material }),
          ...(dimensions && { dimensions }),
          ...(age && { age }),
        };
      } else if (category === 'Lab & Uniforms') {
        categorySpecs = {
          ...(size && { size }),
          ...(departmentSpec && { department: departmentSpec, departmentSpec }),
          ...(usageDuration && { usageDuration }),
        };
      } else if (category === 'Books' || category === 'Textbooks & Notes') {
        categorySpecs = {
          ...(author && { author }),
          ...(edition && { edition }),
          ...(subject && { subject }),
          ...(notesIncluded && { notesIncluded }),
        };
      } else if (category === 'Electronics') {
        categorySpecs = {
          ...(brand && { brand }),
          ...(model && { model }),
          ...(usageDuration && { usageDuration }),
          ...(accessories && { accessories }),
        };
      } else if (category === 'Flat Deals') {
        categorySpecs = {
          brokerage: brokerage !== '' && !isNaN(brokerage) ? Number(brokerage) : 0,
          securityDeposit: securityDeposit !== '' && !isNaN(securityDeposit) ? Number(securityDeposit) : null,
          peopleCount,
        };
      } else {
        categorySpecs = {
          ...(brand && { brand }),
          ...(model && { model }),
          ...(usageDuration && { usageDuration }),
          ...(accessories && { accessories }),
        };
      }

      const payload = {
        title: title.trim(),
        category,
        price: Number(price),
        condition,
        description: description.trim(),
        pickupLocation: finalPickupLocation,
        negotiable: isNegotiable,
        image: effectiveCoverThumbnail,
        coverImage: effectiveCoverThumbnail,
        cover_image_url: effectiveCoverThumbnail,
        images: reorderedImages,
        fitMode: previewFitMode,
        fit_mode: previewFitMode,
        specifications: {
          fitMode: previewFitMode,
          originalImages: (reorderedOriginalImages || []).map((img) => (typeof img === 'string' && (img.startsWith('data:image/') || (!img.includes('placeholder') && img.length <= 2048)) ? img : null)),
          savedCropConfigs: reorderedCropConfigs,
          coverViewConfigs: reorderedCoverViewConfigs,
          coverViewImages: Object.fromEntries(
            Object.entries(reorderedCoverViewImages || {}).filter(([_, v]) => typeof v === 'string' && (v.startsWith('data:image/') || (!v.includes('placeholder') && v.length <= 2048)))
          ),
          coverImage: effectiveCoverThumbnail,
          originalCoverImage: cleanCoverImage,
          isBundle: Boolean(isBundle),
          bundleItems: isBundle
            ? (bundleItems || []).map((b) => String(b || '').trim()).filter(Boolean).slice(0, 12)
            : [],
          canSplitBundle: isBundle ? Boolean(canSplitBundle) : false,
          ...categorySpecs,
        },
        ...categorySpecs,
      };

      const targetEditing = editingItem;
      if (editId && !targetEditing) throw new Error('Please reload the listing before saving edits.');

      if (targetEditing) {
        payload.user_edited = true;
        payload.user_edited_at = new Date().toISOString();
        if (payload.specifications) {
          payload.specifications.user_edited = true;
          payload.specifications.user_edited_at = payload.user_edited_at;
        }

        const sellerId = targetEditing.seller?.id || targetEditing.seller_id;
        const isOwner = Boolean(
          currentUser?.id &&
          sellerId &&
          String(currentUser.id) === String(sellerId)
        );

        if (!isOwner) {
          setErrors((prev) => ({ ...prev, general: 'Unauthorized: You can only edit your own listings.' }));
          setIsSubmitting(false);
          isSubmittingRef.current = false;
          return;
        }

        // When re-listing an item marked sold, restore status to available and clear auto-delete timers.
        if (targetEditing.status === 'sold' || targetEditing.status === 'hidden') {
          payload.status = 'available';
          payload.sold_at = null;
          payload.auto_delete_at = null;
        }

        const savedRes = await updateProduct(targetEditing.id, payload);
        if (!savedRes) throw new Error('Your edit could not be confirmed. Your draft is still available.');
        unmarkListingAsDeletedLocal(targetEditing.id);
        if (targetEditing.slug) unmarkListingAsDeletedLocal(targetEditing.slug);
        setPublishedItem(savedRes);
      } else {
        const newItem = await addProduct(payload);
        if (!newItem) throw new Error('Your listing could not be confirmed. Your draft is still available.');
        setPublishedItem(newItem);
      }
      setShowPreview(false);
      try {
        const eId = editId || 'new';
        sessionStorage.removeItem(`srmart_publish_preview_${eId}`);
        const currentUrl = new URL(window.location.href);
        currentUrl.searchParams.delete('preview');
        window.history.replaceState({}, '', currentUrl.toString());
      } catch (e) { }
      // Clear draft from all storage tiers after successful publish / update
      for (const key of new Set(editId ? [editingItem?.id, editingItem?.slug, editId].filter(Boolean) : [null])) {
        clearPublishDraft(currentUser?.id, key);
      }
      setHasRestoredDraft(false);
      try {
        sessionStorage.removeItem('srmart_browse_scroll_pos');
        sessionStorage.removeItem('srmart_scroll_/browse');
        sessionStorage.removeItem('srmart_browse_visible_count');
      } catch (e) { }
    } catch (err) {
      console.error('Error publishing listing:', err);
      const normalized = normalizeError(err, 'publish');
      const errMsg = normalized.userMessage || normalized.message || 'Failed to publish listing. Please try again.';
      const generalErr = { general: errMsg };
      setErrors((prev) => ({
        ...prev,
        ...generalErr
      }));
      scrollToFirstError(generalErr);
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleSubmit = (e) => {
    if (e) e.preventDefault();
    if (isSubmittingRef.current || isSubmitting) return;
    executePublish();
  };

  const handleOpenPreview = () => {
    const { isValid } = validateForm(true);
    if (!isValid) {
      return;
    }
    setPreviewActiveImageIndex(0);
    setShowPreview(true);
    try {
      const eId = editId || 'new';
      sessionStorage.setItem(`srmart_publish_preview_${eId}`, 'true');
      const currentUrl = new URL(window.location.href);
      currentUrl.searchParams.set('preview', 'true');
      window.history.replaceState({}, '', currentUrl.toString());
    } catch (e) { }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleBackToEdit = () => {
    setShowPreview(false);
    try {
      const eId = editId || 'new';
      sessionStorage.removeItem(`srmart_publish_preview_${eId}`);
      const currentUrl = new URL(window.location.href);
      currentUrl.searchParams.delete('preview');
      window.history.replaceState({}, '', currentUrl.toString());
    } catch (e) { }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (!currentUser) {
    return (
      <div className="min-h-screen bg-off-white font-supreme pt-28 sm:pt-36 lg:pt-40 pb-28 relative flex flex-col items-center justify-center px-4 text-center">
        <div className="bg-black text-white max-w-md w-full rounded-[32px] border border-white/15 p-8 sm:p-10 shadow-2xl space-y-6 animate-fadeIn relative overflow-hidden">
          <div className="w-20 h-20 rounded-full bg-[#70D100]/20 border border-[#70D100]/50 text-[#70D100] flex items-center justify-center mx-auto text-3xl shadow-[0_0_30px_rgba(112,209,0,0.25)]">
            🔒
          </div>

          <div className="space-y-2">
            <h2 className="font-unica text-3xl uppercase tracking-wider text-white">
              Sell Item Locked
            </h2>
            <p className="text-white/70 text-sm leading-relaxed">
              Please sign in to publish your item on the SRM student marketplace.
            </p>
          </div>

          <div className="flex flex-col gap-3 pt-2">
            <button
              onClick={() => {
                try {
                  const fullPublishPath = (typeof window !== 'undefined' ? (window.location.pathname + window.location.search) : '/publish') || '/publish';
                  sessionStorage.setItem('authRedirectUrl', fullPublishPath.startsWith('/publish') ? fullPublishPath : '/publish');
                  sessionStorage.removeItem('srmart_scroll_/login');
                  sessionStorage.removeItem('srmart_scroll_/register');
                } catch (e) { }
                window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
                if (document.documentElement) document.documentElement.scrollTop = 0;
                if (document.body) document.body.scrollTop = 0;
                const root = document.getElementById('root');
                if (root) root.scrollTop = 0;
                handleNav('/login');
              }}
              className="w-full py-3.5 bg-[#70D100] text-black font-bold text-xs uppercase tracking-wider rounded-full hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-[0_0_20px_rgba(112,209,0,0.3)] hover:scale-[1.02]"
            >
              Sign In to Sell
            </button>
            <button
              onClick={() => handleNav('/')}
              className="w-full py-3 bg-white/10 text-white hover:bg-white/20 border border-white/15 font-semibold text-xs uppercase tracking-wider rounded-full transition-all cursor-pointer"
            >
              ← Back to Marketplace
            </button>
          </div>
        </div>
      </div>
    );
  }


  if (editId && !editingItem && !publishedItem) {
    return (
      <div className="min-h-screen bg-off-white font-supreme pt-28 sm:pt-36 lg:pt-40 pb-20 flex flex-col items-center justify-center px-4 text-center">
        <div className="bg-[#141612] text-white rounded-[24px] border border-white/10 p-8 sm:p-10 shadow-2xl text-center max-w-md w-full space-y-4 animate-fadeIn">
          {editLoadError ? (
            <>
              <div className="w-12 h-12 rounded-full bg-red-500/20 text-red-400 border border-red-500/30 flex items-center justify-center mx-auto text-xl">
                ✕
              </div>
              <h3 className="font-unica text-xl uppercase tracking-wider text-white">Listing Notice</h3>
              <p className="text-white/70 text-xs sm:text-sm leading-relaxed">{editLoadError}</p>
              <div className="pt-2 flex flex-col sm:flex-row gap-2.5 justify-center">
                <button
                  type="button"
                  onClick={() => setEditRetry((n) => n + 1)}
                  className="px-6 py-2.5 bg-[#70D100] hover:bg-[#7ce600] text-black font-semibold text-xs uppercase tracking-wider rounded-full transition-all cursor-pointer shadow-md hover:scale-[1.02]"
                >
                  Try Again
                </button>
                <button
                  type="button"
                  onClick={() => handleNav('/browse')}
                  className="px-6 py-2.5 bg-white/10 hover:bg-white/20 text-white font-semibold text-xs uppercase tracking-wider rounded-full transition-all cursor-pointer border border-white/15"
                >
                  Back to Browse
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="w-10 h-10 border-2 border-[#70D100] border-t-transparent rounded-full animate-spin mx-auto" />
              <p className="text-white/80 font-medium text-xs sm:text-sm">Loading listing details…</p>
            </>
          )}
        </div>
      </div>
    );
  }

  if (publishedItem) {
    return (
      <div className="fixed inset-0 z-30 bg-off-white flex flex-col justify-center items-center px-4 py-8 overflow-y-auto select-none custom-scrollbar">
        {/* Background Matrix Pattern */}
        <div className="absolute inset-x-0 top-0 h-[450px] pointer-events-none opacity-50 scale-y-[-1]">
          <img
            alt="LED matrix pattern background"
            src="/images/led-matrix.png"
            onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.style.display = 'none'; }}
            className="w-full h-full object-cover"
          />
        </div>

        <div className="relative z-10 w-full max-w-lg mx-auto my-auto">
          <div className="bg-[#141612] border border-white/10 rounded-2xl p-6 sm:p-8 text-center text-white shadow-2xl animate-fadeIn">
            {/* Simple Minimal Check Icon */}
            <div className="w-12 h-12 rounded-full bg-[#70D100]/15 text-[#70D100] border border-[#70D100]/30 flex items-center justify-center mx-auto mb-3.5 shadow-[0_0_20px_rgba(112,209,0,0.2)]">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            </div>

            {/* Title & Subtitle */}
            <h2 className="text-xl sm:text-2xl font-medium text-white tracking-tight">
              {editingItem ? 'Listing Updated' : 'Listing Published'}
            </h2>
            <p className="text-white/60 text-xs sm:text-sm mt-1 max-w-sm mx-auto">
              Your item is now live and visible to students across campus.
            </p>

            {/* Minimal Product Summary Row */}
            <div className="my-5 p-3.5 bg-black/40 rounded-xl border border-white/10 flex items-center gap-3.5 text-left">
              <div className="w-14 h-14 rounded-lg bg-black/60 border border-white/10 overflow-hidden shrink-0">
                <img
                  src={getOptimizedImageUrl(
                    publishedItem.specifications?.coverViewImages?.[0] ||
                    publishedItem.specifications?.coverViewImages?.['0'] ||
                    publishedItem.cover_image_url ||
                    publishedItem.coverImage ||
                    publishedItem.specifications?.coverImage ||
                    publishedItem.specifications?.cover_image ||
                    (publishedItem.images && publishedItem.images[0]) ||
                    publishedItem.image ||
                    '/images/placeholder.svg'
                  )}
                  alt={publishedItem.title}
                  onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.src = '/images/placeholder.svg'; }}
                  className="w-full h-full object-cover"
                />
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 text-[11px] text-white/50 mb-0.5">
                  <span className="text-[#70D100] font-medium">{publishedItem.category}</span>
                  {publishedItem.condition && <span>• {publishedItem.condition}</span>}
                </div>
                <h3 className="font-medium text-white text-sm truncate">
                  {publishedItem.title}
                </h3>
                <div className="flex items-center gap-2 mt-0.5">
                  <span className="font-unica text-base text-[#70D100] font-normal">
                    ₹{publishedItem.price}
                  </span>
                  {publishedItem.pickupLocation && (
                    <span className="text-white/40 text-xs truncate">
                      • {publishedItem.pickupLocation}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Clean Professional Action Buttons */}
            <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => handleNav(`/product/${publishedItem.slug || publishedItem.id}`)}
                className="w-full sm:w-auto px-6 py-2.5 bg-[#70D100] hover:bg-[#7ce600] text-black text-xs font-semibold uppercase tracking-wider rounded-full transition-all cursor-pointer shadow-md active:scale-95"
              >
                View Listing
              </button>

              <button
                type="button"
                onClick={handleCopyLink}
                className="w-full sm:w-auto px-5 py-2.5 bg-white/10 hover:bg-white/15 text-white text-xs font-medium uppercase tracking-wider rounded-full transition-all cursor-pointer border border-white/15 flex items-center justify-center gap-1.5 active:scale-95"
              >
                {copiedLink ? (
                  <span className="text-[#70D100]">✓ Copied</span>
                ) : (
                  <span>Share Link</span>
                )}
              </button>

              <button
                type="button"
                onClick={handleSellAnotherItem}
                className="w-full sm:w-auto px-5 py-2.5 bg-[#70D100]/15 hover:bg-[#70D100]/25 text-[#70D100] hover:text-white border border-[#70D100]/40 hover:border-[#70D100] rounded-full text-xs font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5 active:scale-95 shadow-sm"
              >
                <span>+ Sell Another Item</span>
              </button>
            </div>

            {/* Optional Post-Publish Boost Upgrade */}
            {publishedItem.status !== 'sold' && (() => {
              const activeBoost = getActiveBoostInfo(publishedItem);
              return (
                <div className="mt-4 pt-4 border-t border-white/10">
                  <button
                    type="button"
                    onClick={() => setBoostPublishedModalOpen(true)}
                    className={`w-full py-2.5 px-4 rounded-xl text-xs font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2 border ${
                      activeBoost.isActive
                        ? 'bg-[#70D100]/15 hover:bg-[#70D100]/25 text-[#70D100] border-[#70D100]/40'
                        : 'bg-amber-400/15 hover:bg-amber-400/25 text-amber-300 border-amber-400/40'
                    }`}
                  >
                    <span>⚡</span>
                    <span>
                      {activeBoost.isActive
                        ? `${activeBoost.plan.name} Active • Manage Boost`
                        : 'Sell Faster — Boost Listing (From ₹9)'}
                    </span>
                  </button>
                </div>
              );
            })()}
          </div>
        </div>

        <BoostListingModal
          isOpen={boostPublishedModalOpen}
          listing={publishedItem}
          user={currentUser}
          onClose={() => setBoostPublishedModalOpen(false)}
          onViewListing={(url) => handleNav(url)}
          onBoostSuccess={(payload, plan) => {
            const boostTier = payload?.boostTier || plan?.id;
            const boostedUntil = payload?.boostedUntil || null;
            setPublishedItem((prev) =>
              prev ? { ...prev, boost_tier: boostTier, boosted_until: boostedUntil } : prev
            );
            if (publishedItem?.id && typeof applyListingBoost === 'function') {
              applyListingBoost(publishedItem.id, { boostTier, boostedUntil });
            }
          }}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-off-white pt-safe-top-spacious sm:pt-36 lg:pt-40 pb-20 relative overflow-hidden">
      {/* Background Matrix Pattern */}
      <div className="absolute inset-x-0 top-0 h-[450px] pointer-events-none opacity-50 scale-y-[-1]">
        <img
          alt="LED matrix pattern background"
          src="/images/led-matrix.png"
          className="w-full h-full object-cover"
        />
      </div>

      <div className={`relative z-10 mx-auto px-4 sm:px-6 transition-all duration-300 ${showPreview ? 'max-w-6xl' : 'max-w-4xl'}`}>

        {/* Header (Only shown during draft mode, NOT in preview) */}
        {!showPreview && (
          <div className="text-center mb-4 sm:mb-6 pt-1 sm:pt-0 px-2">
            {editingItem && (
              <div className="flex items-center justify-start mb-3 max-w-4xl mx-auto">
                <button
                  type="button"
                  onClick={() => {
                    if (typeof window !== 'undefined' && window.history.length > 1) {
                      window.history.back();
                    } else {
                      handleNav(`/product/${editingItem.slug || editingItem.id}`);
                    }
                  }}
                  aria-label="Back"
                  className="inline-flex items-center gap-1.5 text-xs text-black/80 hover:text-black font-semibold uppercase tracking-wider transition-all cursor-pointer group py-2 px-3.5 rounded-xl bg-white hover:bg-neutral-50 active:scale-95 border border-black/10 shadow-sm"
                >
                  <span className="group-hover:-translate-x-0.5 transition-transform text-sm font-bold">←</span>
                  <span>Back</span>
                </button>
              </div>
            )}
            <h1 className="text-3xl sm:text-4xl lg:text-5xl font-medium text-black leading-tight mb-2 sm:mb-3">
              {editingItem ? 'Edit Your Listing' : (
                <>
                  Publish An <span className="text-[#3F7700]">Item</span>
                </>
              )}
            </h1>
            <p className="text-dark-grey text-base sm:text-lg max-w-xl mx-auto">
              {editingItem
                ? 'Update your product details, photos, or pricing on the SRMART marketplace.'
                : 'Create a marketplace listing to sell textbooks, calculators, lab coats, or equipment directly around campus.'}
            </p>
          </div>
        )}

        {showPreview ? (
          /* BUYER VIEW PREVIEW MODE */
          <div className="space-y-8 animate-fadeIn">
            {/* Top Quick Back Link */}
            <div className="flex items-center justify-between pb-1">
              <button
                type="button"
                onClick={handleBackToEdit}
                className="inline-flex items-center gap-1.5 text-xs text-black/60 hover:text-black font-medium transition-colors cursor-pointer"
              >
                ← Back to edit form
              </button>
              <span className="text-[11px] uppercase tracking-wider text-black/40 font-mono">
                Preview Mode
              </span>
            </div>

            {/* 12-Column Product Detail Layout (Identical to ProductDetailPage) */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
              {/* LEFT: GALLERY & THUMBNAILS (7 columns on desktop) */}
              <div className="lg:col-span-7 space-y-4">
                {/* Main Product Image */}
                {(() => {
                  const reordered = getReorderedImages();
                  const currentPreviewImg = reordered[previewActiveImageIndex] || reordered[0] || '/images/placeholder.svg';

                  return (
                    <div
                      style={
                        previewCardAspectRatio
                          ? {
                            aspectRatio: `${previewCardAspectRatio}`,
                            width: previewCardAspectRatio < 1.0
                              ? `min(100%, calc(min(82vh, 760px) * ${previewCardAspectRatio}))`
                              : previewCardAspectRatio <= 1.08
                                ? `min(100%, calc(min(75vh, 560px) * ${previewCardAspectRatio}))`
                                : `min(100%, calc(min(72vh, 520px) * ${previewCardAspectRatio}))`,
                            maxHeight: previewCardAspectRatio < 1.0 ? '82vh' : previewCardAspectRatio <= 1.08 ? '75vh' : '72vh',
                          }
                          : { maxHeight: '75vh' }
                      }
                      className={`relative mx-auto rounded-[24px] overflow-hidden bg-[#0b0d09] border border-white/15 shadow-2xl group transition-all duration-300 ease-out flex items-center justify-center cursor-zoom-in ${!previewCardAspectRatio ? 'w-full min-h-[260px] sm:min-h-[380px]' : ''
                        }`}
                      onClick={() => setIsPreviewLightboxOpen(true)}
                      onTouchStart={(e) => {
                        if (e.touches && e.touches.length === 1) {
                          previewTouchStartXRef.current = e.touches[0].clientX;
                          previewTouchStartYRef.current = e.touches[0].clientY;
                        }
                      }}
                      onTouchEnd={(e) => {
                        if (previewTouchStartXRef.current === null || !reordered || reordered.length <= 1) return;
                        const endX = e.changedTouches?.[0]?.clientX;
                        const endY = e.changedTouches?.[0]?.clientY;
                        if (typeof endX === 'number' && typeof endY === 'number') {
                          const diffX = previewTouchStartXRef.current - endX;
                          const diffY = previewTouchStartYRef.current - endY;
                          if (Math.abs(diffX) > Math.abs(diffY) && Math.abs(diffX) > 40) {
                            if (diffX > 0) {
                              setPreviewActiveImageIndex((prev) => (prev < reordered.length - 1 ? prev + 1 : prev));
                            } else {
                              setPreviewActiveImageIndex((prev) => (prev > 0 ? prev - 1 : prev));
                            }
                          }
                        }
                        previewTouchStartXRef.current = null;
                        previewTouchStartYRef.current = null;
                      }}
                    >
                      <img
                        key={currentPreviewImg}
                        src={currentPreviewImg}
                        alt={title || 'Product'}
                        fetchPriority="high"
                        decoding="async"
                        onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.src = '/images/placeholder.svg'; }}
                        onLoad={(e) => {
                          const { naturalWidth, naturalHeight } = e.target;
                          if (naturalHeight && naturalWidth) {
                            const rawRatio = naturalWidth / naturalHeight;
                            setPreviewCardAspectRatio(Math.max(0.4, Math.min(2.5, rawRatio)));
                          }
                        }}
                        className="w-full h-full object-cover block transition-all duration-300 select-none group-hover:scale-[1.015]"
                      />

                      {previewActiveImageIndex === 0 && (
                        <div className="absolute top-4 left-4 bg-[#70D100] text-black text-xs font-bold px-3 py-1 rounded-full shadow-lg flex items-center gap-1.5 uppercase tracking-wider select-none z-10">
                          <span>★</span>
                          <span>Cover Image</span>
                        </div>
                      )}

                      {/* Multiple Images Counter Pill */}
                      {reordered.length > 1 && (
                        <div className="absolute top-3.5 right-3.5 z-20 bg-black/65 backdrop-blur-md text-white/90 text-[11px] font-mono font-medium px-2.5 py-1 rounded-full border border-white/20 shadow-md pointer-events-none">
                          {previewActiveImageIndex + 1} / {reordered.length}
                        </div>
                      )}

                      {/* Forward and Backward Navigation Arrows */}
                      {reordered.length > 1 && (
                        <>
                          {previewActiveImageIndex > 0 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPreviewActiveImageIndex((prev) => (prev > 0 ? prev - 1 : 0));
                              }}
                              className="absolute left-3 sm:left-4 top-1/2 -translate-y-1/2 z-20 p-2.5 sm:p-3 rounded-full bg-black/65 hover:bg-black/90 text-white/90 hover:text-white border border-white/25 backdrop-blur-md transition-all cursor-pointer shadow-xl hover:scale-110 active:scale-95 flex items-center justify-center opacity-85 hover:opacity-100 touch-manipulation"
                              aria-label="Previous image"
                            >
                              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="15 18 9 12 15 6" />
                              </svg>
                            </button>
                          )}

                          {previewActiveImageIndex < reordered.length - 1 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPreviewActiveImageIndex((prev) => (prev < reordered.length - 1 ? prev + 1 : reordered.length - 1));
                              }}
                              className="absolute right-3 sm:right-4 top-1/2 -translate-y-1/2 z-20 p-2.5 sm:p-3 rounded-full bg-black/65 hover:bg-black/90 text-white/90 hover:text-white border border-white/25 backdrop-blur-md transition-all cursor-pointer shadow-xl hover:scale-110 active:scale-95 flex items-center justify-center opacity-85 hover:opacity-100 touch-manipulation"
                              aria-label="Next image"
                            >
                              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="9 18 15 12 9 6" />
                              </svg>
                            </button>
                          )}
                        </>
                      )}

                      {/* Expand & Zoom Pill Hint (bottom-right) */}
                      <div className="absolute bottom-3.5 right-3.5 z-10 opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity bg-black/70 backdrop-blur-md text-white text-[11px] font-semibold px-3 py-1.5 rounded-full flex items-center gap-1.5 border border-white/20 shadow-md pointer-events-none">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                          <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                        </svg>
                        <span>Expand & Zoom</span>
                      </div>

                      {/* Photo Display & Adjust Actions (bottom-left) */}
                      <div className="absolute bottom-3.5 left-3.5 z-20">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const reorderedIndices = getReorderedIndices();
                            const targetIdx = reorderedIndices[previewActiveImageIndex] ?? 0;
                            setCropTargetIndex(targetIdx);
                          }}
                          className="bg-black/80 hover:bg-[#70D100] text-white hover:text-black backdrop-blur-md px-3.5 py-1.5 rounded-full text-xs font-medium border border-white/20 flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow touch-manipulation active:scale-95"
                          title="Crop & adjust this photo"
                        >
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="6" cy="6" r="3" />
                            <circle cx="6" cy="18" r="3" />
                            <line x1="20" y1="4" x2="8.12" y2="15.88" />
                            <line x1="14.47" y1="14.48" x2="20" y2="20" />
                            <line x1="8.12" y1="8.12" x2="12" y2="12" />
                          </svg>
                          <span>Crop Photo</span>
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {/* Thumbnail Switcher Row */}
                {getReorderedImages().length > 1 && (
                  <div className="flex gap-3 overflow-x-auto py-2 px-1.5 scrollbar-none">
                    {getReorderedImages().map((img, idx) => {
                      const thumbSrc = img || '/images/placeholder.svg';
                      return (
                        <button
                          key={typeof img === 'string' && img ? `${img.slice(-30)}_${idx}` : `preview_thumb_${idx}`}
                          type="button"
                          onClick={() => setPreviewActiveImageIndex(idx)}
                          className={`relative w-20 h-20 rounded-xl overflow-hidden border-2 transition-all flex-shrink-0 cursor-pointer bg-[#0b0d09] touch-manipulation ${previewActiveImageIndex === idx
                            ? 'border-[#70D100] scale-105 shadow-md'
                            : 'border-white/15 opacity-60 hover:opacity-100'
                            }`}
                        >
                          <img
                            src={thumbSrc}
                            alt={`Thumbnail ${idx + 1}`}
                            onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.src = '/images/placeholder.svg'; }}
                            className="w-full h-full object-cover select-none"
                          />
                          {idx === 0 && (
                            <span className="absolute bottom-0 inset-x-0 z-10 block bg-black/80 text-[#70D100] text-[8px] font-bold py-0.5 text-center uppercase tracking-tighter">
                              Cover
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* RIGHT: BUYER DETAILS & INFO (5 columns on desktop) */}
              <div className="lg:col-span-5 bg-[#0f110d] rounded-2xl lg:rounded-[24px] border border-white/15 p-4 sm:p-5 lg:p-8 text-white shadow-xl lg:shadow-2xl space-y-3.5 lg:space-y-6">
                {/* Category & Condition Badges */}
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2.5 py-0.5 lg:px-3 lg:py-1 rounded-full text-[11px] lg:text-xs font-semibold uppercase tracking-wider bg-white/10 text-white/90 border border-white/20">
                    {category || 'Category'}
                  </span>

                  <span className="px-2.5 py-0.5 lg:px-3 lg:py-1 rounded-full text-[11px] lg:text-xs font-semibold uppercase tracking-wider bg-[#70D100]/20 text-[#70D100] border border-[#70D100]/40">
                    {condition}
                  </span>
                </div>

                {/* Title & Price */}
                <div>
                  <h1 className="text-xl sm:text-2xl lg:text-3xl font-semibold lg:font-medium leading-snug lg:leading-tight text-white mb-1.5 lg:mb-3">
                    {title || 'Listing Title'}
                  </h1>
                  <div className="font-unica text-3xl sm:text-4xl text-[#70D100] font-normal flex items-baseline">
                    <span>₹{price ? Number(price).toLocaleString('en-IN') : '0'}</span>
                    {category === 'Flat Deals' && (
                      <span className="text-sm text-white/70 font-sans tracking-normal ml-2 font-normal">
                        / mo (Rent)
                      </span>
                    )}
                    {isNegotiable && (
                      <span className="text-xs text-white/50 font-supreme ml-2.5 font-normal">
                        (Negotiable)
                      </span>
                    )}
                  </div>

                  {/* Flat Deals Quick Info Chips */}
                  {category === 'Flat Deals' && (
                    <div className="flex flex-wrap items-center gap-1.5 mt-2 pt-1">
                      {(brokerage !== undefined && brokerage !== null && brokerage !== '') && (
                        <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${Number(brokerage) === 0 || String(brokerage).toLowerCase().includes('zero') || String(brokerage).toLowerCase().includes('no')
                          ? 'bg-[#70D100]/20 text-[#70D100] border border-[#70D100]/40'
                          : 'bg-white/10 text-white/80 border border-white/15'
                          }`}>
                          {Number(brokerage) === 0 || String(brokerage).toLowerCase().includes('zero') || String(brokerage).toLowerCase().includes('no')
                            ? 'Zero Brokerage'
                            : !isNaN(Number(brokerage))
                              ? `Brokerage: ₹${Number(brokerage).toLocaleString('en-IN')}`
                              : brokerage}
                        </span>
                      )}
                      {(securityDeposit !== undefined && securityDeposit !== null && securityDeposit !== '') && (
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/10 text-white/80 border border-white/15">
                          Security: {Number(securityDeposit) === 0 || String(securityDeposit).toLowerCase().includes('nil') || String(securityDeposit).toLowerCase().includes('zero') || String(securityDeposit).toLowerCase().includes('no') ? 'Nil' : !isNaN(Number(securityDeposit)) ? `₹${Number(securityDeposit).toLocaleString('en-IN')}` : securityDeposit}
                        </span>
                      )}
                      {peopleCount && (
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/10 text-white/80 border border-white/15">
                          {peopleCount}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Description */}
                <div className="pt-2 border-t border-white/10 min-w-0 max-w-full">
                  <h4 className="text-[10px] lg:text-xs uppercase tracking-wider text-white/40 lg:text-white/50 mb-1 lg:mb-2 font-mono lg:font-sans font-medium">Description</h4>
                  <div className="max-h-72 sm:max-h-96 overflow-y-auto pr-1 custom-scrollbar">
                    <p className="text-xs sm:text-sm lg:text-sm text-white/80 leading-relaxed whitespace-pre-line break-words [overflow-wrap:anywhere] [word-break:break-word] max-w-full">
                      {description || 'No description provided.'}
                    </p>
                  </div>
                </div>

                {/* Seller Info Card */}
                <div className="bg-[#171914] rounded-xl lg:rounded-2xl p-2.5 sm:p-3 lg:p-4 border border-white/10 flex items-center justify-between shadow-sm">
                  <div className="flex items-center gap-2.5 lg:gap-3 min-w-0">
                    <div className="w-8 h-8 lg:w-10 lg:h-10 rounded-full bg-[#70D100]/20 text-[#70D100] font-bold text-sm lg:text-base flex items-center justify-center border border-[#70D100]/30 select-none overflow-hidden relative flex-shrink-0">
                      {currentUser?.avatar && !isGoogleAvatar(currentUser.avatar) ? (
                        <img
                          src={getOptimizedImageUrl(currentUser.avatar)}
                          alt={currentUser.name || 'Seller'}
                          className="w-full h-full object-cover"
                          onError={(e) => {
                            e.target.style.display = 'none';
                            if (e.target.nextElementSibling) {
                              e.target.nextElementSibling.style.display = 'flex';
                            }
                          }}
                        />
                      ) : null}
                      <span
                        style={{ display: currentUser?.avatar && !isGoogleAvatar(currentUser.avatar) ? 'none' : 'flex' }}
                        className="w-full h-full items-center justify-center leading-none"
                      >
                        {currentUser?.name ? currentUser.name.trim().charAt(0).toUpperCase() : 'S'}
                      </span>
                    </div>
                    <div className="min-w-0">
                      <h4 className="font-medium text-xs sm:text-sm lg:text-sm text-white truncate">{currentUser?.name || 'SRM Student'}</h4>
                      <p className="text-[10px] sm:text-xs text-white/50 truncate">
                        {(currentUser?.year && currentUser.year !== 'Student' ? currentUser.year : '—')} • {(currentUser?.department && currentUser.department !== 'Engineering' ? currentUser.department : '—')}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Core Info Badges */}
                <div className="grid grid-cols-2 gap-2 lg:gap-3 text-xs">
                  <div className="bg-[#171914] p-2.5 lg:p-3 rounded-xl border border-white/10">
                    <span className="text-[10px] lg:text-xs text-white/40 block uppercase tracking-wider lg:normal-case lg:tracking-normal">
                      {category === 'Flat Deals' ? 'Flat Location' : 'Pickup Location'}
                    </span>
                    <span className="font-medium lg:font-semibold text-xs sm:text-sm text-white truncate block mt-0.5">
                      {locationSelect === 'Custom' ? (customLocation || 'Custom Location') : locationSelect}
                    </span>
                  </div>

                  <div className="bg-[#171914] p-2.5 lg:p-3 rounded-xl border border-white/10">
                    <span className="text-[10px] lg:text-xs text-white/40 block uppercase tracking-wider lg:normal-case lg:tracking-normal">Listed Date</span>
                    <span className="font-medium lg:font-semibold text-xs sm:text-sm text-white block mt-0.5">
                      Today (Preview)
                    </span>
                  </div>
                </div>

                {/* Normal "Chat with Seller" Button (Unclickable / Disabled in Preview Mode) */}
                <div className="pt-1.5 lg:pt-2">
                  <button
                    type="button"
                    disabled
                    className="w-full py-2.5 sm:py-3 lg:py-4 bg-[#70D100] text-black font-bold lg:font-semibold text-xs sm:text-sm rounded-xl lg:rounded-[39px] uppercase tracking-wider select-none shadow-xl flex items-center justify-center gap-2 cursor-not-allowed opacity-90"
                    title="Buyer view preview: Chat is disabled in preview mode"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="lg:w-[18px] lg:h-[18px]">
                      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                    </svg>
                    <span>Chat with Seller</span>
                  </button>
                </div>
              </div>
            </div>

            {/* DYNAMIC ITEM SPECIFICATIONS TABLE (MATCHING PRODUCTDETAILPAGE) */}
            <div className="bg-white rounded-[24px] border border-black/10 p-6 sm:p-10 shadow-md text-black">
              <h3 className="text-xl sm:text-2xl font-medium text-black mb-6">
                Item Specifications
              </h3>

              <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 sm:gap-6 text-sm">
                <div>
                  <span className="text-dark-grey/60 text-xs block uppercase font-medium">Category</span>
                  <span className="font-semibold text-black">{category}</span>
                </div>

                <div>
                  <span className="text-dark-grey/60 text-xs block uppercase font-medium">Condition</span>
                  <span className="font-semibold text-black">{condition}</span>
                </div>

                <div>
                  <span className="text-dark-grey/60 text-xs block uppercase font-medium">
                    {category === 'Flat Deals' ? 'Flat Location' : 'Pickup Location'}
                  </span>
                  <span className="font-semibold text-black">
                    {locationSelect === 'Custom' ? (customLocation || 'Custom Location') : locationSelect}
                  </span>
                </div>

                {/* Dynamic Specifications according to Category */}
                {category === 'Calculators' && (
                  <>
                    {brand && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Brand</span><span className="font-semibold text-black">{brand}</span></div>}
                    {usageDuration && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Usage Duration</span><span className="font-semibold text-black">{usageDuration}</span></div>}
                    {accessories && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Accessories</span><span className="font-semibold text-black">{accessories}</span></div>}
                  </>
                )}

                {category === 'Projects' && (
                  <>
                    {projectCourse && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Project Course</span><span className="font-semibold text-black">{projectCourse}</span></div>}
                    {components && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Components</span><span className="font-semibold text-black">{components}</span></div>}
                    {projectStatus && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Project Status</span><span className="font-semibold text-black">{projectStatus}</span></div>}
                  </>
                )}

                {category === 'Bike & Scooty' && (
                  <>
                    {brand && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Brand</span><span className="font-semibold text-black">{brand}</span></div>}
                    {(engine || gearCount) && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Engine / Gears</span><span className="font-semibold text-black">{engine || gearCount}</span></div>}
                    {age && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Age</span><span className="font-semibold text-black">{age}</span></div>}
                  </>
                )}

                {category === 'Furniture' && (
                  <>
                    {material && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Material</span><span className="font-semibold text-black">{material}</span></div>}
                    {dimensions && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Dimensions</span><span className="font-semibold text-black">{dimensions}</span></div>}
                    {age && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Age</span><span className="font-semibold text-black">{age}</span></div>}
                  </>
                )}

                {category === 'Lab & Uniforms' && (
                  <>
                    {size && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Size</span><span className="font-semibold text-black">{size}</span></div>}
                    {departmentSpec && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Department</span><span className="font-semibold text-black">{departmentSpec}</span></div>}
                    {usageDuration && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Usage</span><span className="font-semibold text-black">{usageDuration}</span></div>}
                  </>
                )}

                {(category === 'Books' || category === 'Textbooks & Notes') && (
                  <>
                    {author && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Author</span><span className="font-semibold text-black">{author}</span></div>}
                    {edition && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Edition</span><span className="font-semibold text-black">{edition}</span></div>}
                    {subject && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Subject</span><span className="font-semibold text-black">{subject}</span></div>}
                    {notesIncluded && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Notes Included</span><span className="font-semibold text-black">{notesIncluded}</span></div>}
                  </>
                )}

                {category === 'Electronics' && (
                  <>
                    {brand && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Brand</span><span className="font-semibold text-black">{brand}</span></div>}
                    {model && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Model</span><span className="font-semibold text-black">{model}</span></div>}
                    {usageDuration && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Usage Duration</span><span className="font-semibold text-black">{usageDuration}</span></div>}
                    {accessories && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">Accessories</span><span className="font-semibold text-black">{accessories}</span></div>}
                  </>
                )}

                {category === 'Flat Deals' && (
                  <>
                    {(brokerage !== undefined && brokerage !== null && brokerage !== '') && (
                      <div>
                        <span className="text-dark-grey/60 text-xs block uppercase font-medium">Brokerage</span>
                        <span className="font-semibold text-black">
                          {Number(brokerage) === 0 || String(brokerage).toLowerCase().includes('zero') || String(brokerage).toLowerCase().includes('no')
                            ? 'Zero Brokerage'
                            : !isNaN(Number(brokerage))
                              ? `₹${Number(brokerage).toLocaleString('en-IN')}`
                              : brokerage}
                        </span>
                      </div>
                    )}
                    {(securityDeposit !== undefined && securityDeposit !== null && securityDeposit !== '') && (
                      <div>
                        <span className="text-dark-grey/60 text-xs block uppercase font-medium">Security Deposit</span>
                        <span className="font-semibold text-black">
                          {Number(securityDeposit) === 0 || String(securityDeposit).toLowerCase().includes('nil') || String(securityDeposit).toLowerCase().includes('zero') || String(securityDeposit).toLowerCase().includes('no')
                            ? 'Nil'
                            : !isNaN(Number(securityDeposit))
                              ? `₹${Number(securityDeposit).toLocaleString('en-IN')}`
                              : securityDeposit}
                        </span>
                      </div>
                    )}
                    {peopleCount && <div><span className="text-dark-grey/60 text-xs block uppercase font-medium">BHK Configuration</span><span className="font-semibold text-black">{peopleCount}</span></div>}
                  </>
                )}
              </div>

              {isBundle && bundleItems.length > 0 && (
                <div className="mt-4 pt-3.5 border-t border-black/10">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-dark-grey/60 text-xs uppercase font-semibold">Semester / Move-out Bundle ({bundleItems.length} items)</span>
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-black/5 text-black">
                      {canSplitBundle ? 'Will split items' : 'Complete bundle only'}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {bundleItems.map((bItem, bIdx) => (
                      <span key={`${bItem}-${bIdx}`} className="text-xs px-2.5 py-1 rounded-lg bg-black/5 border border-black/10 text-black font-medium">
                        {bItem}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* General Error Notice in Preview Mode */}
            {errors.general && (
              <div
                id="field-general"
                className="p-3.5 sm:p-4 rounded-2xl bg-[#181111] border border-red-500/40 text-white shadow-[0_10px_30px_rgba(239,68,68,0.15)] flex items-center justify-between gap-3 mt-6 animate-fadeIn"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-xl bg-red-500/20 border border-red-500/40 text-red-400 flex items-center justify-center shrink-0">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10" />
                      <line x1="12" y1="8" x2="12" y2="12" />
                      <line x1="12" y1="16" x2="12.01" y2="16" />
                    </svg>
                  </div>
                  <p className="text-xs sm:text-sm font-medium text-white/95 leading-snug">
                    {errors.general}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setErrors((prev) => ({ ...prev, general: null }))}
                  className="text-white/40 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition-colors shrink-0 cursor-pointer"
                  aria-label="Dismiss error"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            )}

            {/* Bottom Confirmation Action Bar (Moved to last, minimal, less text & neat buttons) */}
            <div className="bg-[#141612] rounded-[24px] border border-white/15 px-6 py-7 sm:px-9 sm:py-8 text-white shadow-xl flex flex-col sm:flex-row items-center justify-between gap-5 sm:gap-6 mt-8">
              <div className="text-center sm:text-left">
                <h4 className="text-xl sm:text-2xl font-medium text-white">
                  {editingItem ? 'Save changes?' : 'Publish listing?'}
                </h4>
                <p className="text-sm sm:text-base text-white/60 mt-1">
                  Everything looks ready for campus.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3.5 w-full sm:w-auto justify-center sm:justify-end shrink-0">
                {showDiscardButton && (
                  <button
                    type="button"
                    onClick={handleRequestInlineDiscard}
                    className="px-5 py-3 bg-red-500/15 hover:bg-red-500/25 text-white text-sm font-semibold rounded-full border border-red-500/30 hover:border-red-500/50 whitespace-nowrap active:scale-95 transition-all cursor-pointer flex items-center gap-2 shadow-sm group"
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="text-red-400 group-hover:text-red-300">
                      <path d="M3 6h18" />
                      <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                      <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                    </svg>
                    <span>{editingItem ? 'Discard edits' : 'Discard'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleBackToEdit}
                  className="px-6 py-3 bg-white/10 hover:bg-white/15 text-white/90 text-sm font-medium rounded-full border border-white/15 whitespace-nowrap active:scale-95 transition-all cursor-pointer"
                >
                  ← Back to Edit
                </button>

                <button
                  type="button"
                  onClick={executePublish}
                  disabled={isSubmitting}
                  className="px-7 py-3 bg-[#70D100] hover:bg-[#7ce600] text-black text-sm font-semibold rounded-full whitespace-nowrap active:scale-95 transition-all cursor-pointer shadow-md flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {isSubmitting ? (
                    <>
                      <svg className="animate-spin h-3.5 w-3.5 text-black" viewBox="0 0 24 24" fill="none">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
                      </svg>
                      <span>{editingItem ? 'Updating...' : 'Publishing...'}</span>
                    </>
                  ) : (
                    <span>{editingItem ? 'Update Listing →' : 'Publish Item →'}</span>
                  )}
                </button>
              </div>
            </div>

          </div>
        ) : (
          /* FORM STATE */
          <form onSubmit={handleSubmit} className="bg-[#0f110d] rounded-[24px] border border-white/15 p-6 sm:p-10 text-white shadow-2xl space-y-6 sm:space-y-8">

            {/* General Error Notice in Form Mode */}
            {errors.general && (
              <div
                id="field-general"
                className="p-3.5 sm:p-4 rounded-2xl bg-[#181111] border border-red-500/40 text-white shadow-[0_10px_30px_rgba(239,68,68,0.15)] flex items-center justify-between gap-3 animate-fadeIn"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-xl bg-red-500/20 border border-red-500/40 text-red-400 flex items-center justify-center shrink-0">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10" />
                      <line x1="12" y1="8" x2="12" y2="12" />
                      <line x1="12" y1="16" x2="12.01" y2="16" />
                    </svg>
                  </div>
                  <p className="text-xs sm:text-sm font-medium text-white/95 leading-snug">
                    {errors.general}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setErrors((prev) => ({ ...prev, general: null }))}
                  className="text-white/40 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition-colors shrink-0 cursor-pointer"
                  aria-label="Dismiss error"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            )}

            {/* 1. Drag & Drop Image Uploader */}
            <div id="field-images">

              <div className="flex items-center justify-between mb-2">
                <label className="block text-xs uppercase tracking-wider text-white/70 font-medium">
                  Item Photos <span className="text-white/40 normal-case font-normal">(Add up to {MAX_IMAGES} photos)</span>
                </label>
                <span className={`text-xs font-mono font-medium ${images.length >= MAX_IMAGES ? 'text-[#70D100]' : 'text-white/50'}`}>
                  {images.length} / {MAX_IMAGES} photos
                </span>
              </div>

              {images.length < MAX_IMAGES ? (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleDrop}
                  className={`relative border-2 border-dashed rounded-[16px] p-6 sm:p-8 text-center transition-all cursor-pointer ${isDragging
                    ? 'border-[#70D100] bg-[#70D100]/10'
                    : 'border-white/20 bg-[#171914] hover:border-[#70D100]/50'
                    }`}
                >
                  <input
                    type="file"
                    multiple
                    accept="image/jpeg,image/png,image/webp,image/jpg"
                    onChange={handleFileInput}
                    disabled={isCompressing}
                    className="absolute inset-0 opacity-0 cursor-pointer w-full h-full z-20"
                  />

                  <div className="flex flex-col items-center justify-center space-y-2 pointer-events-none">
                    <div className="w-12 h-12 rounded-full bg-black border border-white/10 text-[#70D100] flex items-center justify-center">
                      {isCompressing ? (
                        <svg className="animate-spin h-6 w-6 text-[#70D100]" viewBox="0 0 24 24" fill="none">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
                        </svg>
                      ) : (
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                          <circle cx="8.5" cy="8.5" r="1.5" />
                          <polyline points="21 15 16 10 5 21" />
                        </svg>
                      )}
                    </div>
                    <p className="text-sm font-medium text-white">
                      {isCompressing ? 'Compressing photos client-side...' : (
                        <>Drop photos here <span className="text-[#70D100]">or click to browse</span></>
                      )}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="border border-[#70D100]/40 bg-[#70D100]/10 rounded-[16px] p-4 text-center flex items-center justify-center gap-2 text-xs text-[#70D100] font-medium">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <polyline points="20 6 9 17 4 12"></polyline>
                  </svg>
                  <span>Maximum limit of {MAX_IMAGES} photos reached. Remove a photo to upload a different one.</span>
                </div>
              )}

              {/* Thumbnails preview, Frame Size / Fit & Custom Crop selector */}
              {images.length > 0 && (
                <div className="mt-4 space-y-3">
                  {/* Toast notification when image cropped or cover view updated */}
                  {cropSuccessToast && (
                    <div className="p-2.5 rounded-xl bg-[#70D100]/15 border border-[#70D100]/40 text-[#70D100] text-xs font-medium flex items-center gap-2 animate-fadeIn">
                      <span>✓</span>
                      <span>{cropToastMessage || 'Photo cropped & updated successfully!'}</span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-white/60">
                    <span className="flex items-center gap-1.5 text-white/80">
                      <span className="text-[#70D100] font-bold">✓</span> {images.length} of {MAX_IMAGES} photos added
                    </span>
                    <span className="text-white/60 text-[11px] select-none font-medium flex items-center gap-1">
                      <span className="text-[#70D100]">★</span> 1st photo is your thumbnail • Drag to reorder
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
                    {images.map((imgSrc, index) => {
                      const isCover = index === coverIndex;
                      const displaySrc = (isCover && coverViewImages[index]) ? coverViewImages[index] : imgSrc;
                      const hasCustomCoverView = Boolean(isCover && coverViewImages[index]);
                      const isDraggedOver = dragOverThumbIdx === index;
                      const isCurrentlyDragged = draggedThumbIdx === index;
                      return (
                        <div
                          key={typeof imgSrc === 'string' && imgSrc ? `${imgSrc.slice(-30)}_${index}` : `img_${index}`}
                          draggable={true}
                          onDragStart={(e) => handleThumbDragStart(e, index)}
                          onDragOver={(e) => handleThumbDragOver(e, index)}
                          onDragLeave={handleThumbDragLeave}
                          onDrop={(e) => handleThumbDrop(e, index)}
                          onDragEnd={handleThumbDragEnd}
                          className={`relative aspect-square rounded-2xl overflow-hidden group transition-all bg-[#0b0d09] cursor-grab active:cursor-grabbing ${isCurrentlyDragged ? 'opacity-40 scale-95 border-dashed border-white/50' : ''
                            } ${isDraggedOver ? 'ring-2 ring-[#70D100] scale-105 shadow-lg' : ''
                            } ${isCover
                              ? 'border-2 border-[#70D100] shadow-[0_0_15px_rgba(112,209,0,0.3)] scale-[1.02]'
                              : 'border border-white/15 hover:border-white/40'
                            }`}
                        >
                          <img
                            src={displaySrc}
                            alt={`Photo ${index + 1}`}
                            draggable={false}
                            onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.src = '/images/placeholder.svg'; }}
                            onClick={() => setCropTargetIndex(index)}
                            className="w-full h-full object-cover select-none transition-all duration-300 group-hover:scale-105 cursor-pointer"
                            title="Click to crop photo (drag to reorder)"
                          />

                          {/* Top Gradient for contrast (visible on mobile web app, hover-only on desktop website) */}
                          <div className="absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-black/60 to-transparent pointer-events-none z-[1] opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity duration-200" />

                          {/* Thumbnail Badge */}
                          {isCover && (
                            <div className="absolute top-2 left-2 flex items-center gap-1 z-10">
                              <div className="bg-[#70D100] text-black text-[10px] font-bold px-2 py-0.5 rounded-full shadow-md flex items-center gap-1 uppercase tracking-wider select-none">
                                <span>★</span>
                                <span>Thumbnail</span>
                              </div>
                            </div>
                          )}

                          {/* Top-Right: Remove button (visible on mobile web app, hover-only on desktop website) */}
                          <div className="absolute top-2 right-2 z-10 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity duration-200">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                removeImage(index);
                              }}
                              className="w-6 h-6 bg-black/85 hover:bg-red-600 active:bg-red-600 text-white/90 hover:text-white rounded-full flex items-center justify-center transition-colors cursor-pointer shadow border border-white/20 text-xs font-bold active:scale-95"
                              title="Remove photo"
                              aria-label="Remove photo"
                            >
                              ✕
                            </button>
                          </div>

                          {/* Bottom Gradient for contrast (visible on mobile web app, hover-only on desktop website) */}
                          <div className={`absolute inset-x-0 bottom-0 ${isCover ? 'h-20' : 'h-12'} bg-gradient-to-t from-black/90 via-black/50 to-transparent pointer-events-none z-[1] opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity duration-200`} />

                          {/* Bottom Action Bar: Visible on mobile web app, hover-only on desktop website */}
                          <div className="absolute bottom-1.5 inset-x-1.5 z-10 flex flex-col gap-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity duration-200">
                            {isCover ? (
                              <div className="flex items-center gap-1 w-full">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setIsCoverModalOpen(true);
                                  }}
                                  className={`flex-1 py-1 font-semibold text-[10px] uppercase tracking-wider rounded-lg backdrop-blur-md transition-all cursor-pointer text-center border shadow-md active:scale-95 flex items-center justify-center gap-1 ${hasCustomCoverView
                                    ? 'bg-[#70D100] text-black border-[#70D100] hover:bg-[#7ce600]'
                                    : 'bg-black/85 hover:bg-[#70D100] text-white hover:text-black border-white/20'
                                    }`}
                                  title="Adjust square framing for feed cards"
                                >
                                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4" />
                                  </svg>
                                  <span>{hasCustomCoverView ? 'Frame ✓' : 'Frame'}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setCropTargetIndex(index);
                                  }}
                                  className="py-1 px-2.5 bg-black/85 hover:bg-[#70D100] active:bg-[#70D100] text-white hover:text-black active:text-black font-semibold text-[10px] uppercase tracking-wider rounded-lg backdrop-blur-md transition-all cursor-pointer text-center border border-white/20 shadow-md active:scale-95"
                                  title="Crop photo"
                                >
                                  Crop
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1 w-full">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setCropTargetIndex(index);
                                  }}
                                  className="w-full py-1 bg-black/85 hover:bg-[#70D100] active:bg-[#70D100] text-white hover:text-black active:text-black font-semibold text-[10px] uppercase tracking-wider rounded-lg backdrop-blur-md transition-all cursor-pointer text-center border border-white/20 shadow-md active:scale-95"
                                  title="Crop photo"
                                >
                                  Crop
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {errors.images && <FieldError error={errors.images} className="mt-2" />}
            </div>

            {/* 2. Title & Category */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
              <div id="field-title">
                <label htmlFor="publish-title" className="block text-xs uppercase tracking-wider text-white/70 mb-1.5 font-medium">
                  {titleFieldInfo.label}
                </label>
                <input
                  id="publish-title"
                  type="text"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    if (errors.title) setErrors((prev) => ({ ...prev, title: null }));
                  }}
                  aria-invalid={Boolean(errors.title)}
                  aria-describedby={errors.title ? 'publish-title-error' : undefined}
                  placeholder={titleFieldInfo.placeholder}
                  className={`w-full bg-[#171914] border rounded-xl px-4 py-3 text-sm text-white placeholder:text-white/30 outline-none transition-colors ${errors.title ? 'border-red-500' : 'border-white/15 focus:border-[#70D100]'
                    }`}
                />
                {errors.title && <FieldError id="publish-title-error" error={errors.title} />}
              </div>

              <div id="field-category">
                <label className="block text-xs uppercase tracking-wider text-white/70 mb-1.5 font-medium">
                  Category *
                </label>
                <AppSelect
                  value={category}
                  placeholder="Select category..."
                  error={!!errors.category}
                  options={CATEGORIES.filter(c => c !== 'All')}
                  onChange={(newCat) => {
                    setCategory(newCat);
                    if (newCat === 'Flat Deals') {
                      if (['Like New', 'Excellent', 'Good', 'Fair', 'Used'].includes(condition)) {
                        setCondition('Furnished');
                      }
                    } else {
                      if (['Furnished', 'Semi-Furnished', 'Ultra-Furnished', 'Unfurnished'].includes(condition)) {
                        setCondition('Good');
                      }
                    }
                    if (errors.category) setErrors((prev) => ({ ...prev, category: null }));
                  }}
                />
                {errors.category && <FieldError error={errors.category} />}
              </div>
            </div>

            {/* 3. Price & Condition */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6">
              <div id="field-price">
                <label htmlFor="publish-price" className="block text-xs uppercase tracking-wider text-white/70 mb-1.5 font-medium">
                  {category === 'Flat Deals' ? 'Monthly Rent (₹ / mo) *' : 'Price (₹) *'}
                </label>
                <div className="relative">
                  <span className="absolute left-4 top-3 text-white/50 font-unica">₹</span>
                  <input
                    id="publish-price"
                    type="text"
                    inputMode="numeric"
                    maxLength={12}
                    value={formatWholeRupees(price)}
                    onChange={(e) => {
                      const cleaned = cleanRupeeInput(e.target.value);
                      setPrice(cleaned);
                      if (cleaned && !/^\d+$/.test(cleaned)) {
                        setErrors((prev) => ({ ...prev, price: 'Please enter whole rupees only (no decimals, negative signs, or letters).' }));
                      } else if (errors.price) {
                        setErrors((prev) => ({ ...prev, price: null }));
                      }
                    }}
                    aria-invalid={Boolean(errors.price)}
                    aria-describedby={errors.price ? 'publish-price-error' : undefined}
                    placeholder={category === 'Flat Deals' ? '12000' : '650'}
                    className={`w-full bg-[#171914] border rounded-xl pl-8 pr-4 py-3 text-sm text-white placeholder:text-white/30 outline-none transition-colors ${errors.price ? 'border-red-500' : 'border-white/15 focus:border-[#70D100]'
                      }`}
                  />
                </div>
                {errors.price && <FieldError id="publish-price-error" error={errors.price} />}
              </div>

              <div>
                <label className="block text-xs uppercase tracking-wider text-white/70 mb-1.5 font-medium">
                  {category === 'Flat Deals' ? 'Furnishing Condition *' : 'Condition *'}
                </label>
                {category === 'Flat Deals' ? (
                  <AppSelect
                    value={condition}
                    options={['Furnished', 'Semi-Furnished', 'Ultra-Furnished', 'Unfurnished']}
                    onChange={(val) => setCondition(val)}
                  />
                ) : (
                  <AppSelect
                    value={condition}
                    options={['Like New', 'Excellent', 'Good', 'Fair', 'Used']}
                    onChange={(val) => setCondition(val)}
                  />
                )}
              </div>

              <div id="field-location">
                <label className="block text-xs uppercase tracking-wider text-white/70 mb-1.5 font-medium">
                  {category === 'Flat Deals' ? 'Flat Location *' : 'Pickup Location *'}
                </label>
                <AppSelect
                  value={locationSelect}
                  options={[
                    { value: 'Arch Gate', label: 'Arch Gate' },
                    { value: 'Abode Valley', label: 'Abode Valley' },
                    { value: 'Estancia', label: 'Estancia Apartments' },
                    { value: 'Tech Park / Java Canteen', label: 'Tech Park / Java Canteen' },
                    { value: 'UB Building Main Entrance', label: 'UB Building Main Entrance' },
                    { value: 'Clock Tower Area', label: 'Clock Tower Area' },
                    { value: 'Boys Hostel', label: 'Boys Hostel' },
                    { value: 'Girls Hostel', label: 'Girls Hostel' },
                    { value: 'Custom', label: '✍️ Custom Location (Type below...)' },
                  ]}
                  onChange={(val) => {
                    setLocationSelect(val);
                    if (errors.location) setErrors((prev) => ({ ...prev, location: null }));
                  }}
                />

                {locationSelect === 'Custom' && (
                  <div className="mt-2.5 animate-fadeIn">
                    <input
                      type="text"
                      value={customLocation}
                      onChange={(e) => {
                        setCustomLocation(e.target.value);
                        if (errors.location) setErrors((prev) => ({ ...prev, location: null }));
                      }}
                      placeholder={category === 'Flat Deals' ? "Enter flat address / building (e.g. Abode Valley Tower 3, Estancia Block B...)" : "Enter custom location (e.g. Abode Valley Block B, Potheri Gate 1...)"}
                      className={`w-full bg-[#171914] border rounded-xl px-4 py-2.5 text-sm text-white placeholder:text-white/30 outline-none transition-colors ${errors.location ? 'border-red-500' : 'border-[#70D100]/60 focus:border-[#70D100]'
                        }`}
                    />
                  </div>
                )}
                {errors.location && <FieldError error={errors.location} />}
              </div>
            </div>

            {/* DYNAMIC CATEGORY SPECIFICATIONS */}
            {category === 'Calculators' && (
              <div className="space-y-2 animate-fadeIn">
                <label className="block text-xs uppercase tracking-wider text-[#70D100] font-mono">Category Specifications</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-[#171914] p-4 rounded-2xl border border-white/10">
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Brand</label>
                    <input type="text" value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Casio, Texas Instruments" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Usage Duration</label>
                    <input type="text" value={usageDuration} onChange={(e) => setUsageDuration(e.target.value)} placeholder="2 Semesters" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Accessories</label>
                    <input type="text" value={accessories} onChange={(e) => setAccessories(e.target.value)} placeholder="Slide cover, extra battery" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                </div>
              </div>
            )}

            {category === 'Projects' && (
              <div className="space-y-2 animate-fadeIn">
                <label className="block text-xs uppercase tracking-wider text-[#70D100] font-mono">Project Specifications</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-[#171914] p-4 rounded-2xl border border-white/10">
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Project Course</label>
                    <input type="text" value={projectCourse} onChange={(e) => setProjectCourse(e.target.value)} placeholder="Smart Sensor Project" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Hardware Components</label>
                    <input type="text" value={components} onChange={(e) => setComponents(e.target.value)} placeholder="Sensors, Display, Relay Board" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Project Status</label>
                    <AppSelect
                      size="sm"
                      value={projectStatus}
                      options={[
                        'Tested & Working',
                        'Working + Code & Report',
                        'Minor Fixes Needed',
                        'Partially Complete',
                        'Components Only'
                      ]}
                      onChange={(val) => setProjectStatus(val)}
                    />
                  </div>
                </div>
              </div>
            )}

            {category === 'Bike & Scooty' && (
              <div className="space-y-2 animate-fadeIn">
                <label className="block text-xs uppercase tracking-wider text-[#70D100] font-mono">Bike & Scooty Specifications</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-[#171914] p-4 rounded-2xl border border-white/10">
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Brand</label>
                    <input type="text" value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Hero, Honda, TVS, Yamaha, Royal Enfield" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Engine Capacity / Gears</label>
                    <input type="text" value={engine || gearCount} onChange={(e) => { setEngine(e.target.value); setGearCount(e.target.value); }} placeholder="125cc or 21-Speed" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Age</label>
                    <input type="text" value={age} onChange={(e) => setAge(e.target.value)} placeholder="1.5 Years" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                </div>
              </div>
            )}

            {category === 'Furniture' && (
              <div className="space-y-2 animate-fadeIn">
                <label className="block text-xs uppercase tracking-wider text-[#70D100] font-mono">Furniture Specifications</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-[#171914] p-4 rounded-2xl border border-white/10">
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Material</label>
                    <input type="text" value={material} onChange={(e) => setMaterial(e.target.value)} placeholder="Wood, Steel, Mesh" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Dimensions</label>
                    <input type="text" value={dimensions} onChange={(e) => setDimensions(e.target.value)} placeholder="3ft x 2ft" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Age</label>
                    <input type="text" value={age} onChange={(e) => setAge(e.target.value)} placeholder="8 Months" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                </div>
              </div>
            )}

            {category === 'Lab & Uniforms' && (
              <div className="space-y-2 animate-fadeIn">
                <label className="block text-xs uppercase tracking-wider text-[#70D100] font-mono">Uniform / Lab Specifications</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-[#171914] p-4 rounded-2xl border border-white/10">
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Size</label>
                    <AppSelect
                      size="sm"
                      value={size}
                      options={[
                        { value: 'S', label: 'Small (S)' },
                        { value: 'M', label: 'Medium (M)' },
                        { value: 'L', label: 'Large (L)' },
                        { value: 'XL', label: 'Extra Large (XL)' },
                      ]}
                      onChange={(val) => setSize(val)}
                    />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Department</label>
                    <input type="text" value={departmentSpec} onChange={(e) => setDepartmentSpec(e.target.value)} placeholder="Mechanical, Biotech, Chemistry" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Usage</label>
                    <input type="text" value={usageDuration} onChange={(e) => setUsageDuration(e.target.value)} placeholder="1 Semester" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                </div>
              </div>
            )}

            {category === 'Flat Deals' && (
              <div className="space-y-2 animate-fadeIn">
                <div className="flex items-center justify-between">
                  <label className="block text-xs uppercase tracking-wider text-[#70D100] font-mono">
                    🏢 Flat Deal Specifications
                  </label>
                  <span className="text-[11px] text-white/50">Brokerage, Security Deposit & People Count</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-[#171914] p-4 rounded-2xl border border-white/10">
                  <div>
                    <label htmlFor="publish-brokerage" className="block text-xs uppercase text-white/70 mb-1.5 font-medium">Brokerage (₹) *</label>
                    <div className="relative">
                      <span className="absolute left-3 top-2.5 text-white/40 text-xs font-unica">₹</span>
                      <input
                        id="publish-brokerage"
                        type="text"
                        inputMode="numeric"
                        maxLength={12}
                        value={formatWholeRupees(brokerage)}
                        onChange={(e) => {
                          const cleaned = cleanRupeeInput(e.target.value);
                          setBrokerage(cleaned);
                          if (cleaned && !/^\d+$/.test(cleaned)) {
                            setErrors((prev) => ({ ...prev, brokerage: 'Please enter whole rupees only (no decimals, negative signs, or letters).' }));
                          } else if (errors.brokerage) {
                            setErrors((prev) => ({ ...prev, brokerage: null }));
                          }
                        }}
                        aria-invalid={Boolean(errors.brokerage)}
                        aria-describedby={errors.brokerage ? 'publish-brokerage-error' : undefined}
                        placeholder="0"
                        className={`w-full bg-black border rounded-xl pl-7 pr-3 py-2 text-xs text-white placeholder:text-white/30 outline-none ${errors.brokerage ? 'border-red-500' : 'border-white/15 focus:border-[#70D100]'}`}
                      />
                    </div>
                    {errors.brokerage && <FieldError id="publish-brokerage-error" error={errors.brokerage} />}
                  </div>
                  <div>
                    <label htmlFor="publish-security-deposit" className="block text-xs uppercase text-white/70 mb-1.5 font-medium">Security Deposit (₹)</label>
                    <div className="relative">
                      <span className="absolute left-3 top-2.5 text-white/40 text-xs font-unica">₹</span>
                      <input
                        id="publish-security-deposit"
                        type="text"
                        inputMode="numeric"
                        maxLength={12}
                        value={formatWholeRupees(securityDeposit)}
                        onChange={(e) => {
                          const cleaned = cleanRupeeInput(e.target.value);
                          setSecurityDeposit(cleaned);
                          if (cleaned && !/^\d+$/.test(cleaned)) {
                            setErrors((prev) => ({ ...prev, securityDeposit: 'Please enter whole rupees only (no decimals, negative signs, or letters).' }));
                          } else if (errors.securityDeposit) {
                            setErrors((prev) => ({ ...prev, securityDeposit: null }));
                          }
                        }}
                        aria-invalid={Boolean(errors.securityDeposit)}
                        aria-describedby={errors.securityDeposit ? 'publish-deposit-error' : undefined}
                        placeholder="e.g. 25000"
                        className={`w-full bg-black border rounded-xl pl-7 pr-3 py-2 text-xs text-white placeholder:text-white/30 outline-none ${errors.securityDeposit ? 'border-red-500' : 'border-white/15 focus:border-[#70D100]'}`}
                      />
                    </div>
                    {errors.securityDeposit && <FieldError id="publish-deposit-error" error={errors.securityDeposit} />}
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1.5 font-medium">BHK Configuration *</label>
                    <AppSelect
                      size="sm"
                      value={peopleCount}
                      options={[
                        '1 BHK (2 Members)',
                        '2 BHK (4 Members)',
                        '2.5 BHK (5 Members)',
                        '2.75 BHK (5 Members)',
                        '3 BHK (6 Members)'
                      ]}
                      onChange={(val) => setPeopleCount(val)}
                    />
                  </div>
                </div>
              </div>
            )}

            {category === 'Electronics' && (
              <div className="space-y-2 animate-fadeIn">
                <label className="block text-xs uppercase tracking-wider text-[#70D100] font-mono">Electronics Specifications</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 bg-[#171914] p-4 rounded-2xl border border-white/10">
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Brand</label>
                    <input type="text" value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Apple, Sony, Dell, Boat" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Model</label>
                    <input type="text" value={model} onChange={(e) => setModel(e.target.value)} placeholder="e.g. WH-1000XM4, M2 Air" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Usage Duration</label>
                    <input type="text" value={usageDuration} onChange={(e) => setUsageDuration(e.target.value)} placeholder="e.g. 6 Months" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Accessories</label>
                    <input type="text" value={accessories} onChange={(e) => setAccessories(e.target.value)} placeholder="Box, Charger, Cable" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                </div>
              </div>
            )}

            {(category === 'Books' || category === 'Textbooks & Notes') && (
              <div className="space-y-2 animate-fadeIn">
                <label className="block text-xs uppercase tracking-wider text-[#70D100] font-mono">Book / Textbook Specifications</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 bg-[#171914] p-4 rounded-2xl border border-white/10">
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Author</label>
                    <input type="text" value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="e.g. RS Aggarwal, Cormen" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Edition</label>
                    <input type="text" value={edition} onChange={(e) => setEdition(e.target.value)} placeholder="e.g. 3rd Edition (2023)" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Subject / Course</label>
                    <input type="text" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="e.g. Data Structures, DSA" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                  <div>
                    <label className="block text-xs uppercase text-white/70 mb-1">Notes Included</label>
                    <input type="text" value={notesIncluded} onChange={(e) => setNotesIncluded(e.target.value)} placeholder="e.g. Yes / Handwritten notes" className="w-full bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]" />
                  </div>
                </div>
              </div>
            )}

            {/* 4. Description */}
            <div id="field-description">
              <label htmlFor="publish-description" className="block text-xs uppercase tracking-wider text-white/70 mb-1.5 font-medium">
                Description *
              </label>
              <textarea
                id="publish-description"
                rows="4"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  if (errors.description) setErrors((prev) => ({ ...prev, description: null }));
                }}
                aria-invalid={Boolean(errors.description)}
                aria-describedby={errors.description ? 'publish-description-error' : undefined}
                placeholder={
                  category === 'Flat Deals'
                    ? "Describe your flat deal (e.g. room amenities, AC/WiFi, kitchen setup, balcony, flatmates, nearby landmarks like Abode/Estancia, rules)."
                    : "Describe your item (usage duration, semester details, included accessories, reason for selling)."
                }
                className={`w-full bg-[#171914] border rounded-xl p-4 text-sm text-white placeholder:text-white/30 outline-none transition-colors resize-none custom-scrollbar min-h-[115px] ${errors.description ? 'border-red-500' : 'border-white/15 focus:border-[#70D100]'
                  }`}
              />
              {errors.description && <FieldError id="publish-description-error" error={errors.description} />}
            </div>

            {/* 4.5 Semester / Move-out Bundle */}
            <div className="bg-[#171914] p-4 rounded-xl border border-white/10 space-y-3">
              <label htmlFor="publish-is-bundle" className="flex items-start gap-3 cursor-pointer select-none">
                <input
                  type="checkbox"
                  id="publish-is-bundle"
                  checked={isBundle}
                  onChange={(e) => setIsBundle(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-[#70D100] cursor-pointer shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-xs sm:text-sm font-medium text-white flex items-center gap-2 flex-wrap">
                    <span>Semester / Move-out Bundle</span>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#70D100]/15 text-[#70D100] border border-[#70D100]/25">
                      Sell multiple items together
                    </span>
                  </div>
                  <p className="text-[11px] text-white/50 mt-0.5 leading-relaxed">
                    E.g. lab coat + safety goggles + record book, or study desk + chair. Buyers see every included item in one chat.
                  </p>
                </div>
              </label>

              {isBundle && (
                <div className="pt-2 border-t border-white/10 space-y-3">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={bundleItemInput}
                      maxLength={50}
                      onChange={(e) => setBundleItemInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          const val = bundleItemInput.trim();
                          if (val && bundleItems.length < 12 && !bundleItems.some((x) => String(x || '').toLowerCase() === val.toLowerCase())) {
                            setBundleItems((prev) => [...prev, val]);
                            setBundleItemInput('');
                          }
                        }
                      }}
                      placeholder="Add included item (e.g. Lab coat, Desk chair)"
                      className="flex-1 bg-black border border-white/15 rounded-xl px-3.5 py-2 text-xs text-white placeholder:text-white/30 outline-none focus:border-[#70D100]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const val = bundleItemInput.trim();
                        if (val && bundleItems.length < 12 && !bundleItems.some((x) => String(x || '').toLowerCase() === val.toLowerCase())) {
                          setBundleItems((prev) => [...prev, val]);
                          setBundleItemInput('');
                        }
                      }}
                      className="px-4 py-2 rounded-xl bg-[#70D100] text-black text-xs font-semibold hover:bg-[#5fb300] transition-colors shrink-0 cursor-pointer"
                    >
                      Add
                    </button>
                  </div>

                  {/* Quick semester presets */}
                  <div className="flex flex-wrap gap-1.5">
                    {['Lab Coat', 'Safety Goggles', 'Record Book', 'Drafter', 'Study Table', 'Chair', 'Calculator'].map((preset) => {
                      const already = bundleItems.some((x) => String(x || '').toLowerCase() === preset.toLowerCase());
                      return (
                        <button
                          key={preset}
                          type="button"
                          disabled={already || bundleItems.length >= 12}
                          onClick={() => {
                            if (!already && bundleItems.length < 12) {
                              setBundleItems((prev) => [...prev, preset]);
                            }
                          }}
                          className={`text-[11px] px-2.5 py-1 rounded-full border transition-colors cursor-pointer ${
                            already
                              ? 'bg-[#70D100]/15 border-[#70D100]/40 text-[#70D100] cursor-default'
                              : 'bg-black/60 border-white/15 text-white/70 hover:text-white hover:border-white/35 disabled:opacity-40'
                          }`}
                        >
                          {already ? `✓ ${preset}` : `+ ${preset}`}
                        </button>
                      );
                    })}
                  </div>

                  {bundleItems.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {bundleItems.map((item, idx) => (
                        <span
                          key={`${item}-${idx}`}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/10 border border-white/15 text-xs text-white"
                        >
                          <span>{item}</span>
                          <button
                            type="button"
                            onClick={() => setBundleItems((prev) => prev.filter((_, i) => i !== idx))}
                            aria-label={`Remove ${item}`}
                            className="text-white/50 hover:text-red-400 cursor-pointer leading-none"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  <label htmlFor="publish-can-split-bundle" className="flex items-center gap-2.5 pt-1 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      id="publish-can-split-bundle"
                      checked={canSplitBundle}
                      onChange={(e) => setCanSplitBundle(e.target.checked)}
                      className="w-4 h-4 accent-[#70D100] cursor-pointer"
                    />
                    <span className="text-xs text-white/80">
                      Open to splitting items separately if a buyer asks
                    </span>
                  </label>
                </div>
              )}
            </div>

            {/* 5. Negotiable Checkbox */}
            <div className="flex items-center gap-3 bg-[#171914] p-4 rounded-xl border border-white/10">
              <input
                type="checkbox"
                id="negotiable"
                checked={isNegotiable}
                onChange={(e) => setIsNegotiable(e.target.checked)}
                className="w-4 h-4 accent-[#70D100] cursor-pointer"
              />
              <label htmlFor="negotiable" className="text-xs sm:text-sm text-white cursor-pointer select-none">
                Price is negotiable
              </label>
            </div>

            {/* Submit & Preview CTAs */}
            <div className="pt-4 flex flex-col sm:flex-row items-stretch gap-3 sm:gap-4">
              {showDiscardButton && (
                <button
                  type="button"
                  onClick={handleRequestInlineDiscard}
                  className="order-last sm:order-first flex-1 w-full py-4 px-3 sm:px-4 bg-red-500/15 hover:bg-red-500/25 text-white border border-red-500/30 hover:border-red-500/50 rounded-[39px] text-xs sm:text-sm font-semibold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2 active:scale-95 group shadow-sm hover:shadow-[0_0_15px_rgba(239,68,68,0.2)]"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="text-red-400 group-hover:text-red-300 transition-colors">
                    <path d="M3 6h18" />
                    <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                    <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                  </svg>
                  <span className="whitespace-nowrap">{editingItem ? 'Discard edits' : 'Discard'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleOpenPreview}
                disabled={isCompressing || isSubmitting}
                className="flex-1 w-full py-4 px-3 sm:px-4 bg-white/10 hover:bg-white/20 text-white font-semibold text-xs sm:text-sm md:text-base rounded-[39px] uppercase tracking-wider transition-all cursor-pointer border border-white/20 flex items-center justify-center gap-2 shadow-lg hover:border-white/40 group active:scale-[0.99] disabled:opacity-50"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="group-hover:scale-110 transition-transform">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
                <span className="whitespace-nowrap">Preview Listing</span>
              </button>

              <button
                type="submit"
                disabled={isCompressing || isSubmitting}
                className="flex-1 w-full py-4 px-3 sm:px-4 bg-[#70D100] hover:bg-[#70D100]/90 text-black font-semibold text-xs sm:text-sm md:text-base rounded-[39px] uppercase tracking-wider transition-all cursor-pointer shadow-xl flex items-center justify-center gap-2 hover:scale-[1.01] active:scale-[0.99] disabled:opacity-50"
              >
                {isSubmitting ? (
                  <span>{editingItem ? 'Updating...' : 'Publishing...'}</span>
                ) : (
                  <>
                    <span className="whitespace-nowrap">{editingItem ? 'Save & Update Listing' : 'Publish Item'}</span>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="5" y1="12" x2="19" y2="12" />
                      <polyline points="12 5 19 12 12 19" />
                    </svg>
                  </>
                )}
              </button>
            </div>

          </form>
        )}


      </div>

      {/* Fullscreen Image Lightbox for Preview Mode */}
      <ImageLightboxModal
        isOpen={isPreviewLightboxOpen && showPreview}
        onClose={() => setIsPreviewLightboxOpen(false)}
        images={getReorderedImages()}
        initialIndex={previewActiveImageIndex}
        title={title || 'Listing Preview'}
        onIndexChange={setPreviewActiveImageIndex}
      />

      {/* Image Crop & Custom Size Modal */}
      {cropTargetIndex !== null && cropTargetIndex >= 0 && cropTargetIndex < images.length && (
        <ImageCropModal
          key={`crop_modal_${cropTargetIndex}_${getFullPhoto(cropTargetIndex) || cropTargetIndex}`}
          isOpen={true}
          imageUrl={getFullPhoto(cropTargetIndex)}
          imageIndex={cropTargetIndex}
          savedCropConfig={savedCropConfigs[cropTargetIndex] || null}
          totalImages={images.length}
          onClose={() => setCropTargetIndex(null)}
          onSaveCrop={handleSaveCrop}
        />
      )}

      {/* Cover View Adjustment Modal */}
      {isCoverModalOpen && images.length > 0 && (() => {
        const safeCoverIndex = (coverIndex >= 0 && coverIndex < images.length) ? coverIndex : 0;
        const fullCoverPhoto = getFullPhoto(safeCoverIndex);
        return (
          <CoverViewModal
            key={`cover_view_modal_${safeCoverIndex}_${fullCoverPhoto || 'cover'}`}
            isOpen={true}
            imageUrl={fullCoverPhoto}
            initialConfig={
              coverViewConfigs[safeCoverIndex] || null
            }
            onClose={handleCloseCoverModal}
            onSave={handleSaveCoverView}
          />
        );
      })()}

      {/* Discard Unsaved Changes Confirmation Modal */}
      {showDiscardConfirmModal && typeof document !== 'undefined' && createPortal(
        <div
          ref={discardModalRef}
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fadeIn"
          onClick={handleKeepEditing}
        >
          <div
            className="relative w-full max-w-[420px] bg-[#0f110d] rounded-[24px] border border-white/15 p-6 sm:p-7 text-white shadow-2xl space-y-5 text-center overflow-hidden animate-scaleUp"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Subtle Ambient Background Glow */}
            <div className="absolute -top-12 -right-12 w-36 h-36 bg-red-500/10 rounded-full blur-3xl pointer-events-none" />
            <div className="absolute -bottom-10 -left-10 w-36 h-36 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />

            {/* Warning Icon Badge */}
            <div className="mx-auto w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 text-2xl shadow-sm">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                <line x1="12" y1="9" x2="12" y2="13" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
            </div>

            {/* Content */}
            <div className="space-y-1.5">
              <h3 className="text-lg sm:text-xl font-bold text-white tracking-tight">
                Discard Unsaved Changes?
              </h3>
              <p className="text-xs sm:text-sm text-white/60 leading-relaxed max-w-sm mx-auto">
                {discardConfirmMode === 'inline'
                  ? (editingItem
                    ? 'This will revert your unsaved edits and restore the published listing details.'
                    : 'This will clear all entered details and photos from your current draft.')
                  : 'You have unsaved changes to this listing. If you leave now, your changes will be discarded and will not be saved.'}
              </p>
            </div>

            {/* Actions */}
            <div className="flex flex-col-reverse sm:flex-row items-center justify-center gap-2.5 pt-2">
              <button
                type="button"
                onClick={handleKeepEditing}
                className="w-full sm:w-auto flex-1 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 active:scale-95 text-white/90 text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer border border-white/10"
              >
                {editingItem ? 'Keep Editing' : 'Keep Changes'}
              </button>
              <button
                type="button"
                onClick={handleConfirmDiscardAndLeave}
                className="w-full sm:w-auto flex-1 px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 active:scale-95 text-white text-xs font-bold uppercase tracking-wider transition-all cursor-pointer shadow-lg flex items-center justify-center gap-1.5 border border-red-500/30"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 6h18" />
                  <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                  <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                </svg>
                <span>{discardConfirmMode === 'inline' ? (editingItem ? 'Discard Edits' : 'Discard Draft') : 'Discard & Leave'}</span>
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
