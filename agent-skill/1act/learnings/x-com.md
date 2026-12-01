# x.com learnings

- Download a post's video/images with the built-in skill instead of scraping: `await cua.skills.run("media.download", { url })` (see `await cua.skills.describe("media.download")`). It saves through Chrome Downloads into the user's Downloads folder.
- The user's real Chrome is already logged in; never ask for X credentials. If X shows a login or verification wall, call `await tab.requestUserTakeover("authentication")`, tell the user, and wait.
- Timelines load lazily: scroll with the tab API and re-read state; don't assume a fixed number of posts per screen.
