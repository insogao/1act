export async function run(ctx, args) {
 const match = /^https:\/\/bsky\.app\/profile\/([^/?#]+)\/post\/([^/?#]+)/.exec(args.url);
 if (!match) throw new Error('Expected a single public Bluesky post URL');
 const actor=decodeURIComponent(match[1]), rkey=match[2];
 const profile=await ctx.media.fetchJson('https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor='+encodeURIComponent(actor));
 const uri='at://'+profile.did+'/app.bsky.feed.post/'+rkey;
 const data=await ctx.media.fetchJson('https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts?uris='+encodeURIComponent(uri));
 const post=data.posts?.find(p=>p.uri===uri);
 const image=post?.embed?.images?.[args.index || 0];
 if (!image?.fullsize) throw new Error('Public post/image unavailable (no alternate resolver)');
 return ctx.media.save({url:image.fullsize,filename:rkey+'_'+(args.index || 0)+'.jpg',kind:'photo'});
}
export async function inspect(ctx,args) { return {example:'bluesky-image',args}; }
