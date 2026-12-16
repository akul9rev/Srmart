import { createClient } from '@supabase/supabase-js';

const host = process.env.VITE_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!host || !key) throw new Error('Set VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for the intended Supabase project.');

const apply = process.argv.includes('--apply');
const supabase = createClient(host, key, { auth: { persistSession: false, autoRefreshToken: false } });
let cursor = '';
let count = 0;

for (;;) {
  const { data, error } = await supabase.rpc('list_public_chat_objects', { p_after: cursor });
  if (error || !Array.isArray(data)) throw new Error('Could not list legacy photos. Apply the private chat migration first.');
  if (!data.length) break;

  for (const { name } of data) {
    if (apply) {
      const { error: moveError } = await supabase.storage.from('listing-images').move(name, name, {
        destinationBucket: 'chat-attachments',
      });
      if (moveError) throw new Error(`Move stopped after ${count} photos (${moveError.name}). Check Storage before retrying.`);
    }
    cursor = name;
    count++;
  }
}

console.log(`${apply ? 'Moved' : 'Found'} ${count} legacy chat photos.`);
