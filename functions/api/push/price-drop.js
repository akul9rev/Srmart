import { jsonResponse } from '../../../lib/webpush.js';

// Older clients can still call this endpoint after an edit.
export function onRequestPost() {
  return jsonResponse({ error: 'Price alerts have been retired' }, 410);
}
