// One explicit click -> one detail-page permission check -> one watermarked save.
// Feed cards can be recycled by TikTok: derive the URL at click time, never cache it.
(() => {
  if (window.__oneActTikTokMedia) return;
  window.__oneActTikTokMedia = true;
  const selector = 'article, [data-e2e="recommend-list-item-container"], [data-e2e="browse-video-container"]';
  function videoUrl(container) {
    const links = [...container.querySelectorAll('a[href*="/video/"]')];
    const urls = [...new Set(links.map((a) => {
      const u = new URL(a.href, location.origin);
      return /^\/@[\w.-]+\/video\/\d{5,25}\/?$/.test(u.pathname) && u.hostname === location.hostname ? u.origin + u.pathname : null;
    }).filter(Boolean))];
    if (urls.length === 1) return urls[0];
    // Only a unique video on a detail page can safely inherit the page URL.
    if (!urls.length && /^\/@[\w.-]+\/video\/\d{5,25}\/?$/.test(location.pathname) && document.querySelectorAll('video').length === 1) return location.href;
    return null;
  }
  function scan() {
    document.querySelectorAll(selector).forEach((container) => {
      if (!container.querySelector('video') || !videoUrl(container) || container.querySelector('[data-oneact-tiktok-media]')) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.oneactTiktokMedia = '1';
      button.textContent = '↓ Save video (1Act)';
      button.setAttribute('aria-label', 'Save video (1Act)');
      button.title = 'Save to Downloads/1Act/TikTok when creator downloads are enabled';
      button.style.cssText = 'position:relative;z-index:2;padding:8px 12px;border:1px solid #888;border-radius:6px;background:#fff;color:#222;cursor:pointer';
      button.addEventListener('click', (event) => {
        event.preventDefault(); event.stopPropagation();
        const url = videoUrl(container);
        if (!url) { button.textContent = 'Video target unavailable'; return; }
        button.disabled = true;
        button.textContent = 'Checking download permission…';
        chrome.runtime.sendMessage({ type: 'ONEACT_TIKTOK_MEDIA_DOWNLOAD', url }, (reply) => {
          const error = chrome.runtime.lastError?.message || (!reply?.ok && (reply?.error || 'Download failed'));
          button.disabled = false;
          button.textContent = error ? 'Save unavailable' : '✓ Saved';
          button.title = error || 'Saved to Downloads/1Act/TikTok';
          button.setAttribute('aria-label', error || 'Saved to Downloads/1Act/TikTok');
        });
      });
      container.appendChild(button);
    });
  }
  let pending = false;
  scan();
  new MutationObserver(() => {
    if (pending) return;
    pending = true;
    setTimeout(() => { pending = false; scan(); }, 400);
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
