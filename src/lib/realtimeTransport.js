import { supabase, supabaseUrl, supabaseAnonKey } from './supabaseClient';
import { createRealtimeTransport } from '../utils/realtimeTransportCore';

export const { releaseRealtimeChannel, sendPrivateRealtimeBroadcast } = createRealtimeTransport({ client: supabase, url: supabaseUrl, anonKey: supabaseAnonKey });
