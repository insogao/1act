# tiktok.com learnings

- Use `media.download` for TikTok videos. It only downloads when the creator allows downloads (TikTok's downloadSetting is 0 for both author and item); otherwise it reports that downloads are disabled. Don't work around that.
- "Video unavailable" usually means private, removed, region/age restricted, or a login/challenge page; check the tab before retrying.
- Search and profile grids load lazily as you scroll; collect, scroll, collect again.
