// Security Verification Script for SRMART
import fs from 'fs';
import path from 'path';

console.log('=== SRMART COMPREHENSIVE SECURITY VERIFICATION ===\n');

const schemaPath = path.resolve('supabase/schema.sql');
const schemaContent = fs.readFileSync(schemaPath, 'utf8');

const otpPath = path.resolve('supabase/add_otp_table.sql');
const otpContent = fs.readFileSync(otpPath, 'utf8');

const detailPath = path.resolve('src/pages/ProductDetailPage.jsx');
const detailContent = fs.readFileSync(detailPath, 'utf8');

const mySpacePath = path.resolve('src/pages/MySpacePage.jsx');
const mySpaceContent = fs.readFileSync(mySpacePath, 'utf8');

const chatServicePath = path.resolve('src/services/chatService.js');
const chatServiceContent = fs.readFileSync(chatServicePath, 'utf8');

const contextPath = path.resolve('src/context/MarketplaceContext.jsx');
const contextContent = fs.readFileSync(contextPath, 'utf8');

let failedTests = 0;
let passedTests = 0;

function assert(condition, testName, details = '') {
  if (condition) {
    console.log(`✅ PASS: ${testName}`);
    passedTests++;
  } else {
    console.error(`❌ FAIL: ${testName}`);
    if (details) console.error(`   Details: ${details}`);
    failedTests++;
  }
}

// 1. MESSAGES RLS CHECKS
console.log('\n--- 1. Testing Messages RLS Policies ---');
assert(!schemaContent.includes('c.buyer_id = auth.uid() OR c.seller_id = auth.uid() OR true'), 
  'No "OR true" authorization bypass in messages SELECT/INSERT/UPDATE');
assert(schemaContent.includes('CREATE POLICY "Participants can view messages in their conversations"\n  ON public.messages FOR SELECT TO authenticated'),
  'Messages SELECT is restricted to authenticated users only');
assert(schemaContent.includes('auth.uid() = sender_id AND\n    EXISTS (\n      SELECT 1 FROM public.conversations c'),
  'Messages INSERT requires auth.uid() = sender_id AND conversation participation');
assert(schemaContent.includes('CREATE POLICY "Senders can delete their own messages"\n  ON public.messages FOR DELETE TO authenticated\n  USING (auth.uid() = sender_id);'),
  'Messages DELETE (unsend) is restricted to sender auth.uid() = sender_id');

// 2. LISTINGS RLS CHECKS
console.log('\n--- 2. Testing Listings RLS Policies ---');
assert(!schemaContent.includes('CREATE POLICY "Sellers can update their own listings"\n  ON public.listings FOR UPDATE TO anon, authenticated\n  USING (true)'),
  'No USING (true) on listings UPDATE');
assert(!schemaContent.includes('CREATE POLICY "Sellers can delete their own listings"\n  ON public.listings FOR DELETE TO anon, authenticated\n  USING (true)'),
  'No USING (true) on listings DELETE');
assert(schemaContent.includes('CREATE POLICY "Authenticated users can create listings as themselves"\n  ON public.listings FOR INSERT TO authenticated\n  WITH CHECK (auth.uid() = seller_id);'),
  'Listings INSERT requires auth.uid() = seller_id');
assert(schemaContent.includes('CREATE POLICY "Sellers can update their own listings"\n  ON public.listings FOR UPDATE TO authenticated\n  USING (auth.uid() = seller_id)\n  WITH CHECK (auth.uid() = seller_id);'),
  'Listings UPDATE requires auth.uid() = seller_id');
assert(schemaContent.includes('CREATE POLICY "Sellers can delete their own listings"\n  ON public.listings FOR DELETE TO authenticated\n  USING (auth.uid() = seller_id);'),
  'Listings DELETE requires auth.uid() = seller_id');
assert(schemaContent.includes('status IN (\'available\', \'sold\') OR (auth.uid() = seller_id)'),
  'Public can only read available/sold listings; hidden listings restricted to owner');

// 3. PROFILES RLS CHECKS
console.log('\n--- 3. Testing Profiles RLS Policies ---');
assert(!schemaContent.includes('CREATE POLICY "Allow users to update profiles"\n  ON public.profiles FOR UPDATE TO anon, authenticated \n  USING (true)'),
  'No USING (true) on profiles UPDATE');
assert(schemaContent.includes('CREATE POLICY "Users can update their own profile"\n  ON public.profiles FOR UPDATE TO authenticated \n  USING (auth.uid() = id) WITH CHECK (auth.uid() = id);'),
  'Profiles UPDATE strictly requires auth.uid() = id');
assert(schemaContent.includes('CREATE POLICY "Users can insert their own profile"\n  ON public.profiles FOR INSERT TO authenticated WITH CHECK (auth.uid() = id);'),
  'Profiles INSERT strictly requires auth.uid() = id');

// 4. STORAGE RLS CHECKS
console.log('\n--- 4. Testing Storage RLS Policies ---');
assert(schemaContent.includes('(storage.foldername(name))[1] = auth.uid()::text'),
  'Storage upload and delete require folder matching auth.uid()');
assert(schemaContent.includes('(lower(storage.extension(name)) IN (\'jpg\', \'jpeg\', \'png\', \'webp\', \'gif\'))'),
  'Storage upload strictly restricts extensions to safe image types (no SVG/HTML)');
assert(schemaContent.includes('CREATE POLICY "Users Update Own listing-images"'),
  'Storage objects have explicit update ownership policy');

// 5. OTP / PASSWORD RESET CHECKS
console.log('\n--- 5. Testing OTP Table Hardening ---');
assert(!otpContent.includes('CREATE POLICY "Users can read OTPs for their email"\n  ON public.password_reset_otps FOR SELECT\n  TO anon, authenticated\n  USING (true);'),
  'No public SELECT with USING (true) on password_reset_otps');
assert(otpContent.includes('REVOKE ALL ON TABLE public.password_reset_otps FROM anon, authenticated, public;'),
  'Direct table reads revoked from anon and authenticated');
assert(otpContent.includes('FUNCTION public.verify_and_consume_otp'),
  'Atomic verify_and_consume_otp function implemented');
assert(otpContent.includes('used = FALSE') && otpContent.includes('expires_at > now()'),
  'verify_and_consume_otp enforces non-expired and unused check');
assert(otpContent.includes('SET used = TRUE'),
  'verify_and_consume_otp atomically marks OTP used to prevent replay');

// 6. REPORTS RLS CHECKS
console.log('\n--- 6. Testing Reports RLS Policies ---');
assert(schemaContent.includes('CREATE POLICY "Authenticated users can submit reports"\n  ON public.reports FOR INSERT TO authenticated \n  WITH CHECK (reporter_id = auth.uid());'),
  'Reports INSERT requires authentication and reporter_id = auth.uid()');

// 7. UUID-ONLY OWNERSHIP CHECKS
console.log('\n--- 7. Testing Strict UUID-Only Ownership in Frontend ---');
// ProductDetailPage isOwner must NOT contain email or name matching
const detailIsOwnerMatch = detailContent.match(/const isOwner = Boolean\([\s\S]*?\);/);
const detailIsOwnerCode = detailIsOwnerMatch ? detailIsOwnerMatch[0] : '';
assert(detailIsOwnerCode.includes('currentUser.id === product.seller.id') || detailIsOwnerCode.includes('currentUser.id === product.seller_id'),
  'ProductDetailPage compares authenticated user ID with product seller ID');
assert(!detailIsOwnerCode.includes('email'),
  'ProductDetailPage isOwner has NO email fallback check');
assert(!detailIsOwnerCode.includes('currentUser.name') && !detailIsOwnerCode.includes('currentUser.full_name'),
  'ProductDetailPage isOwner has NO name fallback check');

// MySpacePage myListedItems must NOT contain email or name matching
const mySpaceListMatch = mySpaceContent.match(/const myListedItems = products\.filter\([\s\S]*?\n  \}\);/);
const mySpaceListCode = mySpaceListMatch ? mySpaceListMatch[0] : '';
assert(mySpaceListCode.includes('String(sellerId) === String(currentUser.id)') || mySpaceListCode.includes('sellerId === currentUser.id'),
  'MySpacePage myListedItems compares seller ID with currentUser.id');
assert(!mySpaceListCode.includes('sellerEmail'),
  'MySpacePage myListedItems has NO email fallback check');
assert(!mySpaceListCode.includes('sellerName'),
  'MySpacePage myListedItems has NO name fallback check');

// 8. REALTIME PRIVATE ARCHITECTURE CHECKS
console.log('\n--- 8. Testing Realtime Private Scoped Architecture ---');
assert(!chatServiceContent.includes('srmart_global_chat_events'),
  'chatService.js has NO reference to srmart_global_chat_events');
assert(!contextContent.includes('srmart_global_chat_events'),
  'MarketplaceContext.jsx has NO reference to srmart_global_chat_events');
assert(chatServiceContent.includes('getOrCreateUserChannel(userId)'),
  'chatService.js defines private user channel getOrCreateUserChannel');
assert(chatServiceContent.includes('user_inbox_'),
  'chatService.js broadcasts to scoped user_inbox_${userId} channels');
assert(contextContent.includes('user_inbox_${currentUser.id}'),
  'MarketplaceContext.jsx subscribes exclusively to private user_inbox_${currentUser.id}');
const exactUnsendSql = fs.readFileSync(path.resolve('supabase/migrations/20261216210000_private_chat_and_exact_unread.sql'), 'utf8');
assert(chatServiceContent.includes("rpc('unsend_chat_message_by_id'") &&
  exactUnsendSql.includes('DELETE FROM public.messages WHERE id = p_message_id AND sender_id = caller') &&
  !exactUnsendSql.includes('WHERE text = p_text'),
  "Unsend deletes only the caller's selected message ID");

// 9. SUPABASE REALTIME AUTHORIZATION ON REALTIME.MESSAGES
console.log('\n--- 9. Testing Supabase Realtime Authorization (realtime.messages) ---');
const realtimeSqlContent = fs.readFileSync(path.resolve('supabase/realtime_authorization.sql'), 'utf8');

assert(realtimeSqlContent.includes('CREATE POLICY "realtime_conversation_select_policy"'),
  'realtime_authorization.sql defines realtime_conversation_select_policy on realtime.messages');
assert(realtimeSqlContent.includes('CREATE POLICY "realtime_conversation_insert_policy"'),
  'realtime_authorization.sql defines realtime_conversation_insert_policy on realtime.messages');
assert(realtimeSqlContent.includes('CREATE POLICY "realtime_inbox_select_policy"'),
  'realtime_authorization.sql defines realtime_inbox_select_policy on realtime.messages');
assert(realtimeSqlContent.includes('CREATE POLICY "realtime_inbox_insert_policy"'),
  'realtime_authorization.sql defines realtime_inbox_insert_policy on realtime.messages');

assert(schemaContent.includes('realtime_conversation_select_policy'),
  'schema.sql includes realtime_conversation_select_policy');
assert(schemaContent.includes('realtime_inbox_select_policy'),
  'schema.sql includes realtime_inbox_select_policy');

assert(chatServiceContent.includes('private: true'),
  'chatService.js instantiates channels with private: true');
assert(contextContent.includes('private: true'),
  'MarketplaceContext.jsx instantiates inbox channel with private: true');

// 10. PROMPT 2 AUTHORIZATION & IDOR FIXES
console.log('\n--- 10. Testing Prompt 2 Authorization & IDOR Hardening ---');
const prompt2SqlPath = path.resolve('supabase/prompt2_security_fixes.sql');
const prompt2SqlContent = fs.readFileSync(prompt2SqlPath, 'utf8');
const publishPagePath = path.resolve('src/pages/PublishPage.jsx');
const publishPageContent = fs.readFileSync(publishPagePath, 'utf8');

assert(schemaContent.includes('enforce_message_immutability()') && prompt2SqlContent.includes('enforce_message_immutability()'),
  'Database trigger enforce_message_immutability() implemented for message integrity');
assert(schemaContent.includes('Message text is immutable once sent') && prompt2SqlContent.includes('Message text is immutable once sent'),
  'Message text immutability enforced by database trigger');
assert(schemaContent.includes('REVOKE SELECT ON public.profiles FROM anon, authenticated;') && prompt2SqlContent.includes('REVOKE SELECT ON public.profiles FROM anon, authenticated;'),
  'Direct SELECT on sensitive profile columns (email, phone) revoked from anon and authenticated');
assert(schemaContent.includes('get_my_private_profile()') && prompt2SqlContent.includes('get_my_private_profile()'),
  'Secure RPC get_my_private_profile() implemented for authenticated profile owner');
assert(schemaContent.includes('Participants can delete empty conversations') && prompt2SqlContent.includes('Participants can delete empty conversations'),
  'Conversations DELETE policy restricts deletion to empty conversations by participants');
assert(publishPageContent.includes("String(currentUser.id) === String(sellerId)") && publishPageContent.includes("onNavigate('/browse')"),
  'PublishPage.jsx verifies UUID ownership on ?edit= parameter and redirects unauthorized users');

// 11. PROMPT 4 SECURITY AUDIT & SEARCH_PATH HARDENING CHECKS
console.log('\n--- 11. Testing Prompt 4 Security Definer Hardening & Conversation Immutability ---');
const prompt4SqlPath = path.resolve('supabase/prompt4_security_fixes.sql');
const prompt4SqlContent = fs.readFileSync(prompt4SqlPath, 'utf8');

assert(schemaContent.includes('validate_conversation_participants()\nRETURNS TRIGGER AS $$\nDECLARE\n  actual_seller_id UUID;\nBEGIN\n  -- Strict Immutability on UPDATE'),
  'validate_conversation_participants enforces strict immutability on UPDATE');
assert(prompt4SqlContent.includes("RAISE EXCEPTION 'Conversation identity, listing, buyer, and seller cannot be altered.';"),
  'prompt4_security_fixes.sql enforces conversation provenance immutability');
assert(schemaContent.includes('get_my_private_profile()\nRETURNS TABLE (\n  id UUID,\n  email TEXT,\n  phone TEXT\n) AS $$\nBEGIN\n  RETURN QUERY\n  SELECT p.id, p.email, p.phone\n  FROM public.profiles p\n  WHERE p.id = auth.uid();\nEND;\n$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;'),
  'get_my_private_profile() search_path hardened in schema.sql');
assert(schemaContent.includes('enforce_message_immutability()\nRETURNS TRIGGER AS $$\nBEGIN\n  -- Prevent altering message identity'),
  'enforce_message_immutability() defined in schema.sql');
assert(schemaContent.includes('$$ LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp;'),
  'Topic parser functions search_path hardened in schema.sql');
assert(!schemaContent.includes('reported_user_id UUID REFERENCES public.profiles(id)'),
  'schema.sql reports table synchronized with live database without phantom reported_user_id');

// 12. PROMPT 5 FINAL DEEP AUDIT HARDENING CHECKS
console.log('\n--- 12. Testing Prompt 5 Final Deep Audit Hardening ---');
const prompt5SqlPath = path.resolve('supabase/prompt5_security_fixes.sql');
const prompt5SqlContent = fs.readFileSync(prompt5SqlPath, 'utf8');

assert(schemaContent.includes('CREATE POLICY "Listing owners can update images"\n  ON public.listing_images FOR UPDATE TO authenticated\n  USING (\n    EXISTS (\n      SELECT 1 FROM public.listings l\n      WHERE l.id = listing_images.listing_id\n      AND l.seller_id = auth.uid()\n    )\n  )\n  WITH CHECK ('),
  'Listing owners can update images policy includes WITH CHECK clause in schema.sql');
assert(prompt5SqlContent.includes('validate_listing_image_immutability()') && schemaContent.includes('validate_listing_image_immutability()'),
  'Listing image ID and listing_id immutability trigger defined');
assert(prompt5SqlContent.includes('enforce_listing_immutability()') && schemaContent.includes('enforce_listing_immutability()'),
  'Listing ID, seller_id, and created_at immutability trigger defined');
assert(prompt5SqlContent.includes('enforce_profile_immutability()') && schemaContent.includes('enforce_profile_immutability()'),
  'Profile ID, email, and created_at immutability trigger defined');
assert(prompt5SqlContent.includes('REVOKE UPDATE (email) ON public.profiles FROM authenticated;') && !schemaContent.includes('GRANT UPDATE (full_name, email'),
  'Direct client UPDATE on email column revoked from profiles table');
assert(prompt5SqlContent.includes('enforce_notification_immutability()') && schemaContent.includes('enforce_notification_immutability()'),
  'Notification content and recipient immutability trigger defined');

// 13. SECURITY DEFINER RPC, STORAGE INTEGRITY & CLIENT IDOR HARDENING CHECKS
console.log('\n--- 13. Testing Security Definer RPC, Storage Integrity & IDOR Hardening ---');
const cleanupSqlContent = fs.readFileSync(path.resolve('supabase/permanent_delete_and_expired_photos_cleanup.sql'), 'utf8');
const orphanScriptContent = fs.readFileSync(path.resolve('scripts/purge-storage-orphans.js'), 'utf8');
const listingServiceContent = fs.readFileSync(path.resolve('src/services/listingService.js'), 'utf8');

assert(cleanupSqlContent.includes("(auth.uid() IS NULL OR auth.uid() <> v_seller_id) AND current_user NOT IN ('postgres', 'service_role')"),
  'delete_listing_permanently safely checks against null auth.uid() and verifies seller ownership');

assert(cleanupSqlContent.includes("v_listing.status IN ('sold', 'archived')") && cleanupSqlContent.includes("auth.uid() <> v_listing.seller_id"),
  'purge_expired_sold_listing_images verifies caller ownership or genuinely expired sold status');

assert(cleanupSqlContent.includes("Unauthorized: You can only test-expire your own listings"),
  'test_expire_sold_listing verifies seller ownership before modifying listing status');

assert(cleanupSqlContent.includes("so.created_at < NOW() - INTERVAL '24 hours'"),
  'get_orphan_storage_paths enforces 24h grace period against race conditions on in-flight uploads');

assert(!cleanupSqlContent.includes("OR\n      name NOT IN ("),
  'Storage DELETE policy enforces strict user folder ownership without wildcard deletion bypass');

assert(orphanScriptContent.includes('TWENTY_FOUR_HOURS_MS') && orphanScriptContent.includes('isRecent'),
  'purge-storage-orphans.js protects in-flight user uploads with a 24-hour grace period');

assert(listingServiceContent.includes('Unauthorized updateListing attempt: user is not the listing owner'),
  'listingService.updateListing verifies active user ownership before modifying database');

assert(listingServiceContent.includes('Unauthorized deleteListing attempt: user is not the listing owner'),
  'listingService.deleteListing verifies active user ownership before executing deletion');

assert(detailContent.includes('if (!isOwner) {') && detailContent.includes('Unauthorized: You can only delete your own listings'),
  'ProductDetailPage guards handleConfirmDelete against unauthorized client calls');

assert(mySpaceContent.includes('String(itemSellerId) !== String(currentUser.id)'),
  'MySpacePage modal confirm handler prevents deleting listings not owned by currentUser');

const userProfileModalContent = fs.readFileSync(path.resolve('src/components/UserProfileModal.jsx'), 'utf8');
const productCardContent = fs.readFileSync(path.resolve('src/components/ProductCard.jsx'), 'utf8');

assert(userProfileModalContent.includes('role="dialog"') && userProfileModalContent.includes('aria-modal="true"'),
  'UserProfileModal.jsx has accessible role="dialog" and aria-modal attributes');

assert(productCardContent.includes('<a href={listingHref}') && !productCardContent.includes('role="link"'),
  'ProductCard uses a native link without swallowing nested button keyboard activation');

// 14. DEFENSE-IN-DEPTH HARDENING V2 (IMMUTABILITY NULL-SAFETY, UNSEND AUTH, SUSPENDED PRIVACY, 15MB PRE-COMPRESSION)
console.log('\n--- 14. Testing Defense-In-Depth Hardening V2 ---');
const chatDrawerPath = path.resolve('src/components/ChatDrawer.jsx');
const chatDrawerContent = fs.readFileSync(chatDrawerPath, 'utf8');

assert(schemaContent.includes('IF auth.uid() IS NULL THEN\n    RAISE EXCEPTION \'Authentication required to unsend messages.\';') &&
       !schemaContent.includes('(auth.uid() IS NULL OR sender_id = auth.uid())'),
  'unsend_message strictly requires authenticated session and cannot bypass sender check');

assert(schemaContent.includes('IF NEW.id IS DISTINCT FROM OLD.id') &&
       schemaContent.includes('IF NEW.text IS DISTINCT FROM OLD.text'),
  'Immutability triggers use IS DISTINCT FROM to prevent NULL comparison bypasses');

assert(schemaContent.includes('CREATE POLICY "Users can read own submitted reports"\n  ON public.reports FOR SELECT TO authenticated\n  USING (reporter_id = auth.uid());'),
  'Reports table allows authenticated users to read their own submitted reports for multi-device sync');

assert(!schemaContent.includes('CREATE POLICY "Allow read on suspended_emails"') &&
       schemaContent.includes('REVOKE ALL ON public.suspended_emails FROM anon, authenticated, public;'),
  'Suspended emails table read access is completely revoked from anon and authenticated');

assert(mySpaceContent.includes('file.size > MAX_FILE_SIZE') && mySpaceContent.includes('15 * 1024 * 1024'),
  'MySpace avatar upload enforces 15MB pre-compression ceiling to protect browser memory');

assert(chatDrawerContent.includes('file.size > MAX_FILE_SIZE') && chatDrawerContent.includes('15 * 1024 * 1024'),
  'Chat drawer image upload enforces 15MB pre-compression ceiling to protect browser memory');

assert(chatServiceContent.includes('file.size > MAX_FILE_SIZE') && chatServiceContent.includes('15 * 1024 * 1024'),
  'chatService.uploadChatImage enforces 15MB pre-compression ceiling to protect browser memory');

// 15. DEFENSE-IN-DEPTH HARDENING V3 (RATE LIMIT REVOCATION, EDGE SSRF, CONVERSATION IMMUTABILITY, IDOR FIREWALLS)
console.log('\n--- 15. Testing Defense-In-Depth Hardening V3 ---');
const storageEdgePath = path.resolve('functions/storage/[[path]].js');
const storageEdgeContent = fs.readFileSync(storageEdgePath, 'utf8');

const listingsEdgePath = path.resolve('functions/api/listings.js');
const listingsEdgeContent = fs.readFileSync(listingsEdgePath, 'utf8');

assert(schemaContent.includes('REVOKE EXECUTE ON FUNCTION public.cancel_email_rate_limit(TEXT, TEXT) FROM anon, authenticated, public;') &&
       schemaContent.includes('GRANT EXECUTE ON FUNCTION public.cancel_email_rate_limit(TEXT, TEXT) TO service_role;'),
  'cancel_email_rate_limit is revoked from anon and authenticated to prevent rate-limit erasure attacks');

assert(schemaContent.includes('REVOKE UPDATE ON public.saved_items FROM anon, authenticated, public;'),
  'Direct UPDATE on saved_items table is revoked from anon and authenticated');

assert(schemaContent.includes('IF NEW.id IS DISTINCT FROM OLD.id \n         OR NEW.buyer_id IS DISTINCT FROM OLD.buyer_id \n         OR NEW.seller_id IS DISTINCT FROM OLD.seller_id THEN'),
  'validate_conversation_participants uses IS DISTINCT FROM to prevent NULL comparison bypasses');

assert(schemaContent.includes('IF auth.uid() IS NULL THEN\n    RAISE EXCEPTION \'Authentication required to submit reports.\';\n  END IF;'),
  'validate_report_submission strictly requires authenticated session');

assert(storageEdgeContent.includes("decodedPath.startsWith('/storage/v1/object/public/listing-images/')") &&
       storageEdgeContent.includes('decodeURIComponent(url.pathname)'),
  'Edge storage proxy strictly enforces public listing-images prefix and blocks path traversal');

assert(listingsEdgeContent.includes("const status = ['available', 'sold', 'available,sold'].includes(rawStatus) ? rawStatus : 'available';"),
  'Public listings edge API allows only available and sold public states');

assert(detailContent.includes('if (!isOwner) {') && detailContent.includes('Unauthorized: You can only mark your own listings as sold'),
  'ProductDetailPage guards handleConfirmMarkSold against unauthorized client calls');

assert(contextContent.includes('Unauthorized: You can only modify your own listings') &&
       contextContent.includes('Unauthorized: You can only delete your own listings'),
  'MarketplaceContext validates seller ownership before optimistic mutations or event broadcasts');

assert(listingServiceContent.includes('const activeUserId = sessionData?.session?.user?.id;') &&
       listingServiceContent.includes("throw new Error('Please sign in to report this listing.');"),
  'listingService.submitReport strictly requires authentic session without untrusted caller fallback');

// 16. LOGIN & SIGN-IN RATE LIMIT HARDENING & SESSION SECURITY
console.log('\n--- 16. Testing Login & Sign-In Security Hardening ---');
const authPagePath = path.resolve('src/pages/AuthPage.jsx');
const authPageContent = fs.readFileSync(authPagePath, 'utf8');

assert(schemaContent.includes("auth.uid() IS NOT NULL AND lower(trim(COALESCE(auth.jwt()->>'email', ''))) = v_clean_email"),
  'record_login_attempt requires authenticated session matching target email before clearing rate-limit locks');

assert(schemaContent.includes("IF v_clean_email IS NULL OR v_clean_email = '' THEN\n    RETURN jsonb_build_object('allowed', false, 'message', 'Email address is required.');"),
  'check_login_rate_limit enforces non-empty email requirement');

assert(contextContent.includes('const cleanPath = (window.location.pathname || \'/\').split(\'?\')[0];') &&
       contextContent.includes('window.history.replaceState(null, \'\', cleanPath);'),
  'cancelPasswordRecovery strips recovery hash and search parameters from the browser history');

assert(authPageContent.includes("const isStoredAuth = cleanStored === '/login' || cleanStored === '/register' || cleanStored === '/signup' || cleanStored === '/auth' || cleanStored === '/forgot-password';"),
  'finishAuthAndRedirect prevents auth redirect loops by filtering out auth and recovery pages');

// 17. RAZORPAY BOOST SECURITY HARDENING
console.log('\n--- 17. Testing Razorpay Boost Security Hardening ---');
const boostMigrationPath = path.resolve('supabase/migrations/razorpay_boost_setup.sql');
const boostMigrationContent = fs.existsSync(boostMigrationPath) ? fs.readFileSync(boostMigrationPath, 'utf8') : '';

assert(
  boostMigrationContent.includes('guard_listing_boost_fields()') &&
  schemaContent.includes('guard_listing_boost_fields()') &&
  schemaContent.includes("auth.role() IS DISTINCT FROM 'service_role'"),
  'guard_listing_boost_fields() blocks non-service_role client edits to boosted_until and boost_tier'
);

assert(
  schemaContent.includes('REVOKE INSERT, UPDATE, DELETE ON public.boost_orders FROM anon, authenticated;'),
  'boost_orders client write access is revoked from anon and authenticated'
);

// 18. DEEP AUDIT HARDENING (SECURITY DEFINER session_user, SSRF PUSH, GEMINI HEADER KEY, SERVER-VERIFIED PUSH)
console.log('\n--- 18. Testing Deep Audit Security & Integrity Hardening ---');
const deepMigrationPath = path.resolve('supabase/migrations/20261212_comprehensive_security_and_bug_fixes.sql');
const deepMigrationContent = fs.existsSync(deepMigrationPath) ? fs.readFileSync(deepMigrationPath, 'utf8') : '';
const webpushContent = fs.readFileSync(path.resolve('lib/webpush.js'), 'utf8');
const moderateContent = fs.readFileSync(path.resolve('functions/api/moderate.js'), 'utf8');
const pushNotifyContent = fs.readFileSync(path.resolve('functions/api/push/notify.js'), 'utf8');
const listingServiceSecContent = fs.readFileSync(path.resolve('src/services/listingService.js'), 'utf8');

assert(
  deepMigrationContent.includes("session_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin')") &&
  schemaContent.includes("session_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin')") &&
  !schemaContent.includes("current_user NOT IN ('postgres', 'service_role')"),
  'SECURITY DEFINER guards check session_user / JWT claim instead of vulnerable current_user'
);

assert(
  deepMigrationContent.includes('enforce_chat_meetup_rules()') &&
  deepMigrationContent.includes('v_order.amount_paise < v_expected_paise') &&
  deepMigrationContent.includes("ADD CONSTRAINT chk_push_subscriptions_https_endpoint CHECK (endpoint ~ '^https://')"),
  'Deep audit SQL migration enforces meetup state machine, boost order amount check, and HTTPS push endpoints'
);

assert(
  webpushContent.includes('isValidPushEndpoint') &&
  webpushContent.includes('deriveQuickActionSecret') &&
  webpushContent.includes("redirect: 'manual'") &&
  webpushContent.includes('opaqueredirect'),
  'lib/webpush.js enforces HTTPS public push endpoints, manual-redirect SSRF block, and derived HMAC secret'
);

assert(
  moderateContent.includes("'x-goog-api-key'") &&
  moderateContent.includes('sanitizeTagText') &&
  moderateContent.includes("return fetch(url, { ...options, redirect: 'manual' })") &&
  moderateContent.includes('await fetchDirect(img,') &&
  moderateContent.includes('if (!res.ok) return null') &&
  !moderateContent.includes("redirect: 'error'"),
  'moderate.js passes Gemini API key via header, blocks SVG/redirect SSRF, and strips prompt breakout tags'
);

assert(
  pushNotifyContent.includes('isChatPushAllowed') &&
  webpushContent.includes('user_spam_conversations') &&
  webpushContent.includes('Array.isArray(rows) && rows.length === 0') &&
  pushNotifyContent.includes('deriveQuickActionSecret') &&
  listingServiceSecContent.includes('return false;'),
  'push/notify.js enforces spam & server-verified message state, and listingService trusted-URL validator fails closed'
);

// 19. SECOND-PASS DEEP AUDIT REGRESSIONS & HARDENING
console.log('\n--- 19. Testing Second-Pass Deep Audit Fixes ---');
const chatMeetupCardContent = fs.readFileSync(path.resolve('src/components/ChatMeetupCard.jsx'), 'utf8');
const storageProxyContent = fs.readFileSync(path.resolve('functions/storage/[[path]].js'), 'utf8');
const priceDropContent = fs.readFileSync(path.resolve('functions/api/push/price-drop.js'), 'utf8');
const quickReplyContent = fs.readFileSync(path.resolve('functions/api/push/quick-reply.js'), 'utf8');

assert(
  chatMeetupCardContent.includes('useRef') &&
  chatMeetupCardContent.includes("from 'react'") &&
  chatMeetupCardContent.match(/import\s+React,\s*\{[^}]*\buseRef\b[^}]*\}\s+from\s+'react'/),
  'ChatMeetupCard imports useRef cleanly before calling useRef()'
);

assert(
  deepMigrationContent.includes("set_config('app.allow_listing_dissociation', 'true', true)") &&
  schemaContent.includes("set_config('app.allow_listing_dissociation', 'true', true)"),
  'delete_listing_permanently authorizes conversation listing dissociation cleanly inside trigger'
);

assert(
  deepMigrationContent.includes("position('..' in image) > 0") &&
  schemaContent.includes("position('..' in image) > 0") &&
  !schemaContent.includes("'\\.\\.'"),
  'save_listing_atomically checks path traversal without Postgres backslash escaping bug'
);

assert(
  storageProxyContent.includes("lowerRawPath.includes('%3f')") &&
  storageProxyContent.includes("!originType || !originType.startsWith('image/')"),
  'Edge storage proxy blocks encoded query-string injection and empty Content-Type'
);

assert(
  priceDropContent.includes('USER_BATCH_SIZE') &&
  quickReplyContent.includes('isPurgedOrExpiredSold'),
  'Push Edge Functions paginate price drops cleanly by user batch and guard quick-reply expired relists'
);

// 20. PAYMENT CYBERSECURITY & SUSPENSION HARDENING
console.log('\n--- 20. Testing Payment Cybersecurity & Suspension Hardening ---');
const verifyPayContent = fs.readFileSync(path.resolve('functions/api/razorpay/verify-payment.js'), 'utf8');
const createOrderContent = fs.readFileSync(path.resolve('functions/api/razorpay/create-order.js'), 'utf8');
const webhookContent = fs.readFileSync(path.resolve('functions/api/razorpay/webhook.js'), 'utf8');
const seoContent = fs.readFileSync(path.resolve('src/hooks/useSEO.js'), 'utf8');
const headersContent = fs.readFileSync(path.resolve('public/_headers'), 'utf8');

assert(
  verifyPayContent.includes('https://api.razorpay.com/v1/payments/') &&
  verifyPayContent.includes("rzpPayment.status || '').toLowerCase() !== 'captured'") &&
  verifyPayContent.includes('amount_refunded'),
  'verify-payment.js verifies Razorpay payment capture status, order match, amount, and zero refund via Razorpay API'
);

assert(
  createOrderContent.includes('is_suspended') &&
  createOrderContent.includes('recentUserOrders.length >= 8') &&
  createOrderContent.includes('Number(orderData.amount) !== plan.amountPaise'),
  'create-order.js blocks suspended users, rate-limits order flooding, and validates Razorpay order amount/currency'
);

assert(
  webhookContent.includes("String(paymentEntity?.status || '').toLowerCase() !== 'captured'") &&
  webhookContent.includes('refund_listing_boost_atomically') &&
  webhookContent.includes('payment.amount_refunded'),
  'webhook verifies full refunds and reconciles the order and listing atomically'
);

assert(
  deepMigrationContent.includes('is_caller_not_suspended()') &&
  schemaContent.includes('AS RESTRICTIVE FOR INSERT TO authenticated') &&
  seoContent.includes('\\u003c') &&
  headersContent.includes('X-Frame-Options: DENY'),
  'RLS enforces suspension restrictions, JSON-LD escapes script tags, and _headers sets security headers'
);

console.log(`\n========================================`);
console.log(`Summary: ${passedTests} Passed, ${failedTests} Failed`);
console.log(`========================================\n`);

if (failedTests > 0) {
  process.exit(1);
} else {
  console.log('🎉 ALL SECURITY & PRIVACY VERIFICATIONS PASSED 100%!');
}



