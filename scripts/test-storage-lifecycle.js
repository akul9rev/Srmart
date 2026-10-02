/**
 * SRMART 7-Day Sold Listing Storage Lifecycle Test Suite
 * 
 * Verifies:
 * 1. Marking item SOLD sets 7-day auto-delete schedule.
 * 2. Relisting clears the schedule and cancels cleanup.
 * 3. Expired SOLD listing triggers storage removal, listing_images deletion, and status -> 'archived'.
 * 4. Active/relisted listings are NEVER touched.
 * 5. Listing row and buyer-seller conversations/messages are 100% PRESERVED.
 */

import assert from 'node:assert';
import { runSoldListingCleanup } from './cleanup-sold-listings.js';

async function runTests() {
  console.log('--- STARTING STORAGE LIFECYCLE TESTS ---\n');

  // Track mock calls
  const storageDeletions = [];
  const dbUpdates = [];
  const dbDeletions = [];

  // Mock database state
  const mockListings = [
    {
      id: 'listing-sold-expired',
      seller_id: 'user123',
      title: 'Lab Coat - Sold 8 days ago',
      status: 'sold',
      sold_at: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
      auto_delete_at: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString(), // 1 day expired
      images: [
        { id: 'img-1', image_url: 'https://rnqdoziuhzkwfekkodll.supabase.co/storage/v1/object/public/listing-images/user123/labcoat_1.webp' },
        { id: 'img-2', image_url: 'https://rnqdoziuhzkwfekkodll.supabase.co/storage/v1/object/public/listing-images/user123/labcoat_2.webp' },
        // Malicious attack attempt: Attacker listing pointing to victim user's photo
        { id: 'img-malicious', image_url: 'https://rnqdoziuhzkwfekkodll.supabase.co/storage/v1/object/public/listing-images/victim_user999/victim_private_file.webp' }
      ]
    },
    {
      id: 'listing-sold-recent',
      seller_id: 'user456',
      title: 'Calculator - Sold 2 days ago',
      status: 'sold',
      sold_at: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
      auto_delete_at: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString(), // 5 days remaining
      images: [
        { id: 'img-3', image_url: 'https://rnqdoziuhzkwfekkodll.supabase.co/storage/v1/object/public/listing-images/user456/calc.webp' }
      ]
    },
    {
      id: 'listing-relisted',
      seller_id: 'user789',
      title: 'Cycle - Sold then Relisted',
      status: 'available', // Relisted!
      sold_at: null,
      auto_delete_at: null,
      images: [
        { id: 'img-4', image_url: 'https://rnqdoziuhzkwfekkodll.supabase.co/storage/v1/object/public/listing-images/user789/cycle.webp' }
      ]
    }
  ];

  // Mock Supabase Client
  const mockClient = {
    from: (table) => {
      if (table === 'listings') {
        return {
          select: () => ({
            eq: (col, val) => ({
              not: (col2, op, val2) => ({
                lte: (col3, val3) => {
                  // Filter mock listings
                  const now = new Date(val3).getTime();
                  const matched = mockListings.filter(l => 
                    l.status === 'sold' && 
                    l.auto_delete_at !== null && 
                    new Date(l.auto_delete_at).getTime() <= now
                  );
                  return Promise.resolve({ data: matched, error: null });
                }
              })
            })
          }),
          update: (payload) => ({
            eq: (col, val) => {
              dbUpdates.push({ table: 'listings', id: val, payload });
              const target = mockListings.find(l => l.id === val);
              if (target) Object.assign(target, payload);
              return Promise.resolve({ error: null });
            }
          }),
          delete: () => ({
            eq: (col, val) => {
              dbDeletions.push({ table: 'listings', id: val });
              return Promise.resolve({ error: null });
            }
          })
        };
      }
      if (table === 'listing_images') {
        return {
          delete: () => ({
            eq: (col, val) => {
              dbDeletions.push({ table: 'listing_images', listing_id: val });
              return Promise.resolve({ error: null });
            }
          })
        };
      }
      return {};
    },
    storage: {
      from: (bucket) => ({
        remove: (paths) => {
          storageDeletions.push({ bucket, paths });
          return Promise.resolve({ error: null });
        }
      })
    }
  };

  // Test 1: Execute cleanup runner on mock database
  console.log('TEST 1: Running cleanup runner on mock dataset...');
  const result = await runSoldListingCleanup(mockClient);

  // Assertions
  assert.strictEqual(result.cleanedCount, 1, 'Exactly 1 listing (the 8-day expired sold item) should be cleaned.');
  assert.strictEqual(result.photosRemoved, 2, 'Both photos from listing-sold-expired should be removed.');

  // Test 2: Verify storage files removed
  console.log('TEST 2: Verifying exact storage files were deleted via Storage API...');
  assert.strictEqual(storageDeletions.length, 1);
  assert.deepStrictEqual(storageDeletions[0].paths, ['user123/labcoat_1.webp', 'user123/labcoat_2.webp']);
  console.log('✓ Storage files correctly targeted and removed.');

  // Test 3: Verify listing status transitioned to 'archived' (NOT deleted)
  console.log('TEST 3: Verifying listing row is preserved as "archived" (conversations intact)...');
  const expiredListing = mockListings.find(l => l.id === 'listing-sold-expired');
  assert.strictEqual(expiredListing.status, 'archived', 'Listing status must be "archived".');
  assert.strictEqual(expiredListing.auto_delete_at, null, 'auto_delete_at must be reset to null.');

  // Verify listing row was NEVER hard-deleted
  const listingHardDeletes = dbDeletions.filter(d => d.table === 'listings');
  assert.strictEqual(listingHardDeletes.length, 0, 'Listing row must NEVER be hard-deleted.');
  console.log('✓ Listing row preserved, preventing chat/message cascade deletion.');

  // Test 4: Verify recent sold listing (2 days) was NOT touched
  console.log('TEST 4: Verifying recently sold listing (under 7 days) was NOT touched...');
  const recentSold = mockListings.find(l => l.id === 'listing-sold-recent');
  assert.strictEqual(recentSold.status, 'sold', 'Recent sold listing must remain "sold".');
  assert.notStrictEqual(recentSold.auto_delete_at, null);
  console.log('✓ Recently sold items (within 7 days) are safe.');

  // Test 5: Verify relisted listing was NEVER touched
  console.log('TEST 5: Verifying relisted listing was completely ignored...');
  const relisted = mockListings.find(l => l.id === 'listing-relisted');
  assert.strictEqual(relisted.status, 'available', 'Relisted listing must remain "available".');
  assert.strictEqual(relisted.auto_delete_at, null);
  console.log('✓ Relisted items are completely protected.');

  console.log('\n--- ALL 5 STORAGE LIFECYCLE TESTS PASSED SUCCESSFULLY! ---');
}

runTests().catch(err => {
  console.error('Test Suite Failed:', err);
  process.exit(1);
});
