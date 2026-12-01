import test from 'node:test';
import assert from 'node:assert/strict';
import { parseXPostId, resolveXMedia } from '../extension/x-media.js';

const id = '1234567890123456789';
const photo = (url = 'https://pbs.twimg.com/media/example.jpg') => ({ type: 'photo', media_url_https: url });
const gif = { type: 'animated_gif', video_info: { variants: [{ content_type: 'video/mp4', url: 'https://video.twimg.com/gif.mp4' }] } };
async function resolve(data, status = 200) {
  const old = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  try { return await resolveXMedia(id); } finally { globalThis.fetch = old; }
}

test('post URL validation rejects spoofed hosts and malformed status paths', () => {
  for (const url of [`https://evilx.com/a/status/${id}`, `https://x.com.evil/a/status/${id}`, `https://evil.test/x.com/a/status/${id}`, `https://x.com/a/status/${id}junk`]) assert.equal(parseXPostId(url), null);
  assert.equal(parseXPostId("https://twitter.com/jack/status/20"), "20");
  for (const url of [id, `https://mobile.twitter.com/a/status/${id}/photo/1?s=20`, `https://x.com/i/web/status/${id}`]) assert.equal(parseXPostId(url), id);
});

test('four photos use original URLs and filename extensions from path or format', async () => {
  const { items } = await resolve({ user: { screen_name: 'NASA' }, mediaDetails: [photo(), photo('https://pbs.twimg.com/media/b?format=png&name=small'), photo('https://pbs.twimg.com/media/c.jpeg:large'), photo('https://pbs.twimg.com/media/d.webp')] });
  assert.deepEqual(items.map(x => x.filename), [1, 2, 3, 4].map((n, i) => `NASA_${id}_${n}.${['jpg', 'png', 'jpg', 'webp'][i]}`));
  for (const item of items) assert.equal(new URL(item.url).searchParams.get('name'), 'orig');
  assert.equal(new URL(items[2].url).searchParams.get('format'), 'jpg');
});

test('mixed media preserves order, GIF mp4, and highest bitrate video', async () => {
  const video = { type: 'video', video_info: { variants: [{ content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/a.m3u8' }, { content_type: 'video/mp4', bitrate: 10, url: 'https://video.twimg.com/low.mp4' }, { content_type: 'video/mp4', bitrate: 20, url: 'https://video.twimg.com/high.mp4' }] } };
  const { items } = await resolve({ mediaDetails: [photo(), gif, video] });
  assert.deepEqual(items.map(x => x.kind), ['photo', 'animated_gif', 'video']);
  assert.equal(items[1].filename, `x_${id}_2.mp4`);
  assert.equal(items[2].bitrate, 20);
});

test('quoted media is included with provenance and distinct filenames', async () => {
  const { items } = await resolve({ mediaDetails: [photo()], quoted_tweet: { id_str: '987654321', user: { screen_name: 'SpaceX' }, mediaDetails: [photo(), gif] } });
  assert.equal(items.length, 3);
  assert.equal(items[0].fromQuote, false);
  assert.equal(items[1].fromQuote, true);
  assert.equal(items[1].sourcePostId, '987654321');
  assert.match(items[1].filename, /_quote_987654321_1.jpg$/);
});

test('legacy photo and top-level video shapes resolve without duplicate thumbnails', async () => {
  assert.equal((await resolve({ photos: [{ url: 'https://pbs.twimg.com/media/a.png' }] })).items[0].filename, `x_${id}.png`);
  const items = (await resolve({ video: { contentType: 'gif', variants: [{ type: 'video/mp4', src: 'https://video.twimg.com/gif.mp4' }] }, photos: [{ url: 'https://pbs.twimg.com/media/thumb.jpg' }] })).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'animated_gif');
});

test('top-level video chooses largest MP4 when bitrates are absent', async () => {
  const { items } = await resolve({ video: { contentType: 'video', variants: [
    { type: 'video/mp4', src: 'https://video.twimg.com/vid/320x180/low.mp4' },
    { type: 'video/mp4', src: 'https://video.twimg.com/vid/1280x720/high.mp4' },
  ] } });
  assert.match(items[0].url, /high.mp4$/);
});

test('unavailable posts and media produce actionable errors, never false no-media success', async () => {
  for (const [data, status, expected] of [
    [{}, 200, /removed.*protected.*restricted/i],
    [{ __typename: 'TweetTombstone' }, 200, /tombstoned/i],
    [{ user: { protected: true } }, 200, /protected/i],
    [{ __typename: "TweetUnavailable", reason: "NsfwLoggedOut" }, 200, /sensitive.*age-restricted/i],
    [{ __typename: "TweetUnavailable", reason: "Protected" }, 200, /protected/i],
    [{ possibly_sensitive: true }, 200, /sensitive.*age-restricted/i],
    [{ text: 'hello', id_str: id }, 200, /no downloadable media/i],
    [{}, 404, /removed.*protected.*restricted/i],
    [{}, 403, /protected.*sensitive.*age-restricted/i],
    [{ mediaDetails: [{ ...gif, ext_media_availability: { status: 'Unavailable' } }] }, 200, /media.*unavailable/i],
    [{ mediaDetails: [{ type: 'video', video_info: { variants: [] } }] }, 200, /MP4/i],
  ]) await assert.rejects(resolve(data, status), expected);
  await assert.rejects(resolveXMedia('https://example.com/no'), /Not an X post/);
});
