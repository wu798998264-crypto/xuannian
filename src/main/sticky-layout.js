'use strict';

const { resizeBounds } = require('./window-gestures');
const fs = require('fs');
const path = require('path');
const { screen, nativeImage } = require('electron');
const { isImageFile, parseFileUrl } = require('./platform');

const STICKY_FREE_GRID_ITEM_SIZE = 112;
const STICKY_FREE_GRID_GAP = 8;
const STICKY_FREE_GRID_COLUMNS = 3;
const STICKY_FREE_GRID_HORIZONTAL_EXTRA = 44;
const STICKY_FREE_GRID_DEFAULT_WIDTH =
  STICKY_FREE_GRID_ITEM_SIZE * STICKY_FREE_GRID_COLUMNS
  + STICKY_FREE_GRID_GAP * (STICKY_FREE_GRID_COLUMNS - 1)
  + STICKY_FREE_GRID_HORIZONTAL_EXTRA;
const STICKY_FREE_GRID_DEFAULT_HEIGHT = 360;

function stickySingleMediaAttachment(note) {
  const attachments = Array.isArray(note?.attachments) ? note.attachments : [];
  if (attachments.length !== 1) return null;
  const item = attachments[0];
  if (item?.kind === 'image' && (item.path || item.preview || item.dataUrl)) return item;
  if (item?.kind === 'video' && (item.path || item.preview || item.dataUrl)) return item;
  if (item?.path || item?.preview || item?.dataUrl || item?.files?.length) return item;
  return null;
}

function stickyRenderableAttachments(note) {
  const attachments = Array.isArray(note?.attachments) ? note.attachments : [];
  const rank = (item) => {
    if (item?.kind === 'image') return 0;
    if (item?.kind === 'video') return 1;
    if (item?.kind === 'audio') return 2;
    if (item?.kind === 'folder') return 3;
    return 4;
  };
  return [...attachments].sort((a, b) => rank(a) - rank(b));
}

function isMediaOnlyStickyAttachmentSet(attachments = []) {
  return attachments.length > 0 && attachments.every((item) => item?.kind === 'image' || item?.kind === 'video');
}

function shouldUseFreeStickyAttachmentGrid(note) {
  const attachments = stickyRenderableAttachments(note);
  return attachments.length > 6 && !isMediaOnlyStickyAttachmentSet(attachments);
}

function stickyAttachmentLayoutRatio(item) {
  if (item?.kind === 'image') {
    const imageSize = imageSizeFromAttachment(item);
    if (imageSize?.width > 0 && imageSize?.height > 0) {
      return Math.max(0.28, Math.min(4.2, imageSize.width / imageSize.height));
    }
  }
  if (item?.kind === 'video') return 16 / 9;
  return 1;
}

function stickyAttachmentGridRatio(note) {
  const attachments = stickyRenderableAttachments(note);
  if (attachments.length < 2) return 0;
  if (shouldUseFreeStickyAttachmentGrid(note)) return 0;
  const visualCount = attachments.filter((item) => item?.kind === 'image' || item?.kind === 'video').length;
  if (attachments.length > 18 && visualCount === 0) return 1;
  const rows = [];
  for (let i = 0; i < attachments.length; i += 2) {
    rows.push(attachments.slice(i, i + 2));
  }
  const rowRatios = rows.map((row) => row.reduce((sum, item) => sum + stickyAttachmentLayoutRatio(item), 0));
  const maxRowRatio = Math.max(1, ...rowRatios);
  return maxRowRatio / rows.length;
}

function singleStickyMediaRatio(item) {
  if (!item) return 0;
  if (item.kind === 'video') return 16 / 9;
  if (item.kind !== 'image') return 1;
  const size = imageSizeFromAttachment(item);
  if (size?.width > 0 && size?.height > 0) return Math.max(0.2, Math.min(6, size.width / size.height));
  return 0;
}

function imageSizeFromAttachment(item) {
  if (!item) return null;
  if (item.kind && item.kind !== 'image') return null;
  const sourceName = String(item.path || item.preview || item.name || '');
  if (sourceName && !isImageFile(sourceName) && !String(item.dataUrl || item.preview || '').startsWith('data:image/')) return null;
  try {
    let image = null;
    if (item.path && path.isAbsolute(String(item.path)) && fs.existsSync(item.path)) {
      image = nativeImage.createFromPath(item.path);
    } else if (String(item.preview || '').startsWith('file://')) {
      const filePath = parseFileUrl(item.preview);
      if (filePath && fs.existsSync(filePath)) image = nativeImage.createFromPath(filePath);
    } else if (String(item.dataUrl || item.preview || '').startsWith('data:image/')) {
      image = nativeImage.createFromDataURL(item.dataUrl || item.preview);
    }
    const size = image && !image.isEmpty() ? image.getSize() : null;
    if (size?.width > 0 && size?.height > 0) return size;
  } catch {}
  return null;
}

function estimateStickyTextHeight(text, contentWidth) {
  const value = String(text || '').trim();
  if (!value) return 0;
  const charsPerLine = Math.max(10, Math.floor(Math.max(180, contentWidth) / 8.2));
  const lines = value.split(/\r?\n/).reduce((sum, line) => (
    sum + Math.max(1, Math.ceil(Array.from(line || ' ').length / charsPerLine))
  ), 0);
  return Math.min(220, Math.max(42, lines * 24));
}

function isLongStickyText(text) {
  const value = String(text || '').trim();
  if (!value) return false;
  const lineCount = value.split(/\r?\n/).length;
  return Array.from(value).length > 160 || lineCount > 5;
}

function visibleStickyTextHeight(text, contentWidth) {
  const estimated = estimateStickyTextHeight(text, contentWidth);
  return isLongStickyText(text) ? Math.min(112, estimated) : estimated;
}

function clampBoundsToArea(bounds, area) {
  const width = Math.min(Math.max(Math.round(bounds.width), 180), Math.max(180, area.width - 24));
  const height = Math.min(Math.max(Math.round(bounds.height), 140), Math.max(140, area.height - 24));
  const x = Math.min(Math.max(Math.round(bounds.x), area.x + 12), area.x + area.width - width - 12);
  const y = Math.min(Math.max(Math.round(bounds.y), area.y + 12), area.y + area.height - height - 12);
  return { x, y, width, height };
}

function stickyWindowLayoutForNote(note, area) {
  if (shouldUseFreeStickyAttachmentGrid(note)) {
    return { width: STICKY_FREE_GRID_DEFAULT_WIDTH, height: STICKY_FREE_GRID_DEFAULT_HEIGHT };
  }
  const gridRatio = stickyAttachmentGridRatio(note);
  if (gridRatio > 0) {
    const hasText = !!String(note?.content || '').trim();
    const horizontalExtra = 24;
    const baseExtra = 38 + 22;
    const maxWidth = Math.min(760, area.width - 48);
    const maxHeight = Math.min(area.height - 48, Math.round(area.height * 0.88));
    let contentWidth = Math.min(maxWidth - horizontalExtra, Math.max(300, Math.round(area.width * 0.36)));
    const heightFor = (width) => (
      baseExtra
      + visibleStickyTextHeight(note?.content, width)
      + (hasText ? 10 : 0)
      + Math.round(width / gridRatio)
    );
    let height = heightFor(contentWidth);
    if (height > maxHeight) {
      const fixed = baseExtra + visibleStickyTextHeight(note?.content, contentWidth) + (hasText ? 10 : 0);
      contentWidth = Math.max(180 - horizontalExtra, Math.floor((maxHeight - fixed) * gridRatio));
      height = heightFor(contentWidth);
    }
    return { width: Math.round(contentWidth + horizontalExtra), height: Math.round(height) };
  }
  const media = stickySingleMediaAttachment(note);
  const ratio = singleStickyMediaRatio(media);
  if (!(ratio > 0)) return { width: 360, height: 360 };
  if (isLongStickyText(note?.content)) return { width: 360, height: 360 };
  const hasText = !!String(note?.content || '').trim();
  const maxWidth = Math.min(920, area.width - 48);
  const maxHeight = Math.min(area.height - 48, Math.round(area.height * 0.88));
  const horizontalExtra = 24;
  const baseExtra = 38 + 22;
  const mediaCaptionHeight = media?.kind === 'video' ? 22 : 0;
  let contentWidth = Math.min(
    maxWidth - horizontalExtra,
    Math.max(280, isLongStickyText(note?.content) ? 360 - horizontalExtra : Math.round(area.width * 0.42)),
  );

  const heightFor = (width) => {
    const textHeight = visibleStickyTextHeight(note?.content, width);
    return baseExtra + textHeight + (hasText ? 10 : 0) + Math.round(width / ratio) + mediaCaptionHeight;
  };

  let height = heightFor(contentWidth);
  if (height > maxHeight) {
    const textHeight = visibleStickyTextHeight(note?.content, contentWidth);
    const fixed = baseExtra + textHeight + (hasText ? 10 : 0) + mediaCaptionHeight;
    contentWidth = Math.max(180 - horizontalExtra, Math.floor((maxHeight - fixed) * ratio));
    height = heightFor(contentWidth);
  }
  return {
    width: Math.round(contentWidth + horizontalExtra),
    height: Math.round(height),
  };
}

function initialStickyImageLayout(note, windowSize) {
  if (shouldUseFreeStickyAttachmentGrid(note)) return null;
  const gridRatio = stickyAttachmentGridRatio(note);
  if (gridRatio > 0 && windowSize?.width > 0 && windowSize?.height > 0) {
    const horizontalExtra = 24;
    const contentWidth = Math.max(80, windowSize.width - horizontalExtra);
    return {
      ratio: Math.max(0.2, Math.min(6, gridRatio)),
      horizontalExtra,
      extraHeight: Math.max(0, Math.round(windowSize.height - contentWidth / gridRatio)),
      textFlexible: isLongStickyText(note?.content),
    };
  }
  const ratio = singleStickyMediaRatio(stickySingleMediaAttachment(note));
  if (!(ratio > 0) || !(windowSize?.width > 0) || !(windowSize?.height > 0)) return null;
  const horizontalExtra = 24;
  const contentWidth = Math.max(80, windowSize.width - horizontalExtra);
  return {
    ratio,
    horizontalExtra,
    extraHeight: Math.max(0, Math.round(windowSize.height - contentWidth / ratio)),
    textFlexible: isLongStickyText(note?.content),
  };
}

function normalizeStickyImageLayout(layout) {
  if (typeof layout === 'number') {
    const ratio = Number(layout) || 0;
    return ratio > 0 ? { ratio, extraHeight: 0, horizontalExtra: 0 } : null;
  }
  const ratio = Number(layout?.ratio) || 0;
  if (!(ratio > 0)) return null;
  return {
    ratio: Math.max(0.2, Math.min(6, ratio)),
    extraHeight: Math.max(0, Math.min(1000, Number(layout?.extraHeight) || 0)),
    horizontalExtra: Math.max(0, Math.min(200, Number(layout?.horizontalExtra) || 0)),
    textFlexible: !!layout?.textFlexible,
  };
}

function fitStickyWindowToImageLayout(win, layout) {
  if (!win || win.isDestroyed() || !layout?.ratio) return false;
  const current = win.getBounds();
  const display = screen.getDisplayMatching(current);
  const area = display.workArea;
  const horizontalExtra = layout.horizontalExtra || 0;
  const extraHeight = layout.extraHeight || 0;
  const minContentWidth = Math.max(80, 180 - horizontalExtra, (140 - extraHeight) * layout.ratio);
  const maxContentWidth = Math.max(minContentWidth, Math.min(
    area.width - 24 - horizontalExtra,
    (area.height - 24 - extraHeight) * layout.ratio,
  ));
  const contentWidth = Math.min(maxContentWidth, Math.max(minContentWidth, current.width - horizontalExtra));
  const width = Math.round(contentWidth + horizontalExtra);
  const height = Math.round(contentWidth / layout.ratio + extraHeight);
  const next = clampBoundsToArea({
    x: current.x + Math.round((current.width - width) / 2),
    y: current.y,
    width,
    height,
  }, area);
  win.setBounds(next, false);
  return true;
}

function stickyInitialBoundsForSize(size) {
  const point = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(point);
  const area = display.workArea;
  return clampBoundsToArea({
    width: size.width,
    height: size.height,
    x: point.x - Math.round(size.width / 2),
    y: point.y - 48,
  }, area);
}

function resizeStickyBoundsFromPointer(session, point) {
  const { x, y, width, height } = session.bounds;
  const right = x + width, bottom = y + height;
  const minWidth = 180, minHeight = 140;
  const next = resizeBounds(session, point, minWidth, minHeight);

  const layout = normalizeStickyImageLayout(session.aspectRatio);
  const ratio = Number(layout?.ratio) || 0;
  if (ratio > 0) {
    const horizontalExtra = Number(layout.horizontalExtra) || 0;
    const extraHeight = Number(layout.extraHeight) || 0;
    const changedWidth = session.edge.includes('e') || session.edge.includes('w');
    const changedHeight = session.edge.includes('n') || session.edge.includes('s');
    if (layout.textFlexible && changedHeight && !changedWidth) {
      return next;
    }
    const preferWidth = changedWidth || !changedHeight;
    const area = session.area;
    const minContentWidth = Math.max(80, minWidth - horizontalExtra, (minHeight - extraHeight) * ratio);
    const minFlexibleExtra = layout.textFlexible ? Math.min(extraHeight, 36) : extraHeight;
    const maxContentWidth = area ? Math.max(minContentWidth, Math.min(
      area.width - 24 - horizontalExtra,
      (area.height - 24 - minFlexibleExtra) * ratio,
    )) : Number.POSITIVE_INFINITY;
    const requestedContentWidth = preferWidth
      ? next.width - horizontalExtra
      : (next.height - extraHeight) * ratio;
    const contentWidth = Math.min(maxContentWidth, Math.max(minContentWidth, requestedContentWidth));
    const effectiveExtraHeight = layout.textFlexible && area
      ? Math.min(extraHeight, Math.max(minFlexibleExtra, area.height - 24 - contentWidth / ratio))
      : extraHeight;
    next.width = Math.round(contentWidth + horizontalExtra);
    next.height = Math.round(contentWidth / ratio + effectiveExtraHeight);
    if (session.edge.includes('w')) next.x = right - next.width;
    if (session.edge.includes('n')) next.y = bottom - next.height;
  }

  return next;
}

module.exports = {
  clampBoundsToArea, stickyWindowLayoutForNote, initialStickyImageLayout,
  normalizeStickyImageLayout, fitStickyWindowToImageLayout, stickyInitialBoundsForSize,
  resizeStickyBoundsFromPointer,
};
