import { useCallback, useRef, type KeyboardEvent } from 'react';

const MAC_IME_GRACE_MS = 100;

/**
 * Reliable IME composition guard across Chrome, Safari, and Firefox on macOS/Windows.
 * Prevents Chinese/Japanese/Korean IME Enter-to-commit (e.g. committing English text
 * while in Pinyin IME) from accidentally submitting chat inputs.
 */
export function useImeGuard() {
  const composingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);

  const onCompositionStart = useCallback(() => {
    composingRef.current = true;
  }, []);

  const onCompositionEnd = useCallback(() => {
    composingRef.current = false;
    lastCompositionEndAtRef.current = performance.now();
  }, []);

  const isImeEvent = useCallback((e: KeyboardEvent<HTMLElement>): boolean => {
    const native = e.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
    if (native?.isComposing || e.keyCode === 229 || native?.keyCode === 229 || e.key === 'Process') {
      return true;
    }
    if (composingRef.current) return true;
    if (e.key === 'Enter' && performance.now() - lastCompositionEndAtRef.current < MAC_IME_GRACE_MS) {
      return true;
    }
    return false;
  }, []);

  return {
    onCompositionStart,
    onCompositionEnd,
    isImeEvent,
  };
}
