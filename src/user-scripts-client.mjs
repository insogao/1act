/** Thin daemon-side adapter for design v3's fully trusted local skills. */
export class UserScriptsClient {
  constructor(bridge) { this.bridge = bridge; }
  status() { return this.bridge.call('userScriptsStatus'); }
  register(params) { return this.bridge.call('userScriptsRegister', params); }
  unregister(params) { return this.bridge.call('userScriptsUnregister', params); }
  execute(params) { return this.bridge.call('userScriptsExecute', params); }
  /** Handler dispatches operations as the named skill and logs the call.
   * Return the unsubscribe function on broker shutdown. Only one handler may be installed.
   */
  serve(handler) {
    return this.bridge.onEvent((event, data) => {
      if (event !== 'skill_userscript_call') return;
      void (async () => {
        let reply;
        try { reply = { result: await handler(data) }; }
        catch (error) { reply = { error: error instanceof Error ? error.message : String(error) }; }
        await this.bridge.call('userScriptsReply', { requestId: data.requestId, ...reply });
      })().catch(() => {}); // Disconnected extension already rejects/times out the pending call.
    });
  }
}
