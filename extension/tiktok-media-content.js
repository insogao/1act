// TikTok contributes unambiguous single-video location; policy runs in background.
window.OneActMediaButtons({
  name: 'tiktok', selector: 'article, [data-e2e="recommend-list-item-container"], [data-e2e="browse-video-container"]',
  marker: 'data-oneact-tiktok-media', label: 'Save video (1Act)',
  message: 'ONEACT_TIKTOK_MEDIA_DOWNLOAD', directory: 'TikTok',
  style: 'position:relative;z-index:2;padding:8px 12px;border:1px solid #888;border-radius:6px;background:#fff;color:#222;cursor:pointer',
  locate(container) {
    if (!container.querySelector('video')) return null;
    const urls = [...new Set([...container.querySelectorAll('a[href*="/video/"]')].map(a => {
      const url = new URL(a.href, location.origin);
      return /^\/@[\w.-]+\/video\/\d{5,25}\/?$/.test(url.pathname) && url.hostname === location.hostname ? url.origin + url.pathname : null;
    }).filter(Boolean))];
    if (urls.length === 1) return { parent: container, url: urls[0] };
    if (!urls.length && /^\/@[\w.-]+\/video\/\d{5,25}\/?$/.test(location.pathname) && document.querySelectorAll('video').length === 1) return { parent: container, url: location.href };
    return null;
  },
});
