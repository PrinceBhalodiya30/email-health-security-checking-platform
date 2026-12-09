'use client';

import { RefObject, useEffect } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true',
  );
}

export function useDialogFocusTrap(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  onEscape?: () => void,
) {
  useEffect(() => {
    if (!open) return;

    const previousFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = containerRef.current;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    // Mark sibling body children inert while modal is open (when portaled to body)
    const inerted: HTMLElement[] = [];
    if (container) {
      const portalRoot = container.closest('[data-modal-portal="true"]');
      for (const child of Array.from(document.body.children)) {
        if (
          child instanceof HTMLElement &&
          child !== portalRoot &&
          child.tagName !== 'SCRIPT' &&
          child.tagName !== 'STYLE' &&
          !child.inert
        ) {
          child.inert = true;
          inerted.push(child);
        }
      }
    }

    // Move focus into the dialog
    const rafId = requestAnimationFrame(() => {
      const el = containerRef.current;
      if (!el) return;
      const focusables = getFocusableElements(el);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        el.focus();
      }
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onEscape?.();
        return;
      }

      if (event.key !== 'Tab') return;
      const el = containerRef.current;
      if (!el) return;

      const focusables = getFocusableElements(el);
      if (focusables.length === 0) {
        event.preventDefault();
        el.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (event.shiftKey) {
        if (active === first || !el.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !el.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      for (const child of inerted) {
        child.inert = false;
      }
      if (previousFocused && document.contains(previousFocused)) {
        previousFocused.focus();
      }
    };
  }, [open, containerRef, onEscape]);
}
