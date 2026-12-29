// Capture non-bubbling enter/leave once per page. Newly mounted rows need
// no listeners and a virtual list can discard its cards without retaining them.
function bindHoverPreview({ quick = false } = {}) {
  const popup = document.getElementById(quick ? 'hoverPreview' : 'imageHoverPreview');
  const image = popup.querySelector('img');
  const player = popup.querySelector('video');
  const selector = quick ? '.quick-previewable' : '.previewable-image';
  const excluded = '#noteAttachmentPreview,#stickyAttachmentPreview,#editAttachmentContent,#modalBox .edit-attachment-content,.sticky-card';
  let anchor;
  const removed = new MutationObserver(() => { if (!anchor?.isConnected) hide(); });
  function hide() {
    if (!anchor) return;
    removed.disconnect();
    anchor = null;
    popup.classList.remove('show','video');
    image.removeAttribute('src');
    if (player.hasAttribute('src')) {
      player.pause();
      player.removeAttribute('src');
      player.load();
    }
  }
  function preview(event) {
    const element = event.target;
    if (!element.matches) return;
    const picture = element.matches(selector);
    const click = event.type !== 'mouseenter';
    if (!picture && (click || !element.matches('.video-thumb,video[data-video-thumb]'))) return;
    if (!quick && element.closest(excluded)) return;
    if (click) {
      if (event.type === 'click' && element.closest('[data-edit-attachment-index],[data-idea-attachment]')) return;
      event.stopPropagation();
    }
    const media = picture || element.tagName === 'VIDEO' ? element : element.querySelector('video[data-video-thumb]');
    if (!media || (!picture && (media.closest('.video-thumb.failed') || media.readyState < 2
      || (!quick && media.closest('#modalBox'))))) return;
    const target = picture ? element : media.closest('.video-thumb') || media;
    if (target === anchor) return;
    const src = media.dataset.previewImage || media.currentSrc || media.src;
    if (!src) return;
    hide();
    anchor = target;
    if (picture) image.src = src;
    else {
      player.src = src;
      player.currentTime = media.currentTime > 0 ? media.currentTime : 0.1;
      popup.classList.add('video');
    }
    const rect = target.getBoundingClientRect();
    const margin = quick ? 8 : 12;
    popup.style.left = Math.max(margin, Math.min(rect.right + margin, innerWidth - (quick ? 340 : 540))) + 'px';
    popup.style.top = Math.max(margin, Math.min(rect.top, innerHeight - (quick ? 280 : 440))) + 'px';
    popup.classList.add('show');
    removed.observe(document.body, { subtree:true, childList:true });
  }
  document.addEventListener('mouseenter', preview, true);
  document.addEventListener('mouseleave', event => { if (event.target === anchor) hide(); }, true);
  if (!quick) for (const type of ['click','dblclick']) document.addEventListener(type, preview, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
  document.addEventListener('visibilitychange', () => { if (document.hidden) hide(); });
}
