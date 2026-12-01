import path from 'node:path';
import { createCuaApi } from './cua-api.mjs';
// Reuse the existing App API and native background rules, not a second input implementation.
export function skillNativeOptions(macClient,browserRuntime,runtimeDir){
 let api;
 return {
 computerCall:async(id,method,args)=>{
 if(!['getAXState','getScreenshot','click','drag','scroll','pressKey','typeText','paste','setValue','selectText'].includes(method))throw Error('Unsupported App method');
 api ||= createCuaApi({macClient,browserRuntime,nodeRepl:{write(){},emitImage(){}},screenshotDir:path.join(runtimeDir,'screenshots'),runtimeDir});
 const app=await api.getApp(id);return app[method](...args);
 },
 uiCall:async(method,args,context={})=>{if(method==='ui.preview'){await macClient.autoAttachHost(context.callerPids);await macClient.pipUpsert(args[0]);return {updated:true};}return {message:String(args[0]),logged:true};},
 };
}
