/* Persistent OAuth session. Google refresh tokens stay on the server. */
(function () {
  "use strict";
  const STORAGE="mirelPersistentSessionV1";
  let client, pending, activeRefresh, epoch=0;
  function session(){try{return localStorage.getItem(STORAGE)||"";}catch{return "";}}
  function remove(){try{localStorage.removeItem(STORAGE);}catch{}}
  function failure(message,status){const e=new Error(message);e.status=status;return e;}
  async function call(path,body,token,keepalive=false){
    const headers={"Content-Type":"application/json","X-Requested-With":"XmlHttpRequest"};
    if(token)headers.Authorization="Bearer "+token;
    const response=await fetch(CONFIG.AUTH_WORKER_URL+path,{method:"POST",headers,body:JSON.stringify(body||{}),cache:"no-store",credentials:"omit",keepalive,signal:keepalive?undefined:AbortSignal.timeout(20000)});
    const data=await response.json();
    if(!response.ok)throw failure(data.error==="refresh_token_missing"?"Googleの継続アクセスの許可を取得できませんでした。Googleアカウントのアクセス権を確認してください。":"認証情報を取得できませんでした。",response.status);
    return data;
  }
  function install(data){
    if(!data.access_token || !(Number(data.expires_in)>60))throw failure("認証情報が無効です。",503);
    accessToken=data.access_token;
    accessTokenExpiresAt=Date.now()+(Number(data.expires_in)-60)*1000;
  }
  function init(){
    client=google.accounts.oauth2.initCodeClient({
      client_id:CONFIG.GOOGLE_CLIENT_ID,scope:CONFIG.SCOPES,ux_mode:"popup",select_account:true,
      callback:r=>{const p=pending;pending=null;if(p)r.code?p.resolve(r.code):p.reject(failure("Googleログインが中断されました。",400));},
      error_callback:()=>{const p=pending;pending=null;if(p)p.reject(failure("Googleログインを完了できませんでした。",400));}
    });
  }
  function code(){
    return new Promise((resolve,reject)=>{
      if(pending)return reject(failure("ログイン処理中です。",409));
      pending={resolve,reject};
      try{client.requestCode();}catch(e){pending=null;reject(e);}
    });
  }
  async function login(){
    const current=++epoch;
    const authCode=await code();
    const data=await call("/exchange",{code:authCode});
    if(epoch!==current){if(data.session)try{await call("/logout",{},data.session,true);}catch{};throw failure("ログインが中断されました。",400);}
    if(!/^[0-9a-f]{64}$/.test(data.session||""))throw failure("ログイン情報が無効です。",503);
    const previous=session();
    try{localStorage.setItem(STORAGE,data.session);}catch(e){try{await call("/logout",{},data.session,true);}catch{};throw failure("端末にログイン状態を保存できません。",503);}
    if(previous && previous!==data.session)call("/logout",{},previous,true).catch(()=>{});
    install(data);
  }
  function refresh(force=false){
    if(!force && accessToken && accessTokenExpiresAt>Date.now())return Promise.resolve();
    if(activeRefresh)return activeRefresh;
    const token=session(), current=epoch;
    if(!token)return Promise.reject(failure("Googleログインが必要です。",401));
    activeRefresh=(async()=>{
      try{
        const data=await call("/refresh",{},token);
        if(current!==epoch || session()!==token)throw failure("ログイン状態が変更されました。",401);
        install(data);
      }catch(e){
        if(e.status===401 && current===epoch && session()===token){remove();clearAccessToken();}
        throw e;
      }finally{activeRefresh=null;}
    })();
    return activeRefresh;
  }
  function logout(){
    const token=session();
    ++epoch;remove();clearAccessToken();
    if(token)call("/logout",{},token,true).catch(()=>{});
  }
  window.addEventListener("storage",event=>{
    if(event.key===STORAGE || event.key===null){
      ++epoch;clearAccessToken();window.location.reload();
    }
  });
  window.MirelPersistentAuth={init,login,refresh,logout,hasSession:()=>!!session(),sessionVersion:()=>epoch};
})();
