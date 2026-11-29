// 1Act X media button: adds a "Download" action to posts that contain video, GIF or images.
// The actual resolution and download run in the extension background (x-media.js).
(() => {
  if (window.__oneActXMedia) return;
  window.__oneActXMedia = true;

  const MARK = "data-oneact-xmedia";
  const ICON =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 3a1 1 0 0 1 1 1v9.59l3.3-3.3a1 1 0 1 1 1.4 1.42l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.42l3.3 3.3V4a1 1 0 0 1 1-1zM5 19a1 1 0 0 1 1-1h12a1 1 0 1 1 0 2H6a1 1 0 0 1-1-1z"/></svg>';

  function postUrl(article) {
    const link = article.querySelector('a[href*="/status/"] time')?.closest("a");
    return link ? new URL(link.getAttribute("href"), location.origin).toString() : null;
  }

  function hasMedia(article) {
    return Boolean(
      article.querySelector('[data-testid="videoPlayer"], [data-testid="videoComponent"], video, [data-testid="tweetPhoto"]')
    );
  }

  function setState(button, text, title) {
    button.querySelector("span").textContent = text;
    if (title) button.title = title;
  }

  function decorate(article) {
    if (!hasMedia(article)) return;
    const bar = article.querySelector('[role="group"]');
    const url = postUrl(article);
    if (!bar || !url) return;
    const existing = bar.querySelector(`button[${MARK}]`);
    if (existing?.getAttribute(MARK) === url) return;
    existing?.remove();

    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute(MARK, url);
    button.setAttribute("aria-label", "Download media (1Act)");
    button.title = "Download media (1Act)";
    button.innerHTML = `${ICON}<span style="margin-left:4px;font-size:13px"></span>`;
    button.style.cssText =
      "display:inline-flex;align-items:center;background:none;border:0;color:rgb(113,118,123);cursor:pointer;padding:0 8px;";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setState(button, "…", "Downloading…");
      chrome.runtime.sendMessage({ type: "ONEACT_X_MEDIA_DOWNLOAD", url }, (reply) => {
        if (chrome.runtime.lastError || !reply?.ok) {
          setState(button, "!", reply?.error || chrome.runtime.lastError?.message || "Download failed");
          return;
        }
        const n = reply.result.files.filter((f) => f.state === "complete").length;
        setState(button, `✓${n > 1 ? n : ""}`, `Saved to Downloads/1Act/X (${n} file${n === 1 ? "" : "s"})`);
      });
    });
    bar.appendChild(button);
  }

  function scan(root = document) {
    root.querySelectorAll('article[data-testid="tweet"]').forEach(decorate);
  }

  let pending = false;
  scan();
  new MutationObserver(() => {
    if (pending) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      scan();
    }, 400);
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
