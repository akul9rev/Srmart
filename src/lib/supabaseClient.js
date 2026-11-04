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

// Synchronously capture recovery parameters from URL before Supabase client strips the hash
if (typeof window !== 'undefined') {
  try {
    const hash = window.location.hash || '';
    const search = window.location.search || '';
    const isRecoveryInUrl = hash.includes('type=recovery') || search.includes('type=recovery');

    if (isRecoveryInUrl) {
      const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.substring(1) : hash);
      const urlParams = new URLSearchParams(search);
      const rawToken = hashParams.get('access_token') || urlParams.get('access_token');
      let isFreshToken = false;
      if (rawToken) {
        const parts = rawToken.split('.');
        const sig = parts.length >= 3 && parts[2] ? parts[2] : rawToken.slice(-32);
        const isUsed = typeof localStorage !== 'undefined' && Boolean(localStorage.getItem(`srmart_used_recovery_${sig}`));
        if (!isUsed) {
          isFreshToken = true;
          sessionStorage.removeItem('srmart_recovery_consumed_or_left');
        }
      }

      const hasLeftRecovery = sessionStorage.getItem('srmart_recovery_consumed_or_left') === 'true';
      if (!hasLeftRecovery || isFreshToken) {
        sessionStorage.setItem('isRecoveryTabOwner', 'true');
        sessionStorage.setItem('isPasswordRecovery', 'true');
        if (rawToken) {
          sessionStorage.setItem('srmart_initial_recovery_token', rawToken);
        }
      }
    }
  } catch (e) {}
}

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
