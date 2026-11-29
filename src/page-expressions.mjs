export function pageExpression(expression,args=[]) {
 return typeof expression==='function' ? `(${expression.toString()})(...${JSON.stringify(args)})` : String(expression);
}
export function scrollExpression(x,y,dx,dy) {
 return `(${((x,y,dx,dy)=>{
  let el=document.elementFromPoint(x,y);
  for(;el;el=el.parentElement){const s=getComputedStyle(el);if((dy&&el.scrollHeight>el.clientHeight&&/auto|scroll|overlay/.test(s.overflowY))||(dx&&el.scrollWidth>el.clientWidth&&/auto|scroll|overlay/.test(s.overflowX)))break;}
  el ||= document.scrollingElement;
  if(!el?.scrollBy)return false;
  el.scrollBy({left:dx,top:dy,behavior:'instant'});return true;
 }).toString()})(${x},${y},${dx},${dy})`;
}
