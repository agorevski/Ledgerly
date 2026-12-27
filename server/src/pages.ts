/** Local pages. Text from outside is only ever set with textContent. */

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
/** JSON that cannot close the script element. */
const embed = (value: unknown) => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

const style = `
:root{color-scheme:light dark;--bg:#f7f5f1;--card:#fff;--ink:#23211d;--soft:#6b665d;--line:#d9d4ca;--accent:#2f6b4f;--bad:#a33327}
@media(prefers-color-scheme:dark){:root{--bg:#191816;--card:#23211e;--ink:#f0ede6;--soft:#aaa499;--line:#46423b;--accent:#7fc7a1;--bad:#f09a8f}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{max-width:34rem;margin:2rem auto;padding:1.5rem;background:var(--card);border:1px solid var(--line);border-radius:14px}
h1{font-size:1.35rem;margin:0 0 .5rem}p{margin:.5rem 0}.soft{color:var(--soft);font-size:.92rem}
label{display:block;margin:1rem 0 .3rem;font-weight:600}label.row{display:flex;gap:.6rem;font-weight:400;margin:.6rem 0;align-items:flex-start}
label.row input{margin-top:.35rem}
input[type=text],input[type=password],input[type=url],select{width:100%;padding:.6rem;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;font:inherit}
select option{color:#23211d}fieldset{border:0;padding:0;margin:1rem 0}legend{font-weight:600}
button{margin:1.2rem .5rem 0 0;padding:.65rem 1.1rem;border:1px solid var(--accent);border-radius:8px;background:var(--accent);color:var(--card);font:inherit;font-weight:600;cursor:pointer}
button.plain{background:transparent;color:inherit;border-color:var(--line)}button:disabled{opacity:.55;cursor:default}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.warn{border:1px solid var(--bad);border-radius:8px;padding:.8rem;margin:1rem 0}[role=status]{margin-top:1rem;min-height:1.5rem}.bad{color:var(--bad)}[hidden]{display:none!important}`

const shared = `
const $=(id)=>document.getElementById(id);
const say=(text,bad)=>{const s=$('status');s.textContent=text;s.className=bad?'bad':''};
let page=boot.token;
const bytes=new TextEncoder(),b64=(b)=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=/g,'');
const unproven='This page has expired, or the service that opened it has stopped. Nothing was sent. Close this window and open it again from Ledgerly.';
/* The service may have stopped since this page was opened, and another program may have taken its place. */
const prove=async()=>{
  const nonce=b64(crypto.getRandomValues(new Uint8Array(32))),id=b64(await crypto.subtle.digest('SHA-256',bytes.encode(page)));
  let r;try{r=await fetch('/page/prove',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,nonce})})}
  catch{throw new Error('The local service is not responding.')}
  const data=await r.json().catch(()=>({})),key=await crypto.subtle.importKey('raw',bytes.encode(page),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  if(data.proof!==b64(await crypto.subtle.sign('HMAC',key,bytes.encode(JSON.stringify(['ledgerly-page',nonce])))))throw new Error(unproven)};
const call=async(path,body,more)=>{
  /* A closing page cannot wait for a proof. It sends nothing but its own token, which is worthless once the service has stopped. */
  if(!more)await prove();
  let r;try{r=await fetch('/page/'+path,{method:'POST',headers:{'content-type':'application/json','x-ledgerly-page':page},body:JSON.stringify(body||{}),...more})}
  catch{throw new Error('The local service is not responding.')}
  const data=await r.json();if(!r.ok)throw new Error(data.error.message);return data};
if(location.search)history.replaceState(null,'',location.pathname);`

const page = (title: string, nonce: string, body: string, script: string, external = '') => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title><style nonce="${nonce}">${style}</style>${external}</head>
<body><main>${body}<div id="status" role="status" aria-live="polite"></div></main>
<script nonce="${nonce}">${script}</script></body></html>`

export const messagePage = (nonce: string, title: string, message: string) => page(title, nonce, `<h1>${escape(title)}</h1><p>${escape(message)}</p>`, '')

export interface SetupBoot {
  token: string
  problem?: string
  redirectExample: string
  settings?: { environment: string; countries: string[]; redirectUri?: string; saved: Record<string, boolean> }
}
export const setupPage = (nonce: string, boot: SetupBoot) => page('Ledgerly: Plaid setup', nonce, `
<h1>Plaid setup</h1>
<p class="soft">This page is served by the Ledgerly service on this computer. Your keys go from here into the operating system credential store and are only ever sent to Plaid. Ledgerly itself never sees them.</p>
<p id="problem" class="warn" hidden></p>
<form id="form" autocomplete="off">
<label for="environment">Environment</label>
<select id="environment"><option value="sandbox">Sandbox (test data, free)</option><option value="production">Production (real accounts)</option></select>
<p id="saved" class="soft"></p>
<div id="limit" class="warn" hidden>Production uses real accounts and Plaid may charge for them. New Plaid teams start on a free Trial with 10 connections in total. Removing a connection does not give one back. Check your plan on the Plaid Dashboard.</div>
<label for="clientId">Client ID</label><input id="clientId" type="text" required maxlength="128" spellcheck="false">
<label for="secret">Secret for this environment</label><input id="secret" type="password" required maxlength="128" autocomplete="new-password">
<label for="countries">Where your institutions are</label>
<select id="countries"><option value="US">United States</option><option value="US,CA">United States and Canada</option><option value="CA">Canada</option></select>
<label for="redirectUri">Redirect address (optional)</label><input id="redirectUri" type="url" maxlength="300" spellcheck="false">
<p class="soft">Leave this empty unless pop-up windows are blocked. In Sandbox you can use <code id="example"></code>. Production needs an HTTPS address. Whatever you enter must also be on the allowed list in your Plaid Dashboard.</p>
<button id="save">Check and save</button><button id="forget" type="button" class="plain" hidden>Delete saved keys</button>
</form>`, `const boot=${embed(boot)};${shared}
const s=boot.settings;$('example').textContent=boot.redirectExample;
const show=()=>{const e=$('environment').value,has=s&&s.saved[e];$('limit').hidden=e!=='production';$('forget').hidden=!has;
  $('saved').textContent=has?'Keys are saved for this environment. Saving again replaces them.':'No keys are saved for this environment.'};
if(boot.problem){$('problem').hidden=false;$('problem').textContent=boot.problem;$('save').disabled=true}
if(s){$('environment').value=s.environment;$('countries').value=s.countries.join();$('redirectUri').value=s.redirectUri||''}
$('environment').onchange=show;show();
$('form').onsubmit=async(e)=>{e.preventDefault();$('save').disabled=true;say('Checking the keys with Plaid…');
  const environment=$('environment').value;
  try{await call('setup/save',{clientId:$('clientId').value.trim(),secret:$('secret').value.trim(),environment,countries:$('countries').value.split(','),redirectUri:$('redirectUri').value.trim()||undefined});
    if(s)s.saved[environment]=true;$('clientId').value=$('secret').value='';show();say('Saved. You can close this window and return to Ledgerly.')}
  catch(x){say(x.message,true)}$('save').disabled=false};
$('forget').onclick=async()=>{const environment=$('environment').value;if(!confirm('Delete the saved '+environment+' keys from this computer?'))return;
  try{await call('setup/forget',{environment});s.saved[environment]=false;show();say('Deleted.')}catch(x){say(x.message,true)}};`)

export interface LinkBoot {
  token: string
  environment?: string
  reconnect: boolean
  reconnectName?: string
  productionLinks: number
  usesRedirect: boolean
}

const storageKey = 'ledgerly-link'
const linkScript = `
let handler,over=false,leaving=false;
const finish=(text)=>{over=true;say(text);sessionStorage.removeItem('${storageKey}');for(const id of ['choice','start'])if($(id))$(id).hidden=true;setTimeout(()=>window.close(),1200)};
const complete=async(publicToken,institutionId,allowSame)=>{
  say('Finishing…');
  const r=await call('link/complete',{publicToken:publicToken||undefined,institutionId:institutionId||undefined,allowSame});
  if(r.duplicate){
    if(confirm('You already have a connection to this institution. Connecting it again can duplicate accounts and use another connection. Connect anyway?'))return complete(publicToken,institutionId,true);
    await call('link/exit',{});return finish('Nothing was added. You can close this window.')}
  finish('Connected to '+r.name+'. You can close this window.')};
const open=(token,receivedRedirectUri)=>{
  if(!window.Plaid)throw new Error('Plaid Link could not be loaded from cdn.plaid.com. Check your internet connection and any content blocker.');
  handler=window.Plaid.create({token,receivedRedirectUri,
    onSuccess:(publicToken,m)=>{complete(publicToken,m&&m.institution&&m.institution.institution_id).catch((x)=>{over=true;say(x.message,true)})},
    onExit:(error)=>{call('link/exit',{reason:error&&/^[A-Z_]{1,80}$/.test(error.error_code||'')?error.error_code:undefined}).catch(()=>{});
      over=true;sessionStorage.removeItem('${storageKey}');say(error?'Plaid could not complete the connection. Close this window and try again from Ledgerly.':'Cancelled. You can close this window.',!!error)}});
  handler.open()};
addEventListener('pagehide',()=>{if(!over&&!leaving&&!usesRedirect)call('link/exit',{},{keepalive:true}).catch(()=>{})});`

const cdn = (nonce: string) => `<script nonce="${nonce}" src="https://cdn.plaid.com/link/v2/stable/link-initialize.js"></script>`

export const linkPage = (nonce: string, boot: LinkBoot) => page('Ledgerly: connect with Plaid', nonce, `
<h1 id="title">Connect an institution</h1>
<p class="soft">You sign in with Plaid or your bank. Ledgerly never sees your bank password. Plaid receives the data you agree to share and passes it to this computer.</p>
<p id="sandbox" class="warn" hidden>Sandbox: only Plaid's test institutions and made-up data.</p>
<form id="start">
<fieldset id="choice"><legend>What do you want to connect?</legend>
<label class="row"><input type="radio" name="kind" value="banking" checked><span>Bank, card and loan accounts</span></label>
<label class="row"><input type="radio" name="kind" value="investments"><span>Investment and retirement accounts, such as a brokerage, IRA or 401(k)</span></label>
<label class="row"><input type="radio" name="kind" value="both"><span>Both, at one institution that has bank accounts</span></label>
<p class="soft">Plaid bills transactions and investments separately, so choose only what you need.</p></fieldset>
<div id="limit" class="warn" hidden><strong>This uses one Production connection.</strong>
<p>On Plaid's free Trial you can create 10 in total. Removing one does not give it back. On a paid plan it may be billed every month until you disconnect it.</p>
<p id="count"></p><label class="row"><input id="ack" type="checkbox"><span>I understand and want to continue</span></label></div>
<button id="go">Continue to Plaid</button></form>`, `const boot=${embed(boot)},usesRedirect=boot.usesRedirect;${shared}${linkScript}
if(usesRedirect)sessionStorage.setItem('${storageKey}',page);
$('sandbox').hidden=boot.environment!=='sandbox';
if(boot.reconnect){$('choice').hidden=true;$('title').textContent='Sign in again to '+boot.reconnectName}
const counts=boot.environment==='production'&&!boot.reconnect;
if(counts){$('limit').hidden=false;$('ack').required=true;$('count').textContent='Production connections made through this service so far: '+boot.productionLinks+'. Your Plaid Dashboard has the full count.'}
$('start').onsubmit=async(e)=>{e.preventDefault();$('go').disabled=true;say('Opening Plaid…');
  try{const kind=document.querySelector('input[name=kind]:checked').value;const r=await call('link/start',{kind,acknowledged:$('ack').checked});open(r.linkToken);say('')}
  catch(x){say(x.message,true);$('go').disabled=false}};`, cdn(nonce))

/** Where a bank returns the browser after an OAuth sign-in in the same window. */
export const returnPage = (nonce: string, oauthState: string) => page('Ledgerly: finishing sign-in', nonce, '<h1>Finishing sign-in</h1>', `
const boot=${embed({ oauthState })},usesRedirect=true;${shared}${linkScript}
page=sessionStorage.getItem('${storageKey}');
if(!page)say('This window did not start a sign-in, so nothing was connected. Close it and start again from Ledgerly.',true);
else call('link/resume',{oauthState:boot.oauthState}).then((r)=>open(r.linkToken,r.receivedRedirectUri)).catch((x)=>say(x.message,true));`, cdn(nonce))
