// Classic content-script entry: shared mechanics loaded before site locators.
// Kept free of module syntax because MV3 content_scripts are classic scripts.
(() => {
  if (window.OneActMediaButtons) return;
  window.OneActMediaButtons = function installMediaButtons(config) {
    const key = `__oneActMedia_${config.name}`;
    if (window[key]) return;
    window[key] = true;
    const state = (button, text, title) => {
      const label = button.querySelector('span');
      if (label) label.textContent = text; else button.textContent = text;
      button.title = title;
      button.setAttribute('aria-label', title);
    };
    function scan() {
      document.querySelectorAll(config.selector).forEach(container => {
        const target = config.locate(container);
        if (!target) return;
        const existing = target.parent.querySelector(`button[${config.marker}]`);
        if (existing?.getAttribute(config.marker) === target.url) return;
        existing?.remove();
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute(config.marker, target.url);
        button.setAttribute('aria-label', config.label);
        button.title = config.label;
        button.innerHTML = '<span>↓</span>';
        button.style.cssText = config.style;
        button.addEventListener('click', event => {
          event.preventDefault(); event.stopPropagation();
          const current = config.locate(container); // Feed cards may be recycled.
          if (!current) { state(button, '!', 'Media target unavailable'); return; }
          button.disabled = true;
          state(button, '…', 'Checking and downloading…');
          chrome.runtime.sendMessage({ type: config.message, url: current.url }, reply => {
            button.disabled = false;
            const error = chrome.runtime.lastError?.message || (!reply?.ok && (reply?.error || 'Download failed'));
            if (error) { state(button, '!', error); return; }
            const files = reply.result?.files || [];
            const complete = files.filter(file => file.state === 'complete').length;
            state(button, complete === files.length && complete ? `✓${complete > 1 ? complete : ''}` : '!', complete === files.length && complete ? `Saved to Downloads/1Act/${config.directory}` : 'Download incomplete');
          });
        });
        target.parent.appendChild(button);
      });
    }
    let pending = false;
    scan();
    new MutationObserver(() => {
      if (pending) return;
      pending = true;
      setTimeout(() => { pending = false; scan(); }, 400);
    }).observe(document.documentElement, { childList: true, subtree: true });
  };
})();
