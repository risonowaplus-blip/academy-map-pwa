import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const code=fs.readFileSync(new URL('../auth-session.js',import.meta.url),'utf8');
function setup(store=new Map()){
 let init,requests=[],responses=[];
 const ctx={CONFIG:{GOOGLE_CLIENT_ID:'test',SCOPES:'scope',AUTH_WORKER_URL:'https://example.invalid'},accessToken:'',accessTokenExpiresAt:0,AbortSignal,Date,JSON,Promise,Error,Number,
  localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
  clearAccessToken:()=>{ctx.accessToken='';ctx.accessTokenExpiresAt=0;},
  window:{addEventListener(){},location:{reload(){}}},
  google:{accounts:{oauth2:{initCodeClient:c=>{init=c;return{requestCode:()=>c.callback({code:'fake-code'})}}}}},
  fetch:async(url,opts)=>{requests.push({url,opts});const next=responses.shift();if(!next)throw Error('missing mock');return next;}
 };
 vm.createContext(ctx);vm.runInContext(code,ctx);
 return {ctx,store,requests,responses,auth:ctx.window.MirelPersistentAuth};
}
test('new login, restart without popup, refresh once, logout',async()=>{
 const a=setup();a.auth.init();
 a.responses.push(Response.json({session:'a'.repeat(64),access_token:'first',expires_in:3600}));
 await a.auth.login();assert.equal(a.ctx.accessToken,'first');assert.equal(a.store.size,1);
 assert.ok(!Array.from(a.store.values()).includes('first'));
 const b=setup(a.store);
 b.responses.push(Response.json({access_token:'renewed',expires_in:3600}));
 await Promise.all([b.auth.refresh(),b.auth.refresh()]);
 assert.equal(b.requests.length,1);assert.equal(b.ctx.accessToken,'renewed');
 await b.auth.refresh();assert.equal(b.requests.length,1);
 b.responses.push(Response.json({ok:true}));b.auth.logout();assert.equal(b.store.size,0);assert.equal(b.ctx.accessToken,'');assert.match(b.requests[1].url,/logout$/);
});
test('transient network issue preserves session, revoked session clears it',async()=>{
 const a=setup(new Map([['mirelPersistentSessionV1','a'.repeat(64)]]));
 a.responses.push(Response.json({error:'unavailable'},{status:503}));
 await assert.rejects(a.auth.refresh());assert.equal(a.auth.hasSession(),true);
 a.responses.push(Response.json({error:'reauth_required'},{status:401}));
 await assert.rejects(a.auth.refresh());assert.equal(a.auth.hasSession(),false);
});
