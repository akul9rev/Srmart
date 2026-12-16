const privatePrefix = 'chat-photo:';
const storagePrefix = '/storage/v1/object/public/listing-images/';
const chatPath = /^[0-9a-f-]{36}\/chat\/[a-z0-9_.-]+$/i;

export function encodeChatPhotoReference(path) {
  if (!chatPath.test(path)) throw new Error('Invalid attachment path.');
  return privatePrefix + path;
}

export function parseChatPhotoReference(value) {
  if (typeof value !== 'string') return null;
  if (value.startsWith(privatePrefix)) {
    const path = value.slice(privatePrefix.length);
    return chatPath.test(path) ? { path, private: true } : null;
  }
  try {
    const { pathname } = new URL(value);
    if (!pathname.startsWith(storagePrefix)) return null;
    const path = pathname.slice(storagePrefix.length);
    return chatPath.test(path) ? { path, private: false } : null;
  } catch {
    return null;
  }
}
