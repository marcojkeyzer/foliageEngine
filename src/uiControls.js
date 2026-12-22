/** Shared scene-chrome behavior, independent of the renderer and scene modules. */

export function isTextEntryElement(element) {
  if (!element) return false;
  const tag = element.tagName?.toLowerCase();
  if (element.isContentEditable || element.getAttribute?.('contenteditable') === 'true') return true;
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag !== 'input') return false;
  const type = (element.getAttribute?.('type') || element.type || 'text').toLowerCase();
  return !['button', 'checkbox', 'radio', 'range', 'color', 'file', 'submit', 'reset', 'image', 'hidden']
    .includes(type);
}

export function restoreSceneFocus(canvas, force = false) {
  const active = document.activeElement;
  if (!force && isTextEntryElement(active)) return false;
  const canRestore = force || !active || active === document.body
    || active === document.documentElement || active?.tagName === 'BUTTON'
    || active?.closest?.('.lil-gui');
  if (!canRestore) return false;
  canvas.focus({ preventScroll: true });
  return document.activeElement === canvas;
}

/** Keep keyboard controls usable after pointer interaction with non-text controls. */
export function installSceneFocus(canvas) {
  canvas.tabIndex = 0;
  canvas.setAttribute('data-scene-focus', '');
  let focusTimer = 0;
  const onPointerUp = (event) => {
    const target = event.target;
    if (isTextEntryElement(target)) return;
    const control = target?.closest?.(
      'button, input[type="range"], input[type="checkbox"], input[type="radio"], .scene-card'
    ) || target?.closest?.('.lil-gui .controller');
    if (!control) return;
    // lil-gui stops propagation and may focus its numeric input in its own
    // handler. Capture the event, then restore focus after that handler finishes.
    clearTimeout(focusTimer);
    focusTimer = setTimeout(() => restoreSceneFocus(canvas, true), 0);
  };
  document.addEventListener('pointerup', onPointerUp, true);
  return {
    restore: (force = false) => restoreSceneFocus(canvas, force),
    dispose: () => {
      clearTimeout(focusTimer);
      document.removeEventListener('pointerup', onPointerUp, true);
    },
  };
}

/** Install the persistent scene-independent menu button. */
export function installGlobalMenu(canvas) {
  const button = document.getElementById('global-menu');
  if (!button) return { dispose() {} };
  button.hidden = false;
  const onClick = () => {
    const doc = canvas.ownerDocument;
    if (doc.pointerLockElement === canvas) doc.exitPointerLock?.();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const url = new URL(location.href);
    url.search = '';
    url.searchParams.set('menu', '1');
    location.href = url.toString();
  };
  button.addEventListener('click', onClick);
  return {
    dispose: () => {
      button.removeEventListener('click', onClick);
      button.hidden = true;
    },
  };
}
