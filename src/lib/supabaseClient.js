import { createClient } from '@supabase/supabase-js';

const rawUrl = (
  import.meta.env.VITE_SUPABASE_URL ||
  'https://rnqdoziuhzkwfekkodll.supabase.co'
).trim();
const supabaseUrl = rawUrl.replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
const supabaseAnonKey = (
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJucWRveml1aHprd2Zla2tvZGxsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkzOTMzNzQsImV4cCI6MjEwNDk2OTM3NH0.097ZAG1k1-137aIKk50GQGx_xA-OidJLVpuMd3LdgLM'
).trim();

export const isSupabaseConfigured = Boolean(
  supabaseUrl && supabaseAnonKey && !supabaseUrl.includes('YOUR_SUPABASE')
);

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

if (supabase) {
  // Sync Supabase Auth JWT with Realtime WebSocket client for private channels authorization
  supabase.auth.getSession().then(({ data }) => {
    if (data?.session?.access_token && typeof supabase.realtime?.setAuth === 'function') {
      supabase.realtime.setAuth(data.session.access_token);
    }
  }).catch(() => {});

  supabase.auth.onAuthStateChange((_event, session) => {
    if (session?.access_token && typeof supabase.realtime?.setAuth === 'function') {
      supabase.realtime.setAuth(session.access_token);
    }
  });
}
