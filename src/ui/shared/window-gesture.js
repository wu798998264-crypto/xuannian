// One pointer stream per window. Capture before awaiting the native start
// so a quick release or a blur cannot leave a drag running in the background.
let activeWindowGesture = null;
let previousWindowGesture = Promise.resolve();
function bindWindowGesture(handle, { begin, update, end, accept, onPress, onDrag, threshold = 0 }) {
  if (!handle || !begin || !update || !end || handle.dataset.windowGesture) return;
  handle.dataset.windowGesture = '1';
  const point = event => ({ x: event.screenX, y: event.screenY });
  handle.addEventListener('pointerdown', event => {
    if (activeWindowGesture || event.button !== 0 || (accept && !accept(event))) return;
    if (!threshold) event.preventDefault();
    const start = point(event), id = event.pointerId;
    const stream = activeWindowGesture = new AbortController();
    const options = { capture:true, signal:stream.signal };
    let pending, frame, started, ready, last = start;
    const flush = () => {
      frame = 0;
      if (!started || !pending) return;
      if (pending.x !== last.x || pending.y !== last.y) update(pending);
      last = pending;
      pending = null;
    };
    const finish = e => {
      if (e?.type === 'blur' && e.target !== window) return;
      if (activeWindowGesture !== stream || (e?.pointerId != null && e.pointerId !== id)) return;
      activeWindowGesture = null;
      stream.abort();
      if (frame) cancelAnimationFrame(frame);
      try { handle.releasePointerCapture(id); } catch {}
      if (ready) {
        if (e?.type === 'pointerup') pending = point(e);
        // Serialize a release with the next press even when native IPC is late.
        previousWindowGesture = ready.then(() => {
          if (!started) return;
          try { flush(); } finally { end(); }
        }).catch(() => {});
      }
    };
    const launch = () => {
      onDrag?.();
      try { handle.setPointerCapture(id); } catch {}
      ready = previousWindowGesture.then(() => begin(start)).then(ok => {
        started = ok;
        if (!ok) finish();
        else if (pending && !stream.signal.aborted) flush();
      }, () => finish());
    };
    window.addEventListener('pointermove', e => {
      if (e.pointerId !== id) return;
      if (!ready) {
        if (Math.hypot(e.screenX - start.x, e.screenY - start.y) <= threshold) return;
        launch();
      }
      e.preventDefault();
      pending = point(e);
      if (started && !frame) frame = requestAnimationFrame(flush);
    }, options);
    for (const name of ['pointerup','pointercancel','blur','dragstart']) window.addEventListener(name, finish, options);
    handle.addEventListener('lostpointercapture', finish, options);
    onPress?.();
    if (!threshold && !stream.signal.aborted) launch();
  });
}

function bindWindowEdges(begin, update, end, onPress) {
  if (!begin) return;
  for (const handle of document.querySelectorAll('[data-resize-edge]')) {
    bindWindowGesture(handle, {begin:point=>begin(handle.dataset.resizeEdge, point), update, end, onPress});
  }
}
