# Third-party notices

The background window-event record layout used in `BackgroundInput.swift` is adapted from independently published MIT-licensed work in [Codewhale](https://github.com/codewhale-hq/codewhale-cu-plugin/blob/main/src/backends/darwin-accessibility.m), which credits [trycua/cua](https://github.com/trycua/cua) and [yabai](https://github.com/koekeishiya/yabai) for that protocol. The Swift backend is written for 1Act. It does not link to or redistribute OpenAI's Computer Use service or JavaScript packages.

## Codewhale

MIT License

Copyright (c) 2026 Codewhale contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.


## react-tweet

The syndication token formula in `extension/x-media.js` follows [react-tweet](https://github.com/vercel/react-tweet/blob/main/packages/react-tweet/src/api/fetch-tweet.ts).

The MIT License (MIT)

Copyright (c) 2023 Luis Alvarez.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## TikTok media references

`extension/tiktok-media.js` independently implements the hydration paths and download
rendition selection studied in [yt-dlp's TikTok extractor](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/tiktok.py)
(public-domain [Unlicense](https://github.com/yt-dlp/yt-dlp/blob/master/LICENSE)).
No challenge solving, playback fallback or watermark removal is adopted.

The page fetch → Blob → Chromium downloads architecture follows
[sixem/tiktok-download-buttons](https://github.com/sixem/tiktok-download-buttons),
reviewed at `c4dd52b91c3f4de77192ba56ff0be719088a6cbf`.
No source was copied verbatim; its MIT notice is retained for the borrowed approach:

MIT License

Copyright (c) 2022 ему

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Media skill registry references

The registry's fixed list/describe/run surface was independently designed after
reviewing [AnyUse meta_tools.py](https://github.com/michaelAGI/anyuse/blob/main/mcpserver/meta_tools.py)
(MIT, Copyright (c) 2026 AnyUse contributors). Separation of discovery metadata
and executable adapters was informed by
[Browsentic tool-registry.ts](https://github.com/imshaikot/browsentic/blob/main/src/lib/bridge/tool-registry.ts)
(Apache License 2.0). No code from either project is incorporated or redistributed.
No GPL-3.0 ScriptCat source is incorporated or depended upon. The existing X and
TikTok public-source notices above also apply to their relocated `media/sites/*-data.js` decoders.
