/**
 * Cross-browser clipboard copy helper with textarea + execCommand fallback.
 * Returns true only if text was actually copied.
 */
export async function copyTextToClipboard(text) {
  if (text === undefined || text === null) return false;
  const str = String(text);

  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(str);
      return true;
    } catch {
      // Fall through to legacy execCommand path (e.g. non-HTTPS / denied permission)
    }
  }

  if (typeof document === 'undefined' || !document.body) return false;

  let textArea = null;
  try {
    textArea = document.createElement('textarea');
    textArea.value = str;
    textArea.setAttribute('readonly', '');
    textArea.style.position = 'fixed';
    textArea.style.top = '-9999px';
    textArea.style.left = '-9999px';
    textArea.style.opacity = '0';
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    textArea.setSelectionRange(0, str.length);
    return Boolean(document.execCommand && document.execCommand('copy'));
  } catch {
    return false;
  } finally {
    if (textArea && textArea.parentNode) {
      textArea.parentNode.removeChild(textArea);
    }
  }
}
