const fs = require('fs');
const path = require('path');
const { sameMediaFile, copyToFolder, moveUnique, movePathAcrossVolumes } = require('./media-files');

const VIDEO_EXTENSIONS = new Set([
  'mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'wmv', 'flv', 'mpeg', 'mpg', 'ts', 'm2ts',
]);
const AUDIO_EXTENSIONS = new Set([
  'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'wma', 'aiff', 'ape', 'lrc',
]);
const IMAGE_EXTENSIONS = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif', 'heic', 'heif',
]);
const LYRICS_EXTENSIONS = new Set(['lrc']);
const MEDIA_KIND_DIRECTORIES = Object.freeze({ video: '视频', audio: '音乐', image: '图片' });
const MEDIA_LIBRARY_KINDS = Object.freeze(['video', 'audio', 'image']);
const MEDIA_LIST_CACHE_TTL_MS = 3000;
const mediaCollectionCache = new Map();
const mediaFilesCache = new Map();

// An invalidated promise can finish without publishing over its replacement.
async function mediaScan(cache, key, force, read) {
  const old = cache.get(key);
  if (!force && old && old.until > Date.now()) return old.value;
  const entry = { until: Infinity };
  entry.value = read().then(value => {
    entry.until = Date.now() + MEDIA_LIST_CACHE_TTL_MS;
    return value;
  }).catch(error => {
    if (cache.get(key) === entry) cache.delete(key);
    throw error;
  });
  cache.set(key, entry);
  return entry.value;
}

async function entriesOf(directory) {
  try { return await fs.promises.readdir(directory, { withFileTypes: true }); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function invalidateMediaListCache() {
  mediaCollectionCache.clear();
  mediaFilesCache.clear();
}
const { VIDEO_PROVIDERS, detectVideoProvider, extractHttpUrl, hostMatches, normalizedHost } = require('./video-providers');

const PORTAL_HOSTS = new Set([
  'dlpanda.com',
  'seekin.ai',
  'xiaohongshua.com',
  'hellotik.app',
  'gequbao.com',
  'bilibili.com',
]);

function mediaKindForPath(filePath) {
  const extension = path.extname(String(filePath || '')).slice(1).toLowerCase();
  if (VIDEO_EXTENSIONS.has(extension)) return 'video';
  if (AUDIO_EXTENSIONS.has(extension)) return 'audio';
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  return '';
}

function isLyricsPath(filePath) {
  return LYRICS_EXTENSIONS.has(path.extname(String(filePath || '')).slice(1).toLowerCase());
}

function bilibiliEpisodeId(value) {
  const sourceUrl = extractHttpUrl(value);
  if (!sourceUrl) return '';
  try {
    const parsed = new URL(sourceUrl);
    if (!hostMatches(normalizedHost(parsed.hostname), ['bilibili.com'])) return '';
    return parsed.pathname.match(/\/bangumi\/play\/ep(\d+)/i)?.[1] || '';
  } catch {
    return '';
  }
}

const BILIBILI_QUALITY_LABELS = Object.freeze({
  127: '8K',
  126: '杜比视界',
  125: 'HDR',
  120: '4K',
  116: '1080P60',
  112: '1080P+',
  80: '1080P',
  74: '720P60',
  64: '720P',
  32: '480P',
  16: '360P',
  6: '240P',
});

function bilibiliVideoIdentity(value) {
  const sourceUrl = extractHttpUrl(value);
  if (!sourceUrl) return null;
  try {
    const parsed = new URL(sourceUrl);
    if (!hostMatches(normalizedHost(parsed.hostname), ['bilibili.com'])) return null;
    const token = parsed.pathname.match(/\/video\/(BV[0-9A-Za-z]+|av\d+)/i)?.[1] || '';
    if (!token) return null;
    return /^BV/i.test(token)
      ? { bvid: token, aid: '' }
      : { bvid: '', aid: token.replace(/^av/i, '') };
  } catch {
    return null;
  }
}

function bilibiliViewApiUrl(value) {
  const identity = bilibiliVideoIdentity(value);
  if (!identity) return '';
  return identity.bvid
    ? `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(identity.bvid)}`
    : `https://api.bilibili.com/x/web-interface/view?aid=${encodeURIComponent(identity.aid)}`;
}

function bilibiliProgressiveApiUrl(value, quality = 80, cid = '') {
  const episodeId = bilibiliEpisodeId(value);
  const qn = Math.max(6, Math.min(127, Number(quality) || 80));
  if (episodeId) {
    return `https://api.bilibili.com/pgc/player/web/playurl?ep_id=${episodeId}&qn=${qn}&fnval=0&fourk=1`;
  }
  const identity = bilibiliVideoIdentity(value);
  const pageId = String(cid || '').trim();
  if (!identity || !/^\d+$/.test(pageId)) return '';
  const identityQuery = identity.bvid
    ? `bvid=${encodeURIComponent(identity.bvid)}`
    : `avid=${encodeURIComponent(identity.aid)}`;
  return `https://api.bilibili.com/x/player/playurl?${identityQuery}&cid=${encodeURIComponent(pageId)}&qn=${qn}&fnval=0&fourk=1`;
}

function bilibiliQualityLabel(value, fallback = '') {
  const quality = Number(value || 0);
  return BILIBILI_QUALITY_LABELS[quality] || String(fallback || '').trim() || `清晰度 ${quality}`;
}

function bilibiliPlaybackAccess(payload = {}) {
  const result = payload?.result || payload?.data || {};
  const enabled = (value) => value === true || value === 1 || value === '1';
  const downloads = Array.isArray(result.durl) ? result.durl : [];
  const sourceDurationMs = Math.max(0, Number(result.timelength || 0));
  const deliveredDurationMs = downloads.reduce((total, item) => (
    total + Math.max(0, Number(item?.length || 0))
  ), 0);
  const explicitlyPreview = enabled(result.is_preview) || enabled(result.isPreview);
  const clearlyTruncated = sourceDurationMs >= 90000
    && deliveredDurationMs > 0
    && deliveredDurationMs + 5000 < sourceDurationMs * 0.5;
  return {
    previewOnly: explicitlyPreview || clearlyTruncated,
    drm: enabled(result.is_drm) || enabled(result.isDrm),
    sourceDurationMs,
    deliveredDurationMs,
  };
}

function bilibiliProgressiveOptions(payloads = []) {
  const options = new Map();
  for (const payload of Array.isArray(payloads) ? payloads : []) {
    const result = payload?.result || payload?.data;
    if (!result || Number(payload?.code || 0) !== 0) continue;
    const access = bilibiliPlaybackAccess(payload);
    if (access.previewOnly || access.drm) continue;
    const quality = Number(result.quality || 0);
    const downloads = Array.isArray(result.durl) ? result.durl : [];
    if (!quality || downloads.length !== 1 || !/^https?:\/\//i.test(String(downloads[0]?.url || ''))) continue;
    const descriptions = new Map((Array.isArray(result.accept_quality) ? result.accept_quality : []).map((item, index) => (
      [Number(item || 0), String((Array.isArray(result.accept_description) ? result.accept_description[index] : '') || '').trim()]
    )));
    const bytes = Math.max(0, Number(downloads[0]?.size || 0));
    const sizeLabel = bytes > 0
      ? ` · ${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`
      : '';
    const option = {
      label: `${bilibiliQualityLabel(quality, descriptions.get(quality))}${sizeLabel}`,
      href: String(downloads[0].url),
      quality,
      source: 'bilibili',
    };
    const previous = options.get(quality);
    if (!previous || bytes > Number(previous.bytes || 0)) options.set(quality, { ...option, bytes });
  }
  return [...options.values()]
    .sort((left, right) => Number(right.quality || 0) - Number(left.quality || 0))
    .map(({ bytes: _bytes, ...option }) => option);
}

function scoreMediaDownloadQualityLabel(value) {
  const label = String(value || '').trim().toLowerCase();
  if (!label || /(?:复制|copy)/i.test(label)) return -1;
  if (!/(?:无水印|no\s*watermark|原画|original|最高|best|超清|高清|ultra\s*hd|uhd|full\s*hd|fhd|\bhd\b|(?:8|4|2)\s*k|\b\d{3,4}\s*p\b)/i.test(label)) return -1;

  let score = 100;
  if (/(?:原画|original|最高|best)/i.test(label)) score = Math.max(score, 12000);
  if (/(?:8\s*k)/i.test(label)) score = Math.max(score, 8000);
  if (/(?:4\s*k)/i.test(label)) score = Math.max(score, 4000);
  if (/(?:2\s*k)/i.test(label)) score = Math.max(score, 2000);
  if (/(?:超清|ultra\s*hd|uhd)/i.test(label)) score = Math.max(score, 2160);
  if (/(?:full\s*hd|fhd)/i.test(label)) score = Math.max(score, 1080);
  if (/(?:高清|\bhd\b)/i.test(label)) score = Math.max(score, 720);

  const resolutionMatches = label.match(/\b\d{3,4}\s*p?\b/gi) || [];
  for (const match of resolutionMatches) {
    const resolution = Number.parseInt(match, 10);
    if (Number.isFinite(resolution)) score = Math.max(score, resolution);
  }

  const sizeMatch = label.match(/(\d+(?:\.\d+)?)\s*(gb|mb|kb)\b/i);
  if (sizeMatch) {
    const amount = Number.parseFloat(sizeMatch[1]);
    const unit = sizeMatch[2].toLowerCase();
    const megabytes = unit === 'gb' ? amount * 1024 : (unit === 'kb' ? amount / 1024 : amount);
    if (Number.isFinite(megabytes)) score += Math.min(0.99, megabytes / 100000);
  }
  return score;
}

function sanitizeMediaVideoTitle(value, sourceValue = '') {
  const provider = detectVideoProvider(sourceValue);
  const isDouyinSource = provider?.id === 'douyin';
  const clean = (input, { stripSocialMetadata = false } = {}) => {
    let title = String(input || '').normalize('NFKC');
    if (stripSocialMetadata) {
      title = title
        // 抖音分享文本常见的随机口令，例如“8.55 v@l.fB 03/18 Fcn:/”。
        .replace(/^\s*\d+(?:\.\d+)?\s+/u, ' ')
        .replace(/^\s*[A-Za-z0-9]@[A-Za-z0-9._-]+(?:\s+\d{1,2}\/\d{1,2})?\s+/u, ' ')
        .replace(/^\s*(?!https?:)[A-Za-z0-9]{1,12}:\/?\s*/iu, ' ')
        .replace(/(?:复制)?打开(?:抖音|Dou音)[，,\s]*(?:看看|搜索)?\s*(?:【[^】\n]{0,80}(?:的作品)?】)?[，,：:\s]*/giu, ' ')
        .replace(/(?:复制此链接|复制链接|长按复制(?:此条|这条)?消息|打开抖音搜索|直接观看视频|粘贴到抖音)[，,：:\s]*/giu, ' ')
        .replace(/(?:^|\s)@[\p{L}\p{N}_.-]+/gu, ' ')
        .replace(/#[^\s#，。！？、；：,.!?;:]+/gu, ' ')
        .replace(/(?:^|\s)\d{1,2}\/\d{1,2}\s+[A-Za-z]@[\p{L}\p{N}._-]+\s*$/gu, ' ');
    }
    return title
      .replace(/https?:\/\/[^\s<>"']+/gi, ' ')
      .replace(/(?:复制此链接|复制链接|打开(?:抖音|Dou音|小红书|快手|哔哩哔哩|B站|TikTok|X|Twitter)[^。！？!?\n]{0,80}|直接观看视频)[。！？!?\s]*$/gi, ' ')
      .replace(/\b(?:download|original|best|video|mp4|m4v|mov|webm|mkv)\b/gi, ' ')
      .replace(/(?:下载视频|立即下载|无水印下载|原画下载|最高画质|超清|高清)/g, ' ')
      .replace(/\b\d{3,4}\s*p\b/gi, ' ')
      .replace(/\b\d+(?:\.\d+)?\s*(?:gb|mb|kb)\b/gi, ' ')
      .replace(/[\u0000-\u001f\u007f-\u009f\uFFFD]/g, ' ')
      .replace(/[^\p{L}\p{N}\s，。！？、；：,.!?;:（）()《》【】「」『』—_-]/gu, ' ')
      .replace(/([，。！？、；：,.!?;:])\1+/g, '$1')
      .replace(/\s+/g, ' ')
      .replace(/^[\s，。！？、；：,.!?;:_-]+|[\s，。！？、；：,.!?;:_-]+$/g, '')
      .trim();
  };
  const genericTitle = /^(?:免费的?社交媒体视频下载|视频下载|社交媒体视频|抖音(?:tiktok)?(?:无水印)?|dlpanda(?:\.com)?|seekin|download|已解析视频|视频)$/i;
  const providerJunkTitle = (title) => /(?:dlpanda|seekin).*(?:下载|download)|(?:抖音|tiktok).*(?:无水印|解析|download)/i.test(String(title || ''));
  const sourceTitle = isDouyinSource ? clean(sourceValue, { stripSocialMetadata: true }) : '';
  let title = sourceTitle || clean(value);
  if (!title || genericTitle.test(title) || (!sourceTitle && providerJunkTitle(title))) {
    title = clean(String(sourceValue || '').replace(extractHttpUrl(sourceValue), ' '), {
      stripSocialMetadata: isDouyinSource,
    });
  }
  if (!title || genericTitle.test(title) || providerJunkTitle(title)) {
    let token = '';
    try {
      const url = new URL(provider?.sourceUrl || extractHttpUrl(sourceValue));
      token = url.pathname.split('/').filter(Boolean).pop() || '';
    } catch {}
    title = [provider?.label || '视频', clean(token).slice(0, 32)].filter(Boolean).join('-');
  }
  return Array.from(title || '视频').slice(0, 100).join('').trim();
}

function musicSearchUrl(keyword) {
  const query = String(keyword || '').trim();
  return query
    ? `https://www.gequbao.com/s/${encodeURIComponent(query)}`
    : 'https://www.gequbao.com/';
}

function isAllowedPortalUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:') return false;
    const host = normalizedHost(url.hostname);
    return [...PORTAL_HOSTS].some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

async function mapWithConcurrency(items, limit, worker) {
  const result = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      result[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return result;
}

function normalizedPathKey(filePath) {
  const resolved = path.resolve(String(filePath || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathInside(filePath, directory) {
  const relative = path.relative(path.resolve(String(directory || '')), path.resolve(String(filePath || '')));
  return !!relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function sanitizeCollectionName(value) {
  const name = String(value || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/[. ]+$/g, '')
    .slice(0, 48);
  if (!name || name === '.' || name === '..') return '';
  return name;
}

function mediaTypeDirectory(directory, kind) {
  const folder = MEDIA_LIBRARY_KINDS.includes(kind) && MEDIA_KIND_DIRECTORIES[kind];
  return folder ? path.join(String(directory || ''), folder) : '';
}

function mediaCollectionDirectory(directory, kind, collection = '') {
  const typeDirectory = mediaTypeDirectory(directory, kind);
  if (!typeDirectory) return '';
  const name = sanitizeCollectionName(collection);
  return name ? path.join(typeDirectory, name) : typeDirectory;
}

// The configured root may itself be a user-selected mounted directory.
// Descendants, however, must be ordinary folders, never junctions or links.
function exactCollection(value) {
  return typeof value === 'string' && sanitizeCollectionName(value) === value
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value);
}

function ensureMediaDestination(root, kind, collection = '') {
  if (!path.isAbsolute(root) || !MEDIA_LIBRARY_KINDS.includes(kind) || !exactCollection(collection)) {
    throw new Error('媒体分类路径无效');
  }
  fs.mkdirSync(root, { recursive: true });
  let directory = root;
  for (const part of [MEDIA_KIND_DIRECTORIES[kind], collection].filter(Boolean)) {
    directory = path.join(directory, part);
    let stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!stat) {
      try { fs.mkdirSync(directory); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      stat = fs.lstatSync(directory);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('分类目录不可用');
  }
  return directory;
}

async function managedDirectory(root, target) {
  const relative = path.relative(root, target);
  if (!isPathInside(target, root)) return false;
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    const stat = await fs.promises.lstat(current).catch(error => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    });
    if (!stat?.isDirectory() || stat.isSymbolicLink()) return false;
  }
  return true;
}

async function scanMediaFilesInDirectory(directory, favorite, location, collection, remaining) {
  if (remaining <= 0) return [];
  const entries = await entriesOf(directory);
  const candidates = entries
    .filter((entry) => entry.isFile() && mediaKindForPath(entry.name) && !(favorite && isLyricsPath(entry.name)))
    .slice(0, remaining);
  const items = await mapWithConcurrency(candidates, 24, async (entry) => {
    const filePath = path.join(directory, entry.name);
    try {
      const stat = await fs.promises.lstat(filePath);
      if (!stat.isFile()) return null;
      return {
        path: filePath,
        directory,
        name: entry.name,
        kind: mediaKindForPath(entry.name),
        lyrics: isLyricsPath(entry.name),
        size: stat.size,
        modifiedAt: stat.mtimeMs,
        favorite: !!favorite,
        location,
        collection: collection || '',
      };
    } catch {
      return null;
    }
  });
  return items.filter(Boolean);
}

async function listCollectionNames(directory, kind, options = {}) {
  const typeDirectory = mediaTypeDirectory(directory, kind);
  if (!typeDirectory) return [];
  return mediaScan(mediaCollectionCache, normalizedPathKey(typeDirectory), options.force, async () =>
    (await managedDirectory(directory, typeDirectory) ? await entriesOf(typeDirectory) : [])
      .filter(entry => entry.isDirectory() && sanitizeCollectionName(entry.name) === entry.name)
      .map(entry => entry.name)
      .sort((a, b) => a.localeCompare(b, 'zh-CN')));
}

async function listMediaCollections(directory, options = {}) {
  const entries = await Promise.all(MEDIA_LIBRARY_KINDS.map(async kind => [kind, await listCollectionNames(directory, kind, options)]));
  return Object.fromEntries(entries);
}

async function listManagedMediaFiles(directory, favorite = false, limit = 100000, options = {}) {
  const root = String(directory || '').trim();
  if (!root || !path.isAbsolute(root)) return [];
  const requestedLimit = Number(limit);
  if (Number.isFinite(requestedLimit) && requestedLimit <= 0) return [];
  const maxItems = Math.max(1, requestedLimit || 100000);
  const location = favorite ? 'favorites' : 'downloads';
  const items = [];
  for (const kind of MEDIA_LIBRARY_KINDS) {
    if (items.length >= maxItems) break;
    const typeDirectory = mediaTypeDirectory(root, kind);
    if (!await managedDirectory(root, typeDirectory)) continue;
    const unclassified = await scanMediaFilesInDirectory(typeDirectory, favorite, location, '', maxItems - items.length);
    for (const item of unclassified) if (item.kind === kind) items.push(item);
    const collections = await listCollectionNames(root, kind, options);
    for (const collection of collections) {
      if (items.length >= maxItems) break;
      const folder = mediaCollectionDirectory(root, kind, collection);
      if (!await managedDirectory(root, folder)) continue;
      const collected = await scanMediaFilesInDirectory(
        folder,
        favorite,
        location,
        collection,
        maxItems - items.length,
      );
      for (const item of collected) if (item.kind === kind) items.push(item);
    }
  }
  return items;
}

async function scanMediaDirectory(directory, favorite = false, limit = 2500, options = {}) {
  const root = String(directory || '').trim();
  if (!root || !path.isAbsolute(root)) return [];
  const maxItems = Math.max(1, Number(limit) || 2500);
  const location = favorite ? 'favorites' : 'downloads';
  const items = await scanMediaFilesInDirectory(root, favorite, location, '', maxItems);
  const managed = await listManagedMediaFiles(root, favorite, maxItems - items.length, options);
  return items.concat(managed);
}

function matchFavoriteFiles(favorites) {
  const matches = new Map();
  const key = (name, size) => name.normalize('NFC').toLowerCase() + '\n' + size;
  for (const file of favorites) {
    // Include names assigned by copyToFolder on a collision.
    const base = file.name.replace(/ \(\d+\)(?=\.[^.]+$)/, '');
    for (const name of new Set([file.name, base])) {
      const id = key(name, file.size);
      if (!matches.has(id)) matches.set(id, []);
      matches.get(id).push(file.path);
    }
  }
  return async item => {
    for (const other of matches.get(key(item.name, item.size)) || []) {
      if (normalizedPathKey(other) === normalizedPathKey(item.path)) return true;
      try { if (await sameMediaFile(item.path, other)) return true; }
      catch { /* Unreadable or changing files are never confirmed duplicates. */ }
    }
    return false;
  };
}

async function listMediaFiles(verifiedDownloads, favoriteDirectory, options = {}) {
  const key = normalizedPathKey(favoriteDirectory);
  const entry = await mediaScan(mediaFilesCache, key, options.force, async () => ({
    favorites: await scanMediaDirectory(favoriteDirectory, true, Infinity, options),
  }));
  if (options.reuseVerified && entry.verified === verifiedDownloads && entry.items) return entry.items;
  const favorites = entry.favorites;
  const matches = matchFavoriteFiles(favorites);
  const seen = new Set();
  const downloads = [];
  // A shared Downloads directory never determines what belongs to this app.
  for (const item of Array.isArray(verifiedDownloads) ? verifiedDownloads : []) {
    if (item.location !== 'downloads' || !MEDIA_LIBRARY_KINDS.includes(item.kind)) continue;
    const id = normalizedPathKey(item.path);
    if (!seen.has(id)) downloads.push(item);
    seen.add(id);
  }
  const joined = await mapWithConcurrency(downloads, 3, async item =>
    item.favorite || !await matches(item) ? item : { ...item, favorite: true });
  const items = favorites.concat(joined).sort((a, b) => b.modifiedAt - a.modifiedAt);
  if (options.reuseVerified) Object.assign(entry, { verified: verifiedDownloads, items });
  return items;
}

async function copyMediaToFavorites(sourcePath, favoriteDirectory, collection = '') {
  const source = String(sourcePath || '').trim();
  const destinationRoot = String(favoriteDirectory || '').trim();
  if (!source || !path.isAbsolute(source) || !mediaKindForPath(source)) {
    return { ok: false, reason: '文件格式不受支持' };
  }
  if (isLyricsPath(source)) return { ok: false, reason: '歌词文件不能收藏' };
  if (!destinationRoot || !path.isAbsolute(destinationRoot)) {
    return { ok: false, reason: '收藏目录无效' };
  }
  let stat;
  try {
    stat = await fs.promises.stat(source);
  } catch {
    return { ok: false, reason: '文件已被移动或删除' };
  }
  if (!stat.isFile()) return { ok: false, reason: '只能收藏媒体文件' };
  const kind = mediaKindForPath(source);
  if (!exactCollection(collection)) return { ok: false, reason: '收藏夹名称无效' };
  const targetRoot = ensureMediaDestination(destinationRoot, kind, collection);
  const sourceKey = normalizedPathKey(source);
  const rootKey = `${normalizedPathKey(destinationRoot)}${path.sep}`;
  if (sourceKey.startsWith(rootKey)) return { ok: true, path: source, alreadyFavorite: true };

  const result = await copyToFolder(source, targetRoot);
  if (!result.alreadyFavorite) invalidateMediaListCache();
  return result;
}

async function createMediaCollection(directory, kind, name) {
  const root = String(directory || '').trim();
  const collection = sanitizeCollectionName(name);
  if (!root || !path.isAbsolute(root) || !MEDIA_LIBRARY_KINDS.includes(kind)) return { ok: false, reason: '收藏夹参数无效' };
  if (!collection || !exactCollection(name)) return { ok: false, reason: '请输入有效的收藏夹名称' };
  const parent = ensureMediaDestination(root, kind);
  const target = path.join(parent, collection);
  try { await fs.promises.mkdir(target); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return { ok: false, reason: '同名收藏夹已存在' };
  }
  invalidateMediaListCache();
  return { ok: true, name: collection, path: target };
}

async function renameMediaCollection(directory, kind, currentName, nextName, onMove) {
  const root = String(directory || '').trim();
  const current = sanitizeCollectionName(currentName);
  const next = sanitizeCollectionName(nextName);
  if (!root || !path.isAbsolute(root) || !MEDIA_LIBRARY_KINDS.includes(kind) || !current || !next || !exactCollection(currentName) || !exactCollection(nextName)) {
    return { ok: false, reason: '收藏夹名称无效' };
  }
  if (current === next) return { ok: true, name: current, unchanged: true };
  const source = mediaCollectionDirectory(root, kind, current);
  const target = mediaCollectionDirectory(root, kind, next);
  if (!await managedDirectory(root, source)) return { ok: false, reason: '收藏夹已不存在或目录不可用' };
  if (fs.existsSync(target)) return { ok: false, reason: '同名收藏夹已存在' };
  await fs.promises.rename(source, target);
  onMove?.(source, target);
  invalidateMediaListCache();
  return { ok: true, name: next, path: target };
}

async function moveMediaToCollection(sourcePath, directory, collection = '', onMove) {
  const source = String(sourcePath || '').trim();
  const root = String(directory || '').trim();
  const kind = mediaKindForPath(source);
  if (!source || !path.isAbsolute(source) || !root || !path.isAbsolute(root) || !kind || !isPathInside(source, root)) {
    return { ok: false, reason: '媒体文件或目录无效' };
  }
  const file = await fs.promises.lstat(source).catch(() => null);
  if (!file?.isFile()) return { ok: false, reason: '文件已被移动或删除' };
  const parent = path.dirname(source);
  if (!exactCollection(collection) || (normalizedPathKey(parent) !== normalizedPathKey(root) && !await managedDirectory(root, parent))) {
    return { ok: false, reason: '媒体分类路径无效' };
  }
  const targetRoot = ensureMediaDestination(root, kind, collection);
  if (normalizedPathKey(path.dirname(source)) === normalizedPathKey(targetRoot)) {
    return { ok: true, path: source, unchanged: true };
  }
  const target = await moveUnique(source, targetRoot, onMove);
  invalidateMediaListCache();
  return { ok: true, path: target };
}

async function deleteMediaCollection(directory, kind, name, onMove) {
  const root = String(directory || '').trim();
  const collection = sanitizeCollectionName(name);
  if (!root || !path.isAbsolute(root) || !MEDIA_LIBRARY_KINDS.includes(kind) || !collection || !exactCollection(name)) {
    return { ok: false, reason: '收藏夹参数无效' };
  }
  const source = mediaCollectionDirectory(root, kind, collection);
  if (!await managedDirectory(root, source)) return { ok: false, reason: '收藏夹已不存在或目录不可用' };
  const entries = await fs.promises.readdir(source, { withFileTypes: true });
  const targetRoot = ensureMediaDestination(root, kind);
  let moved = 0;
  let preserved = 0;
  let folders = 0;
  let otherFiles = 0;
  for (const entry of entries) {
    const sourcePath = path.join(source, entry.name);
    await moveUnique(sourcePath, targetRoot, onMove);
    invalidateMediaListCache();
    preserved += 1;
    if (entry.isDirectory()) folders += 1;
    else if (entry.isFile() && mediaKindForPath(entry.name) === kind) moved += 1;
    else otherFiles += 1;
  }
  await fs.promises.rmdir(source);
  invalidateMediaListCache();
  return { ok: true, moved, preserved, folders, otherFiles };
}

module.exports = {
  AUDIO_EXTENSIONS,
  IMAGE_EXTENSIONS,
  MEDIA_LIBRARY_KINDS,
  MEDIA_KIND_DIRECTORIES,
  VIDEO_EXTENSIONS,
  VIDEO_PROVIDERS,
  bilibiliEpisodeId,
  bilibiliPlaybackAccess,
  bilibiliProgressiveOptions,
  bilibiliProgressiveApiUrl,
  bilibiliQualityLabel,
  bilibiliVideoIdentity,
  bilibiliViewApiUrl,
  copyMediaToFavorites,
  createMediaCollection,
  deleteMediaCollection,
  detectVideoProvider,
  extractHttpUrl,
  isAllowedPortalUrl,
  isPathInside,
  isLyricsPath,
  listManagedMediaFiles,
  listMediaCollections,
  listMediaFiles,
  mapWithConcurrency,
  normalizedPathKey,
  invalidateMediaListCache,
  mediaKindForPath,
  mediaCollectionDirectory,
  ensureMediaDestination,
  managedDirectory,
  movePathAcrossVolumes,
  moveMediaToCollection,
  musicSearchUrl,
  renameMediaCollection,
  sanitizeMediaVideoTitle,
  sanitizeCollectionName,
  scanMediaDirectory,
  scoreMediaDownloadQualityLabel,
};
