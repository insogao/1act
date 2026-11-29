// Independently implemented; no DOM events/postMessage bridge into the page.
export function worldSource(token) {
  return `(() => {
    const token = ${JSON.stringify(token)};
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    const call = async (operation, args = {}) => {
      const reply = await send({type: '1ACT_USER_SCRIPT', token, operation, args});
      if (!reply?.ok) throw new Error(reply?.error || '1Act user-script call failed');
      return reply.result;
    };
    return Object.freeze({call, notify: text => call('ui.notify', {text}),
      storage: Object.freeze({get: key => call('storage.get', {key}), set: (key, value) => call('storage.set', {key, value})})});
  })()`;
}
