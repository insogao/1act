export async function run(ctx,args) {
 const tab=await ctx.browser.openTab(args.url || 'https://example.com/');
 return tab.evaluate(() => ({title:document.title,links:[...document.querySelectorAll('main a, body > a, p a')].map(a=>({text:a.textContent.trim(),href:a.href}))}));
}
export async function inspect() { return {example:'page-links',offline:true}; }
