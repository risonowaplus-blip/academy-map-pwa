// Google OAuth authorization-code exchange; no token or credential is logged.
const ORIGIN = "https://risonowaplus-blip.github.io";
const TTL = 365 * 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const hex = b => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2,"0")).join("");
const hash = async v => hex(await crypto.subtle.digest("SHA-256",encoder.encode(v)));
const cors = {"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type, Authorization, X-Requested-With","Vary":"Origin","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
function reply(status,data) { return new Response(JSON.stringify(data),{status,headers:{...cors,"Content-Type":"application/json"}}); }
async function key(env) {
  if (!/^[0-9a-f]{64}$/i.test(env.SESSION_ENCRYPTION_KEY || "")) throw Error("config");
  return crypto.subtle.importKey("raw",Uint8Array.from(env.SESSION_ENCRYPTION_KEY.match(/../g),v=>parseInt(v,16)),"AES-GCM",false,["encrypt","decrypt"]);
}
async function seal(env,id,token) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const bytes=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:encoder.encode(id)},await key(env),encoder.encode(token));
  return hex(iv)+":"+hex(bytes);
}
async function open(env,id,value) {
  const [iv,bytes]=value.split(":").map(s=>Uint8Array.from(s.match(/../g),v=>parseInt(v,16)));
  return decoder.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:encoder.encode(id)},await key(env),bytes));
}
async function google(env,params) {
  const body=new URLSearchParams({...params,client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET});
  const r=await fetch("https://oauth2.googleapis.com/token",{method:"POST",body,signal:AbortSignal.timeout(15000)});
  const data=await r.json();
  return {ok:r.ok,data};
}
function tokenResult(data) {
  if (typeof data.access_token !== "string" || !Number.isFinite(Number(data.expires_in))) throw Error("token");
  if (data.scope && !data.scope.split(" ").includes("https://www.googleapis.com/auth/spreadsheets")) throw Error("scope");
  return {access_token:data.access_token,expires_in:Number(data.expires_in)};
}
export default {
 async fetch(req,env) {
  const path=new URL(req.url).pathname;
  if(req.headers.get("Origin")!==ORIGIN) return reply(403,{error:"origin"});
  if(req.method==="OPTIONS") return new Response(null,{status:204,headers:cors});
  if(req.method!=="POST" || req.headers.get("X-Requested-With")!=="XmlHttpRequest") return reply(405,{error:"method"});
  if(!env.DB || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.SESSION_ENCRYPTION_KEY) return reply(503,{error:"configuration"});
  try {
   if(path==="/exchange") {
     if(!req.headers.get("Content-Type")?.startsWith("application/json")) return reply(415,{error:"content_type"});
     const input=await req.text();
     if(input.length>8192) return reply(400,{error:"request"});
     const {code}=JSON.parse(input);
     if(typeof code!=="string" || !code || code.length>4096) return reply(400,{error:"code"});
     const {ok,data}=await google(env,{code,grant_type:"authorization_code",redirect_uri:ORIGIN});
     if(!ok) return reply(data.error==="invalid_grant"?401:503,{error:data.error==="invalid_grant"?"reauth_required":"oauth_unavailable"});
     if(!data.refresh_token) return reply(409,{error:"refresh_token_missing"});
     const result=tokenResult(data), session=hex(crypto.getRandomValues(new Uint8Array(32))), id=await hash(session), now=Date.now();
     await env.DB.prepare("INSERT INTO sessions (id, refresh_ciphertext, expires_at) VALUES (?, ?, ?)").bind(id,await seal(env,id,data.refresh_token),now+TTL).run();
     return reply(200,{...result,session});
   }
   if(!["/refresh","/logout"].includes(path)) return reply(404,{error:"route"});
   const token=(req.headers.get("Authorization")||"").match(/^Bearer ([0-9a-f]{64})$/)?.[1];
   if(!token) return reply(401,{error:"reauth_required"});
   const id=await hash(token);
   if(path==="/logout"){
    await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
    return reply(200,{ok:true});
   }
   const row=await env.DB.prepare("SELECT refresh_ciphertext, expires_at FROM sessions WHERE id = ?").bind(id).first();
   if(!row || row.expires_at<=Date.now()){
     if(row) await env.DB.prepare("DELETE FROM sessions WHERE id = ? AND expires_at <= ?").bind(id,Date.now()).run();
     return reply(401,{error:"reauth_required"});
   }
   const refresh=await open(env,id,row.refresh_ciphertext);
   const {ok,data}=await google(env,{refresh_token:refresh,grant_type:"refresh_token"});
   if(!ok){
    if(data.error==="invalid_grant"){
     await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
     return reply(401,{error:"reauth_required"});
    }
    return reply(503,{error:"oauth_unavailable"});
   }
   const result=tokenResult(data);
   const cipher=data.refresh_token?await seal(env,id,data.refresh_token):row.refresh_ciphertext;
   const updated=await env.DB.prepare("UPDATE sessions SET refresh_ciphertext = ?, expires_at = ? WHERE id = ? AND refresh_ciphertext = ? AND expires_at > ?").bind(cipher,Date.now()+TTL,id,row.refresh_ciphertext,Date.now()).run();
   if(!updated.meta?.changes) return reply(409,{error:"session_changed"});
   return reply(200,result);
  } catch {return reply(503,{error:"temporarily_unavailable"});}
 },
 async scheduled(_event,env,ctx) {
  ctx.waitUntil(env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(Date.now()).run());
 }
};
