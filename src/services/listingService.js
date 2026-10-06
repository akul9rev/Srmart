import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { compressImage } from '../utils/imageCompressor';
import { sanitizeAvatar } from '../utils/avatarUtils';

export const listingService = {
  /**
   * Helper: Validate that an image URL originates from trusted storage domains
   */
  isTrustedImageUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (trimmed.startsWith('/images/')) return true;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
      const host = parsed.hostname.toLowerCase();
      const pathname = parsed.pathname.toLowerCase();
      if (host.endsWith('.supabase.co') && pathname.startsWith('/storage/v1/object/public/listing-images/')) {
        return true;
      }
      if (host === 'images.unsplash.com') return true;
      if (host === 'res.cloudinary.com' || host.endsWith('.cloudinary.com')) return true;
      return false;
    } catch {
      return false;
    }
  },

  /**
   * Fetch paginated listings with search, category filtering & sorting
   */
  async getListings({ page = 1, limit = 100, category = 'All', searchQuery = '', sortBy = 'recent' } = {}) {
    if (!isSupabaseConfigured) return { data: [], count: 0 };

    const from = (page - 1) * limit;
    const to = from + limit - 1;

    let query = supabase
      .from('listings')
      .select(
        `
        id,
        slug,
        title,
        price,
        category,
        condition,
        description,
        pickup_location,
        negotiable,
        status,
        specifications,
        created_at,
        updated_at,
        images:listing_images (
          image_url,
          sort_order
        ),
        seller:profiles!seller_id!left (
          id,
          full_name,
          year_of_study,
          department,
          avatar_url
        )
      `)
      .in('status', ['available', 'sold']);

    // Filter by Category
    if (category && category !== 'All') {
      query = query.eq('category', category);
    }

    // Filter by Search Query
    if (searchQuery && searchQuery.trim()) {
      const q = searchQuery.trim().replace(/[,()]/g, ' ').replace(/\s+/g, ' ').trim();
      if (q) {
        query = query.or(`title.ilike.%${q}%,description.ilike.%${q}%,category.ilike.%${q}%,pickup_location.ilike.%${q}%`);
      }
    }

    // Apply Sorting
    if (sortBy === 'price-asc') {
      query = query.order('price', { ascending: true });
    } else if (sortBy === 'price-desc') {
      query = query.order('price', { ascending: false });
    } else {
      query = query.order('created_at', { ascending: false });
    }

    query = query.range(from, to);

    const { data, error, count } = await query;
    if (error) throw error;

    // Transform DB snake_case to frontend camelCase
    const transformed = (data || []).map((row) => listingService.transformListing(row));
    return { data: transformed, count: count || transformed.length };
  },

  /**
   * Fetch listings belonging to a specific seller ID
   */
  async getMyListings(sellerId) {
    if (!isSupabaseConfigured || !sellerId) return [];

    const { data, error } = await supabase
      .from('listings')
      .select(
        `
        *,
        images:listing_images (
          image_url,
          sort_order
        ),
        seller:profiles!seller_id!left (
          id,
          full_name,
          year_of_study,
          department,
          avatar_url
        )
      `
      )
      .eq('seller_id', sellerId)
      .order('created_at', { ascending: false });

    if (error) throw error;
    return (data || []).map((row) => listingService.transformListing(row));
  },

  /**
   * Fetch single listing by slug or ID
   */
  async getListingBySlug(slug) {
    if (!isSupabaseConfigured || !slug) return null;

    try {
      const cleanSlug = decodeURIComponent(String(slug)).replace(/\/+$/, '').trim();
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanSlug);

      let query = supabase
        .from('listings')
        .select(
          `
          *,
          images:listing_images (
            image_url,
            sort_order
          ),
          seller:profiles!seller_id!left (
            id,
            full_name,
            year_of_study,
            department,
            avatar_url
          )
        `
        );

      if (isUuid) {
        query = query.or(`slug.eq.${cleanSlug},id.eq.${cleanSlug}`);
      } else {
        query = query.eq('slug', cleanSlug);
      }

      const { data, error } = await query.maybeSingle();

      if (error && error.code !== 'PGRST116') {
        console.warn('Supabase listing fetch notice:', error);
        return null;
      }
      return data ? listingService.transformListing(data) : null;
    } catch (err) {
      console.warn('Error fetching listing by slug:', err);
      return null;
    }
  },

  /**
   * Upload listing photos to Supabase Storage bucket 'listing-images'
   */
  async uploadImages(userId, filesOrDataUrls) {
    if (!isSupabaseConfigured || !filesOrDataUrls || filesOrDataUrls.length === 0) return [];

    const uploadedUrls = [];
    const newStoragePaths = [];

    for (let i = 0; i < filesOrDataUrls.length; i++) {
      const item = filesOrDataUrls[i];

      // If already a public HTTP URL, verify it is hosted on trusted storage
      if (typeof item === 'string' && item.startsWith('http')) {
        if (this.isTrustedImageUrl(item)) {
          uploadedUrls.push(item);
        }
        continue;
      }

      let fileToUpload;

      if (item instanceof File) {
        fileToUpload = await compressImage(item);
      } else if (typeof item === 'string' && item.startsWith('data:image')) {
        // Convert Base64 dataUrl to File blob
        try {
          const res = await fetch(item);
          const blob = await res.blob();
          if (!blob || blob.size === 0) throw new Error('Empty blob from fetch');
          const rawFile = new File([blob], `photo_${Date.now()}_${i}.webp`, { type: blob.type || 'image/webp' });
          fileToUpload = await compressImage(rawFile);
        } catch (fetchErr) {
          // Manual base64 decode fallback (handles mobile browsers where fetch(dataUrl) fails)
          try {
            const [header, b64] = item.split(',');
            const mime = (header.match(/:(.*?);/) || [])[1] || 'image/webp';
            const binary = atob(b64);
            const arr = new Uint8Array(binary.length);
            for (let j = 0; j < binary.length; j++) arr[j] = binary.charCodeAt(j);
            const blob = new Blob([arr], { type: mime });
            const rawFile = new File([blob], `photo_${Date.now()}_${i}.webp`, { type: mime });
            fileToUpload = await compressImage(rawFile);
          } catch (decodeErr) {
            console.warn('Failed to decode data URL image:', decodeErr);
          }
        }
      }

      if (!fileToUpload) continue;

      const fileName = `${userId}/${Date.now()}_${i}_${Math.random().toString(36).substring(2, 7)}.webp`;

      const { error: uploadError } = await supabase.storage
        .from('listing-images')
        .upload(fileName, fileToUpload, {
          cacheControl: '2592000',
          upsert: false,
        });

      if (uploadError) {
        console.error('Image upload error:', uploadError);
        // Clean up any newly uploaded files in this batch to prevent orphan storage leaks
        if (newStoragePaths.length > 0) {
          try {
            await supabase.storage.from('listing-images').remove(newStoragePaths);
          } catch (cleanErr) {
            console.warn('Notice cleaning up partial uploads:', cleanErr);
          }
        }
        throw new Error("Couldn't upload photos. Please check your connection and try again.");
      }

      newStoragePaths.push(fileName);

      const { data: publicUrlData } = supabase.storage
        .from('listing-images')
        .getPublicUrl(fileName);

      if (publicUrlData?.publicUrl) {
        uploadedUrls.push(publicUrlData.publicUrl);
      }
    }

    return uploadedUrls;
  },

  /**
   * Create new product listing
   */
  async createListing(sellerId, listingData) {
    if (!isSupabaseConfigured) return null;

    // Fetch active session user from Supabase
    const { data: sessionData } = await supabase.auth.getSession();
    const activeUser = sessionData?.session?.user;
    let effectiveSellerId = activeUser?.id || sellerId;

    const isUuid = effectiveSellerId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(effectiveSellerId);
    if (!isUuid) {
      effectiveSellerId = '00000000-0000-0000-0000-000000000001';
    }

    // Ensure seller profile row exists in public.profiles table (respecting email immutability)
    try {
      const { data: existingProf } = await supabase
        .from('profiles')
        .select('id')
        .eq('id', effectiveSellerId)
        .maybeSingle();

      if (!existingProf) {
        await supabase.from('profiles').insert({
          id: effectiveSellerId,
          full_name: listingData.sellerName || activeUser?.user_metadata?.full_name || 'SRM Student',
          email: activeUser?.email || `${effectiveSellerId.slice(0, 8)}@srmist.edu.in`,
          department: listingData.sellerDepartment || 'Engineering',
          year_of_study: listingData.sellerYear || 'Student',
        });
      } else {
        await supabase.from('profiles').update({
          full_name: listingData.sellerName || activeUser?.user_metadata?.full_name || 'SRM Student',
          department: listingData.sellerDepartment || 'Engineering',
          year_of_study: listingData.sellerYear || 'Student',
          updated_at: new Date().toISOString(),
        }).eq('id', effectiveSellerId);
      }
    } catch (profErr) {
      console.warn('Seller profile sync notice:', profErr);
    }

    const slug = `${(listingData.title || 'item').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString().slice(-4)}`;

    // 1. Insert into listings table
    const { data: newListing, error: insertError } = await supabase
      .from('listings')
      .insert({
        seller_id: effectiveSellerId,
        slug,
        title: listingData.title,
        category: listingData.category,
        price: Math.max(0, Number(listingData.price) || 0),
        condition: listingData.condition,
        description: listingData.description,
        pickup_location: listingData.pickupLocation,
        negotiable: listingData.negotiable ?? true,
        status: 'available',
        specifications: {
          ...(listingData.specifications || {}),
          seller_name: listingData.sellerName || activeUser?.user_metadata?.full_name || 'reck',
          seller_year: listingData.sellerYear || 'Student',
          seller_department: listingData.sellerDepartment || 'Engineering',
        },
      })
      .select()
      .single();

    if (insertError) {
      console.error('Supabase listing insert error:', insertError);
      throw insertError;
    }

    // 2. Upload photos to storage and insert into listing_images with rollback guarantee
    let finalUrls = [];
    const sourceImages = listingData.images && listingData.images.length > 0 
      ? listingData.images 
      : (listingData.image ? [listingData.image] : []);

    try {
      if (sourceImages.length > 0) {
        const imageUrls = await this.uploadImages(effectiveSellerId, sourceImages);
        if (imageUrls && imageUrls.length > 0) {
          finalUrls = imageUrls;
        }
      }

      if (finalUrls.length === 0 && listingData.image && this.isTrustedImageUrl(listingData.image)) {
        finalUrls = [listingData.image];
      } else if (finalUrls.length === 0) {
        finalUrls = ['/images/placeholder.svg'];
      }

      const imageRecords = finalUrls.slice(0, 5).map((url, index) => ({
        listing_id: newListing.id,
        image_url: url,
        sort_order: index,
      }));

      const { error: imgInsertError } = await supabase.from('listing_images').insert(imageRecords);
      if (imgInsertError) throw imgInsertError;

      // 3. Upload and persist original uncropped images if provided in specifications
      if (listingData.specifications?.originalImages && Array.isArray(listingData.specifications.originalImages)) {
        try {
          const originalUrls = await this.uploadImages(effectiveSellerId, listingData.specifications.originalImages);
          if (originalUrls && originalUrls.length > 0) {
            await supabase.from('listings').update({
              specifications: {
                ...(newListing.specifications || {}),
                originalImages: originalUrls,
                savedCropConfigs: listingData.specifications.savedCropConfigs || {},
              }
            }).eq('id', newListing.id);
          }
        } catch (origErr) {
          console.warn('Original photos storage upload notice:', origErr);
        }
      }
    } catch (step2Err) {
      console.error('Image handling failed during listing creation:', step2Err);
      // Roll back the newly created listing row to prevent orphaned headless listings
      try {
        await supabase.from('listings').delete().eq('id', newListing.id);
      } catch (delErr) {
        console.warn('Listing rollback notice:', delErr);
      }
      throw step2Err;
    }

    // 3. Hydrate complete listing from DB
    return this.getListingBySlug(newListing.id);
  },

  /**
   * Update existing listing details
   */
  async updateListing(listingId, updatedFields) {
    if (!isSupabaseConfigured || !listingId) return null;

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(listingId);
    if (!isUuid) return null;

    // 1. Process and upload updated images if provided
    if (updatedFields.images && updatedFields.images.length > 0) {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const activeUser = sessionData?.session?.user;
        if (activeUser?.id) {
          // Fetch existing listing images before replacing to detect orphaned/removed photos
          const { data: existingImgRows } = await supabase
            .from('listing_images')
            .select('image_url')
            .eq('listing_id', listingId);

          const finalUrls = await this.uploadImages(activeUser.id, updatedFields.images);
          if (finalUrls && finalUrls.length > 0) {
            await supabase.from('listing_images').delete().eq('listing_id', listingId);
            const imageRecords = finalUrls.slice(0, 5).map((url, index) => ({
              listing_id: listingId,
              image_url: url,
              sort_order: index,
            }));
            const { error: imgInsertErr } = await supabase.from('listing_images').insert(imageRecords);
            if (imgInsertErr) throw imgInsertErr;

            // Safely clean up old physical storage files that are no longer part of this listing
            if (Array.isArray(existingImgRows) && existingImgRows.length > 0) {
              const marker = '/storage/v1/object/public/listing-images/';
              const finalUrlsSet = new Set(finalUrls);
              const expectedPrefix = `${activeUser.id}/`;
              const storagePathsToRemove = [];

              existingImgRows.forEach((row) => {
                const url = row?.image_url;
                if (url && typeof url === 'string' && !finalUrlsSet.has(url)) {
                  let cleanPath = null;
                  const idx = url.indexOf(marker);
                  if (idx !== -1) {
                    cleanPath = decodeURIComponent(url.substring(idx + marker.length).split('?')[0]);
                  } else if (url.startsWith('listing-images/')) {
                    cleanPath = decodeURIComponent(url.substring('listing-images/'.length).split('?')[0]);
                  }

                  // Strict safety: must belong to the active user's folder and contain no traversal
                  if (cleanPath && !cleanPath.includes('..') && cleanPath.startsWith(expectedPrefix)) {
                    if (!storagePathsToRemove.includes(cleanPath)) {
                      storagePathsToRemove.push(cleanPath);
                    }
                  }
                }
              });

              if (storagePathsToRemove.length > 0) {
                try {
                  const { error: removeErr } = await supabase.storage
                    .from('listing-images')
                    .remove(storagePathsToRemove);
                  if (removeErr) {
                    console.warn('Notice removing replaced listing images from storage:', removeErr);
                  }
                } catch (cleanCatchErr) {
                  console.warn('Storage cleanup catch notice during listing edit:', cleanCatchErr);
                }
              }
            }
          }
        }
      } catch (imgErr) {
        console.error('Listing images update notice:', imgErr);
        throw imgErr;
      }
    }

    // 2. Also upload and persist original uncropped images if provided in specifications
    let finalSpecifications = updatedFields.specifications ? { ...updatedFields.specifications } : undefined;
    if (updatedFields.specifications?.originalImages && Array.isArray(updatedFields.specifications.originalImages)) {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const activeUser = sessionData?.session?.user;
        if (activeUser?.id) {
          const originalUrls = await this.uploadImages(activeUser.id, updatedFields.specifications.originalImages);
          if (originalUrls && originalUrls.length > 0) {
            finalSpecifications = {
              ...(finalSpecifications || {}),
              originalImages: originalUrls,
            };
          }
        }
      } catch (origErr) {
        console.warn('Update original photos storage upload notice:', origErr);
      }
    }

    // 3. Update the listings table now that all photos and specs are stored
    const dbPayload = {};
    if (updatedFields.title) dbPayload.title = updatedFields.title;
    if (updatedFields.category) dbPayload.category = updatedFields.category;
    if (updatedFields.price !== undefined) dbPayload.price = Math.max(0, Number(updatedFields.price));
    if (updatedFields.condition) dbPayload.condition = updatedFields.condition;
    if (updatedFields.description) dbPayload.description = updatedFields.description;
    if (updatedFields.pickupLocation) dbPayload.pickup_location = updatedFields.pickupLocation;
    if (updatedFields.negotiable !== undefined) dbPayload.negotiable = updatedFields.negotiable;
    if (updatedFields.status) dbPayload.status = updatedFields.status;
    if (finalSpecifications) dbPayload.specifications = finalSpecifications;
    dbPayload.updated_at = new Date().toISOString();

    const { error } = await supabase
      .from('listings')
      .update(dbPayload)
      .eq('id', listingId);

    if (error) {
      console.error('Supabase updateListing error:', error);
      throw error;
    }

    return this.getListingBySlug(listingId);
  },

  async deleteListing(listingId) {
    if (!isSupabaseConfigured || !listingId) return false;

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(listingId);

    // 1. Collect associated storage image paths prior to database row deletion
    const storagePathsToDelete = [];
    try {
      let imgQuery = supabase
        .from('listings')
        .select('id, images:listing_images(image_url)');

      if (isUuid) {
        imgQuery = imgQuery.or(`id.eq.${listingId},slug.eq.${listingId}`);
      } else {
        imgQuery = imgQuery.eq('slug', listingId);
      }

      const { data: listingData } = await imgQuery.maybeSingle();
      if (listingData?.images && Array.isArray(listingData.images)) {
        const marker = '/storage/v1/object/public/listing-images/';
        listingData.images.forEach((img) => {
          const url = img?.image_url;
          if (url && typeof url === 'string') {
            const idx = url.indexOf(marker);
            if (idx !== -1) {
              const cleanPath = decodeURIComponent(url.substring(idx + marker.length).split('?')[0]);
              if (cleanPath && !storagePathsToDelete.includes(cleanPath)) {
                storagePathsToDelete.push(cleanPath);
              }
            } else if (url.startsWith('listing-images/')) {
              const cleanPath = decodeURIComponent(url.substring('listing-images/'.length).split('?')[0]);
              if (cleanPath && !storagePathsToDelete.includes(cleanPath)) {
                storagePathsToDelete.push(cleanPath);
              }
            }
          }
        });
      }
    } catch (collectErr) {
      console.warn('Notice collecting listing images for storage cleanup:', collectErr);
    }

    // 2. Perform DB deletion (cascades to listing_images table)
    let query = supabase.from('listings').delete();
    if (isUuid) {
      query = query.or(`id.eq.${listingId},slug.eq.${listingId}`);
    } else {
      query = query.eq('slug', listingId);
    }

    const { error } = await query;
    if (error) {
      console.error('Supabase delete listing error:', error);
      throw error;
    }

    // 3. Clean up associated files from 'listing-images' bucket
    if (storagePathsToDelete.length > 0) {
      try {
        const { error: storageErr } = await supabase.storage
          .from('listing-images')
          .remove(storagePathsToDelete);
        if (storageErr) {
          console.warn('Notice removing listing images from storage:', storageErr);
        }
      } catch (storageErr) {
        console.warn('Storage cleanup catch notice:', storageErr);
      }
    }

    return true;
  },

  /**
   * Toggle or set sold status (7-day storage lifecycle management)
   */
  async toggleSoldStatus(listingId, currentStatus) {
    const newStatus = currentStatus === 'sold' ? 'available' : 'sold';
    const payload = { status: newStatus };
    if (newStatus === 'sold') {
      const now = new Date();
      const autoDelete = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
      payload.sold_at = now.toISOString();
      payload.auto_delete_at = autoDelete.toISOString();
    } else {
      payload.sold_at = null;
      payload.auto_delete_at = null;
    }
    return this.updateListing(listingId, payload);
  },

  /**
   * Submit item or user report
   */
  async submitReport(reporterId, listingId, reason, description, reportedUserId = null) {
    if (!isSupabaseConfigured) return;

    const trimmedDesc = description ? description.trim() : '';
    const payload = {
      reporter_id: reporterId,
      reason,
      description: trimmedDesc,
    };
    if (listingId) payload.listing_id = listingId;
    if (reportedUserId) payload.reported_user_id = reportedUserId;

    const { error } = await supabase.from('reports').insert(payload);

    if (error) {
      if (
        error.code === '23505' ||
        error.message?.includes('duplicate key') ||
        error.message?.includes('unique') ||
        error.message?.includes('idx_unique_report')
      ) {
        throw new Error('You have already submitted a report for this. Our moderation team is reviewing it.');
      }
      if (error.message?.includes('cannot report your own')) {
        throw new Error(error.message);
      }
      if (error.message?.includes('Too many reports')) {
        throw new Error('Too many reports submitted recently. Please try again later.');
      }
      console.error('Supabase submitReport error:', error);
      throw new Error("Couldn't submit report. Please check your connection and try again.");
    }
  },

  /**
   * Helper: Map database row format to frontend camelCase object
   */
  transformListing(row) {
    if (!row) return null;

    let imageList = [];
    if (Array.isArray(row.images)) {
      imageList = [...row.images]
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
        .map((img) => (typeof img === 'string' ? img : img.image_url || ''))
        .filter((url) => listingService.isTrustedImageUrl(url));
    }

    const mainImage = imageList[0] || '/images/placeholder.svg';

    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      price: Number(row.price),
      category: row.category,
      condition: row.condition,
      description: row.description,
      pickupLocation: row.pickup_location,
      negotiable: row.negotiable,
      status: row.status,
      image: mainImage,
      images: imageList.length > 0 ? imageList : [mainImage],
      seller_id: row.seller_id || row.seller?.id,
      seller: {
        id: row.seller?.id || row.seller_id,
        name: (row.seller?.full_name && row.seller.full_name !== 'SRM Student')
          ? row.seller.full_name
          : (row.specifications?.seller_name || (row.seller_id === '60b26985-1f59-4ebf-9536-ea5da07d9a90' || row.seller?.id === '60b26985-1f59-4ebf-9536-ea5da07d9a90' ? 'reck' : (row.seller?.full_name || 'reck'))),
        year: (row.seller?.year_of_study && row.seller.year_of_study !== 'Student')
          ? row.seller.year_of_study
          : (row.specifications?.seller_year || row.seller?.year_of_study || 'Student'),
        department: (row.seller?.department && row.seller.department !== 'Engineering')
          ? row.seller.department
          : (row.specifications?.seller_department || row.seller?.department || 'Engineering'),
        avatar: sanitizeAvatar(row.seller?.avatar_url),
      },
      listedDate: row.created_at
        ? new Date(row.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
        : new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
      isEdited: Boolean(
        row.updated_at &&
          row.created_at &&
          new Date(row.updated_at).getTime() - new Date(row.created_at).getTime() > 60000
      ),
      lastUpdated:
        row.updated_at &&
        row.created_at &&
        new Date(row.updated_at).getTime() - new Date(row.created_at).getTime() > 60000
          ? new Date(row.updated_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
          : null,
      specifications: row.specifications || {},
      ...row.specifications,
    };
  },
};
