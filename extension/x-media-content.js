// X contributes target location only; common mechanics own observer/state/dedup.
window.OneActMediaButtons({
  name: 'x', selector: 'article[data-testid="tweet"]', marker: 'data-oneact-xmedia',
  label: 'Download media (1Act)', message: 'ONEACT_X_MEDIA_DOWNLOAD', directory: 'X',
  style: 'display:inline-flex;align-items:center;background:none;border:0;color:rgb(113,118,123);cursor:pointer;padding:0 8px;',
  locate(article) {
    if (!article.querySelector('[data-testid="videoPlayer"], [data-testid="videoComponent"], video, [data-testid="tweetPhoto"]')) return null;
    const parent = article.querySelector('[role="group"]');
    const link = article.querySelector('a[href*="/status/"] time')?.closest('a');
    return parent && link ? { parent, url: new URL(link.getAttribute('href'), location.origin).toString() } : null;
  },
});
