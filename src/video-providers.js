'use strict';

// The browser preview and desktop resolver must agree on supported domains,
// link extraction and the priority of the legacy portal routes.
(function () {
  const seekin = { label:'Seekin', url:'https://www.seekin.ai/zh/downloader/' };
  const dlpanda = { label:'DLPanda', url:'https://dlpanda.com/zh-CN', requiresVpn:true };
  function provider(id, label, hosts, portals = [seekin]) {
    return { id, label, hosts, portals, portalUrl:portals[0].url };
  }
  const VIDEO_PROVIDERS = [
    { ...provider('douyin','抖音',['douyin.com','iesdouyin.com'],
      [dlpanda,{label:'HelloTik',url:'https://www.hellotik.app/zh/douyin'}]),autoDownloadQuality:'highest' },
    provider('tiktok','TikTok',['tiktok.com'],[seekin,dlpanda]),
    provider('bilibili','哔哩哔哩',['bilibili.com','b23.tv'],
      [seekin,{label:'Seekin Bilibili',url:'https://www.seekin.ai/zh/bilibili-downloader/'}]),
    provider('xiaohongshu','小红书',['xiaohongshu.com','xhslink.com'],
      [seekin,{label:'Xiaohongshua',url:'https://www.xiaohongshua.com/'}]),
    provider('kuaishou','快手',['kuaishou.com','gifshow.com','kwai.com'],
      [seekin,{label:'HelloTik',url:'https://www.hellotik.app/zh/kuaishou'}]),
    provider('youtube','YouTube',['youtube.com','youtu.be']),
    provider('instagram','Instagram',['instagram.com']),
    provider('twitter','Twitter / X',['twitter.com','x.com']),
    provider('facebook','Facebook',['facebook.com','fb.watch']),
  ];

  function extractHttpUrl(value) {
    const match = String(value || '').trim().match(/https?:\/\/[^\s<>"']+/i);
    if (!match) return '';
    return match[0].replace(/[，。！？、；：）】}>]+$/u, '');
  }

  function normalizedHost(value) {
    return String(value || '').toLowerCase().replace(/^www\./, '');
  }

  function hostMatches(host, domains) {
    return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  }

  function detectVideoProvider(value) {
    const sourceUrl = extractHttpUrl(value);
    if (!sourceUrl) return null;
    try {
      const host = normalizedHost(new URL(sourceUrl).hostname);
      const provider = VIDEO_PROVIDERS.find((item) => hostMatches(host, item.hosts));
      return provider ? { ...provider, sourceUrl } : null;
    } catch {
      return null;
    }
  }

  const api = { VIDEO_PROVIDERS, detectVideoProvider, extractHttpUrl, hostMatches, normalizedHost, primary:seekin.url };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.XuanNianVideoProviders = api;
})();
