// Match data only; no remote code is loaded into the extension.
export function matchesSkillSite(url, pattern) {
 try {const u=new URL(url),p=new URL(pattern.replace('*.','wildcard.'));return ['http:','https:'].includes(u.protocol)&&u.protocol===p.protocol&&u.port===p.port&&(p.hostname.startsWith('wildcard.')?(u.hostname===p.hostname.slice(9)||u.hostname.endsWith('.'+p.hostname.slice(9))):u.hostname===p.hostname)&&new RegExp('^'+p.pathname.split('*').map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('.*')+'$').test(u.pathname);}catch{return false;}
}
