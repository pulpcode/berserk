/** Copy text to the system clipboard, falling back to execCommand on non-HTTPS origins. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand when Clipboard API rejects.
    }
  }
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function' || !document.body) {
    return false;
  }
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const selection = typeof window !== 'undefined' ? window.getSelection() : null;
  const savedRanges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange())
    : [];
  const host = active?.closest('dialog[open]') ?? document.body;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.readOnly = true;
  textarea.tabIndex = -1;
  textarea.setAttribute('aria-hidden', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '0';
  textarea.style.width = '1px';
  textarea.style.height = '1px';
  textarea.style.padding = '0';
  textarea.style.border = '0';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  host.appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea.remove();
    if (selection) {
      try {
        selection.removeAllRanges();
        for (const range of savedRanges) {
          if (range.startContainer.isConnected && range.endContainer.isConnected) {
            selection.addRange(range);
          }
        }
      } catch {
        // Ignore selection restoration errors when DOM nodes changed.
      }
    }
    if (active?.isConnected) active.focus({ preventScroll: true });
  }
}
