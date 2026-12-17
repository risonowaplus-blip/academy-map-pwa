import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import worker from './worker.mjs';
const origin='https://risonowaplus-blip.github.io';
function setup(){
 const sql=new DatabaseSync(':memory:');
 sql.exec('CREATE TABLE sessions(id TEXT PRIMARY KEY,refresh_ciphertext TEXT NOT NULL,expires_at INTEGER NOT NULL)');
 const DB={prepare(statement){return {bind(...args){return {async run(){return {meta:{changes:Number(sql.prepare(statement).run(...args).changes)}}},async first(){return sql.prepare(statement).get(...args)}}}}}};
 const env={DB,GOOGLE_CLIENT_ID:'client',GOOGLE_CLIENT_SECRET:'test-only',SESSION_ENCRYPTION_KEY:'ab'.repeat(32)};
 const req=(path,{session,code,from=origin,header=true}={})=>new Request('https://worker.invalid'+path,{method:'POST',headers:{Origin:from,'Content-Type':'application/json',...(header?{'X-Requested-With':'XmlHttpRequest'}:{}),...(session?{Authorization:'Bearer '+session}:{})},body:JSON.stringify({code})});
 return {sql,env,req};
}
test('exchange, ciphertext, restore, sliding expiration, logout, invalid session',async()=>{
 const {sql,env,req}=setup();
 const old=globalThis.fetch;
 let refreshCalls=0;
 globalThis.fetch=async(url,{body})=>{
  assert.equal(url,'https://oauth2.googleapis.com/token');
  assert.equal(body.get('client_secret'),'test-only');
  if(body.get('grant_type')==='authorization_code'){
    assert.equal(body.get('redirect_uri'),origin);
    return Response.json({access_token:'access1',refresh_token:'private-refresh',expires_in:3600,scope:'https://www.googleapis.com/auth/spreadsheets'});
  }
  refreshCalls++;assert.equal(body.get('refresh_token'),'private-refresh');
  return Response.json({access_token:'access2',expires_in:3600});
 };
 try{
  let r=await worker.fetch(req('/exchange',{code:'test-code'}),env);
  assert.equal(r.status,200);
  const result=await r.json();assert.match(result.session,/^[a-f0-9]{64}$/);assert.equal(result.refresh_token,undefined);
  const stored=sql.prepare('SELECT * FROM sessions').get();
  assert.notEqual(stored.id,result.session);assert.ok(!stored.refresh_ciphertext.includes('private-refresh'));
  sql.prepare('UPDATE sessions SET expires_at=?').run(Date.now()+10000);
  r=await worker.fetch(req('/refresh',{session:result.session}),env);
  assert.equal(r.status,200);assert.equal((await r.json()).access_token,'access2');assert.equal(refreshCalls,1);
  assert.ok(sql.prepare('SELECT expires_at FROM sessions').get().expires_at>Date.now()+364*86400000);
  r=await worker.fetch(req('/logout',{session:result.session}),env);assert.equal(r.status,200);
  assert.equal((await worker.fetch(req('/refresh',{session:result.session}),env)).status,401);
 }finally{globalThis.fetch=old;}
});
test('cross-origin, missing header and expired session rejected',async()=>{
 const {sql,env,req}=setup();
 assert.equal((await worker.fetch(req('/exchange',{from:'https://evil.invalid',code:'a'}),env)).status,403);
 assert.equal((await worker.fetch(req('/exchange',{header:false,code:'a'}),env)).status,405);
 assert.equal((await worker.fetch(req('/refresh',{session:'a'.repeat(64)}),env)).status,401);
 const old=globalThis.fetch;globalThis.fetch=async()=>Response.json({access_token:'a',refresh_token:'r',expires_in:3600});
 try{
 const r=await worker.fetch(req('/exchange',{code:'a'}),env);const {session}=await r.json();
 sql.prepare('UPDATE sessions SET expires_at=0').run();
 assert.equal((await worker.fetch(req('/refresh',{session}),env)).status,401);
 assert.equal(sql.prepare('SELECT count(*) n FROM sessions').get().n,0);
 }finally{globalThis.fetch=old;}
});
test('missing refresh token and revoked Google grant',async()=>{
 const {env,req}=setup();const old=globalThis.fetch;
 try{
 globalThis.fetch=async()=>Response.json({access_token:'a',expires_in:3600});
 assert.equal((await worker.fetch(req('/exchange',{code:'a'}),env)).status,409);
 globalThis.fetch=async()=>Response.json({access_token:'a',refresh_token:'r',expires_in:3600});
 const {session}=await (await worker.fetch(req('/exchange',{code:'a'}),env)).json();
 globalThis.fetch=async()=>Response.json({error:'temporarily_unavailable'},{status:503});
 assert.equal((await worker.fetch(req('/refresh',{session}),env)).status,503);
 globalThis.fetch=async()=>Response.json({error:'invalid_grant'},{status:400});
 assert.equal((await worker.fetch(req('/refresh',{session}),env)).status,401);
 assert.equal((await worker.fetch(req('/refresh',{session}),env)).status,401);
 }finally{globalThis.fetch=old;}
});
