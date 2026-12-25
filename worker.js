// TG Drive: personal netdisk, files stored as Telegram bot documents (19MB chunks),
// index in KV. GUI at /, download at /d/<id>.
const CHUNK = 19 * 1024 * 1024;
const MIME = { jpg:"image/jpeg", jpeg:"image/jpeg", png:"image/png", gif:"image/gif", webp:"image/webp", heic:"image/heic", mp4:"video/mp4", mov:"video/quicktime", mp3:"audio/mpeg", m4a:"audio/mp4", pdf:"application/pdf", txt:"text/plain; charset=utf-8" };
function extOf(name){ const m=String(name).toLowerCase().match(/\.([a-z0-9]+)$/); return m?m[1]:""; }
function mimeOf(name){ return MIME[extOf(name)] || "application/octet-stream"; }
function previewable(name){ return !!MIME[extOf(name)]; }
async function setMenuButton(cfg, origin) {
  if (!cfg.token || !cfg.chat_id) return false;
  try {
    const r = await fetch("https://api.telegram.org/bot" + cfg.token + "/setChatMenuButton", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: cfg.chat_id, menu_button: { type: "web_app", text: "网盘", web_app: { url: origin + "/" } } }),
    });
    const d = await r.json().catch(() => ({}));
    return !!d.ok;
  } catch { return false; }
}

async function authToken(env) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(env.PASSWORD + ":tg-drive"));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function authed(req, env) {
  if (req.headers.get("x-password") === env.PASSWORD) return true;
  const cookie = req.headers.get("cookie") || "";
  const m = cookie.match(/tgdrive=([0-9a-f]+)/);
  return !!m && m[1] === (await authToken(env));
}
function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}
async function tgConfig(env) {
  if (env.TG_TOKEN && env.TG_CHAT_ID) return { token: env.TG_TOKEN, chat_id: env.TG_CHAT_ID };
  return (await env.DRIVE_KV.get("config:tg", "json")) || {};
}
async function tg(env, method, opts) {
  const cfg = await tgConfig(env);
  if (!cfg.token) throw new Error("还没配置 Telegram bot");
  const r = await fetch("https://api.telegram.org/bot" + cfg.token + "/" + method, opts);
  const data = await r.json().catch(() => ({}));
  if (!data.ok) throw new Error("Telegram " + method + ": " + (data.description || r.status));
  return data.result;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    try {
      if (req.method === "GET" && url.pathname === "/") {
        return new Response(PAGE, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
      }
      if (req.method === "POST" && url.pathname === "/api/login") {
        const data = await req.json().catch(() => ({}));
        if (data.password !== env.PASSWORD) return json({ error: "密码不对" }, 403);
        return new Response(JSON.stringify({ ok: true }), {
          headers: {
            "Content-Type": "application/json",
            "Set-Cookie": "tgdrive=" + (await authToken(env)) + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000",
          },
        });
      }
      if (req.method === "POST" && url.pathname === "/tg-webhook") {
        const upd = await req.json().catch(() => ({}));
        const msg = upd.message;
        const cfg = await tgConfig(env);
        if (msg && msg.chat && cfg.token) {
          const first = !cfg.chat_id;
          if (first) {
            cfg.chat_id = String(msg.chat.id);
            await env.DRIVE_KV.put("config:tg", JSON.stringify(cfg));
          }
          if (first || (msg.text || "").startsWith("/start")) {
            await setMenuButton(cfg, url.origin);
            await fetch("https://api.telegram.org/bot" + cfg.token + "/sendMessage", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                chat_id: msg.chat.id,
                text: first ? "TG 网盘已绑定，点下面打开。" : "TG 网盘，点下面打开。",
                reply_markup: { inline_keyboard: [[{ text: "打开网盘", web_app: { url: url.origin + "/" } }]] },
              }),
            }).catch(() => {});
          }
        }
        return json({ ok: true });
      }
      if (!(await authed(req, env))) return json({ error: "未登录" }, 403);
      if (req.method === "GET" && url.pathname === "/api/status") {
        let cfg = await tgConfig(env);
        if (cfg.token && !cfg.chat_id) {
          // Fallback binding: if the webhook missed the /start, poll getUpdates.
          try {
            await fetch("https://api.telegram.org/bot" + cfg.token + "/deleteWebhook");
            const r = await fetch("https://api.telegram.org/bot" + cfg.token + "/getUpdates");
            const data = await r.json().catch(() => ({}));
            const upd = (data.result || []).find((u) => u.message && u.message.chat);
            if (upd) {
              cfg = { ...cfg, chat_id: String(upd.message.chat.id) };
              await env.DRIVE_KV.put("config:tg", JSON.stringify(cfg));
            } else {
              await fetch("https://api.telegram.org/bot" + cfg.token + "/setWebhook", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ url: url.origin + "/tg-webhook" }),
              });
            }
          } catch {}
        }
        const menu = cfg.token && cfg.chat_id ? await setMenuButton(cfg, url.origin) : false;
        return json({ configured: !!cfg.token, bound: !!cfg.chat_id, bot: cfg.bot || null, menu });
      }
      if (req.method === "POST" && url.pathname === "/api/setup") {
        const data = await req.json().catch(() => ({}));
        const token = String(data.token || "").trim();
        if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) return json({ error: "token 格式不对" }, 400);
        const r = await fetch("https://api.telegram.org/bot" + token + "/getMe");
        const me = await r.json().catch(() => ({}));
        if (!me.ok) return json({ error: "token 无效" }, 400);
        const old = await tgConfig(env);
        await env.DRIVE_KV.put("config:tg", JSON.stringify({ token, chat_id: old.chat_id || null, bot: me.result.username }));
        await fetch("https://api.telegram.org/bot" + token + "/setWebhook", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: url.origin + "/tg-webhook" }),
        });
        return json({ ok: true, bot: me.result.username, bound: !!old.chat_id });
      }

      if (req.method === "GET" && url.pathname === "/api/list") {
        const { keys } = await env.DRIVE_KV.list({ prefix: "file:" });
        const files = [];
        for (const k of keys) {
          const v = await env.DRIVE_KV.get(k.name, "json");
          if (v) files.push({ id: k.name.slice(5), name: v.name, size: v.size, created: v.created, chunks: v.chunks.length });
        }
        files.sort((a, b) => b.created - a.created);
        return json({ files });
      }
      if (req.method === "POST" && url.pathname === "/api/chunk") {
        const name = (url.searchParams.get("name") || "part.bin").slice(0, 120);
        const blob = await req.blob();
        if (!blob.size || blob.size > CHUNK) return json({ error: "分片大小不对" }, 400);
        const form = new FormData();
        form.append("chat_id", (await tgConfig(env)).chat_id);
        form.append("disable_notification", "true");
        form.append("document", new Blob([blob], { type: mimeOf(name) }), name);
        const msg = await tg(env, "sendDocument", { method: "POST", body: form });
        return json({ file_id: msg.document.file_id, message_id: msg.message_id, size: blob.size });
      }
      if (req.method === "POST" && url.pathname === "/api/commit") {
        const data = await req.json().catch(() => ({}));
        if (!data.name || !Array.isArray(data.chunks) || !data.chunks.length ||
            !data.chunks.every((c) => c.file_id && c.message_id && c.size > 0))
          return json({ error: "文件信息不完整" }, 400);
        const id = crypto.randomUUID();
        const size = data.chunks.reduce((s, c) => s + c.size, 0);
        await env.DRIVE_KV.put("file:" + id, JSON.stringify({
          name: String(data.name).slice(0, 200), size, created: Date.now(), chunks: data.chunks,
        }));
        return json({ ok: true, id, size });
      }
      if (req.method === "POST" && url.pathname === "/api/rename") {
        const data = await req.json().catch(() => ({}));
        const name = String(data.name || "").trim().slice(0, 200);
        if (!name) return json({ error: "名字不能为空" }, 400);
        const v = await env.DRIVE_KV.get("file:" + data.id, "json");
        if (!v) return json({ error: "文件不存在" }, 404);
        v.name = name;
        await env.DRIVE_KV.put("file:" + data.id, JSON.stringify(v));
        return json({ ok: true, name });
      }
      if (req.method === "POST" && url.pathname === "/api/delete") {
        const data = await req.json().catch(() => ({}));
        const v = await env.DRIVE_KV.get("file:" + data.id, "json");
        if (!v) return json({ error: "文件不存在" }, 404);
        for (const c of v.chunks) {
          await tg(env, "deleteMessage", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chat_id: (await tgConfig(env)).chat_id, message_id: c.message_id }),
          }).catch(() => {});
        }
        await env.DRIVE_KV.delete("file:" + data.id);
        return json({ ok: true });
      }
      if (req.method === "GET" && url.pathname.startsWith("/d/")) {
        const v = await env.DRIVE_KV.get("file:" + url.pathname.slice(3), "json");
        if (!v) return new Response("Not found", { status: 404 });
        const { readable, writable } = new TransformStream();
        const pump = (async () => {
          const writer = writable.getWriter();
          try {
            for (const c of v.chunks) {
              const f = await tg(env, "getFile?file_id=" + encodeURIComponent(c.file_id));
              const r = await fetch("https://api.telegram.org/file/bot" + (await tgConfig(env)).token + "/" + f.file_path);
              if (!r.ok || !r.body) throw new Error("chunk fetch " + r.status);
              const reader = r.body.getReader();
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                await writer.write(value);
              }
            }
            await writer.close();
          } catch (e) {
            await writer.abort(e).catch(() => {});
          }
        })();
        ctx.waitUntil(pump);
        return new Response(readable, {
          headers: {
            "Content-Type": mimeOf(v.name),
            "Content-Length": String(v.size),
            "Content-Disposition": (previewable(v.name) ? "inline" : "attachment") + "; filename*=UTF-8''" + encodeURIComponent(v.name),
            "Cache-Control": "no-store",
          },
        });
      }
      return new Response("Not found", { status: 404 });
    } catch (e) {
      return json({ error: String(e.message || e) }, 500);
    }
  },
};

const PAGE = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TG 网盘</title>
<style>
  body{font-family:-apple-system,system-ui,sans-serif;background:#111;color:#eee;margin:0;padding:20px}
  .wrap{max-width:760px;margin:0 auto}
  h1{font-size:22px} .sub{color:#999;font-size:13px;margin-top:-8px}
  #drop{border:2px dashed #444;border-radius:14px;padding:34px;text-align:center;color:#aaa;cursor:pointer;margin:16px 0}
  #drop.over{border-color:#4da3ff;color:#fff}
  input[type=search]{width:100%;box-sizing:border-box;background:#1c1c1c;border:1px solid #333;color:#eee;border-radius:10px;padding:10px;font-size:15px}
  .file{display:flex;align-items:center;gap:10px;background:#1a1a1a;border:1px solid #2a2a2a;border-radius:12px;padding:12px;margin-top:10px}
  .file .info{flex:1;min-width:0}.file .name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .file .meta{color:#888;font-size:12px;margin-top:2px}
  button,a.btn{background:#2a2a2a;color:#eee;border:1px solid #3a3a3a;border-radius:9px;padding:7px 13px;font-size:14px;cursor:pointer;text-decoration:none}
  button.del{color:#ff7b72}
  #bar{height:6px;background:#222;border-radius:3px;overflow:hidden;display:none;margin:10px 0}
  #fill{height:100%;width:0;background:#4da3ff;transition:width .2s}
  #status{color:#aaa;font-size:13px;min-height:18px}
</style></head><body><div class="wrap">
<h1>TG 网盘</h1><p class="sub" id="total">加载中…</p>
<div id="setup" style="display:none;background:#1a1a1a;border:1px solid #333;border-radius:14px;padding:16px;margin:16px 0">
<div id="setupText" style="line-height:1.7;font-size:14px"></div>
<div id="setupForm" style="display:none;margin-top:10px">
<input id="token" placeholder="粘贴 BotFather 给的 token" style="width:100%;box-sizing:border-box;background:#111;border:1px solid #333;color:#eee;border-radius:10px;padding:10px">
<button id="saveToken" style="margin-top:10px">保存并绑定</button></div></div>
<div id="drop">点这里选文件，或拖进来上传<br><span style="font-size:12px">大文件自动分片，存到 Telegram</span></div>
<input type="file" id="picker" multiple hidden>
<div id="bar"><div id="fill"></div></div><div id="status"></div>
<input type="search" id="q" placeholder="搜索文件…">
<div style="display:flex;gap:8px;margin-top:10px;align-items:center">
<select id="sort" style="background:#1c1c1c;border:1px solid #333;color:#eee;border-radius:9px;padding:7px">
<option value="new">最新在前</option><option value="old">最旧在前</option>
<option value="big">最大在前</option><option value="name">按名字</option></select>
<button id="selAll">全选</button>
<button id="delSel" class="del" style="display:none"></button>
</div>
<div id="list"></div>
</div><script src="https://telegram.org/js/telegram-web-app.js"></script>
<script>if(window.Telegram&&Telegram.WebApp){Telegram.WebApp.ready();Telegram.WebApp.expand();}</script>
<script>
const CHUNK=${CHUNK};
let pw=localStorage.getItem('tgdrive_pw')||'';
let files=[];
const $=id=>document.getElementById(id);
function fmt(n){if(n<1024)return n+' B';const u=['KB','MB','GB','TB'];let i=-1;do{n/=1024;i++}while(n>=1024&&i<3);return n.toFixed(1)+' '+u[i]}
async function api(path,opts){opts=opts||{};opts.headers=Object.assign({'x-password':pw},opts.headers||{});
  const r=await fetch(path,opts);const d=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(d.error||r.status);return d}
async function login(){
  while(true){
    if(!pw)pw=prompt('输入密码')||'';
    try{await api('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:pw})});
      localStorage.setItem('tgdrive_pw',pw);return}
    catch(e){pw='';localStorage.removeItem('tgdrive_pw');alert('密码不对')}
  }
}
async function load(){
  const d=await api('/api/list');files=d.files;render();
  $('total').textContent=files.length+' 个文件 · 共 '+fmt(files.reduce((s,f)=>s+f.size,0));
}
const selected=new Set();
function updateSelBar(){
  const b=$('delSel');
  b.style.display=selected.size?'':'none';
  b.textContent='删除选中（'+selected.size+'）';
}
function render(){
  const q=$('q').value.toLowerCase();
  const mode=$('sort').value;
  const sorted=[...files].sort((a,b)=>mode==='old'?a.created-b.created:
    mode==='big'?b.size-a.size:mode==='name'?a.name.localeCompare(b.name):b.created-a.created);
  $('list').innerHTML='';
  for(const f of sorted){
    if(q&&!f.name.toLowerCase().includes(q))continue;
    const div=document.createElement('div');div.className='file';
    div.innerHTML='<div class="info"><div class="name"></div><div class="meta">'+fmt(f.size)+' · '+
      new Date(f.created).toLocaleString()+(f.chunks>1?' · '+f.chunks+' 片':'')+'</div></div>';
    div.querySelector('.name').textContent=f.name;
    const cb=document.createElement('input');cb.type='checkbox';cb.checked=selected.has(f.id);
    cb.style.cssText='width:18px;height:18px;flex:none';
    cb.onchange=()=>{cb.checked?selected.add(f.id):selected.delete(f.id);updateSelBar()};
    div.prepend(cb);
    const a=document.createElement('a');a.className='btn';a.textContent='下载';a.href='/d/'+f.id;
    const del=document.createElement('button');del.className='del';del.textContent='删除';
    del.onclick=async()=>{if(!confirm('删掉 '+f.name+'？'))return;
      await api('/api/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:f.id})});load()};
    const ren=document.createElement('button');ren.textContent='改名';
    ren.onclick=async()=>{const n=prompt('新名字',f.name);if(!n||n===f.name)return;
      await api('/api/rename',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:f.id,name:n})});load()};
    div.append(a,ren,del);$('list').append(div);
  }
  if(!$('list').children.length)$('list').innerHTML='<p style="color:#777">没有文件</p>';
}
async function upload(file){
  const total=Math.max(1,Math.ceil(file.size/CHUNK));const chunks=[];
  $('bar').style.display='block';
  for(let i=0;i<total;i++){
    const part=file.slice(i*CHUNK,(i+1)*CHUNK);
    $('status').textContent='上传 '+file.name+'（'+(i+1)+'/'+total+' 片）';
    const name=(total===1?file.name:file.name+'.part'+String(i+1).padStart(3,'0')).slice(0,120);
    chunks.push(await api('/api/chunk?name='+encodeURIComponent(name),{method:'POST',body:part}));
    $('fill').style.width=((i+1)/total*100)+'%';
  }
  await api('/api/commit',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({name:file.name,chunks})});
  $('status').textContent=file.name+' 上传完成';$('fill').style.width='0';$('bar').style.display='none';
}
async function uploadAll(list){
  for(const f of list){try{await upload(f)}catch(e){$('status').textContent=f.name+' 失败：'+e.message}}
  load();
}
$('drop').onclick=()=>$('picker').click();
$('picker').onchange=e=>uploadAll([...e.target.files]);
$('drop').ondragover=e=>{e.preventDefault();$('drop').classList.add('over')};
$('drop').ondragleave=()=>$('drop').classList.remove('over');
$('drop').ondrop=e=>{e.preventDefault();$('drop').classList.remove('over');uploadAll([...e.dataTransfer.files])};
$('q').oninput=render;
$('sort').onchange=render;
$('selAll').onclick=()=>{const q=$('q').value.toLowerCase();
  for(const f of files)if(!q||f.name.toLowerCase().includes(q))selected.add(f.id);
  render();updateSelBar()};
$('delSel').onclick=async()=>{if(!selected.size||!confirm('删掉选中的 '+selected.size+' 个文件？'))return;
  for(const id of [...selected])await api('/api/delete',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({id})}).catch(()=>{});
  selected.clear();updateSelBar();load()};
async function boot(){
  await login();
  const st=await api('/api/status');
  if(!st.configured){
    $('setup').style.display='block';$('setupForm').style.display='block';
    $('setupText').innerHTML='第一次用，先绑一个 Telegram bot：<br>1. 打开 Telegram 找 <b>@BotFather</b>，发 <b>/newbot</b><br>2. 按提示起名字和用户名（用户名要以 bot 结尾）<br>3. 把它给你的 token 粘到下面';
  }else if(!st.bound){
    $('setup').style.display='block';
    $('setupText').innerHTML='还差一步：打开 Telegram 找你的 bot <b>@'+st.bot+'</b>，给它发一条 <b>/start</b>，然后刷新这个页面。';
  }
  load();
}
$('saveToken').onclick=async()=>{
  try{const d=await api('/api/setup',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({token:$('token').value})});
    $('setupForm').style.display='none';
    $('setupText').innerHTML='绑好了！打开 Telegram 找 <b>@'+d.bot+'</b>，给它发一条 <b>/start</b>，然后刷新这个页面。';
  }catch(e){alert(e.message)}
};
boot().catch(e=>$('status').textContent=e.message);
</script></body></html>`;
