window.__ModuleLoader__.load({id:`dsh-hsh64`,factory:require=>{var module={exports:{}};var exports=module.exports;Object.defineProperty(exports,Symbol.toStringTag,{value:`Module`});const react=require("react");const h=react.createElement;const PKG=`dsh-hsh64`;

function remoteSettings(ctx){try{const r=ctx&&typeof ctx.get===`function`?ctx.get(`remote`):null;return r&&r.settings?r.settings:null}catch(e){return null}}
function safeText(e){try{return e&&(e.message||e.code||String(e))||`unknown`}catch(x){return `unknown`}}
function cfgSvc(ctx){try{return ctx&&typeof ctx.get===`function`?ctx.get(`configForms`):null}catch(e){return null}}
// configForms.get(entryId) 的参数是【宿主插件条目 id】，不是包名。
// 我们的 cordis.patch.yml 里条目 id 是 hsh64；包名 dsh-hsh64 只作为后备候选。
const ENTRY_IDS=[`hsh64`,`dsh-hsh64`]
function formOf(ctx,id){try{const s=cfgSvc(ctx);if(!s||typeof s.get!==`function`)return null;return s.get(id)||null}catch(e){return null}}
function snapshotValue(f){try{if(!f||typeof f.getSnapshot!==`function`)return null;const snap=f.getSnapshot();const v=snap&&snap.value!==undefined?snap.value:(snap&&snap.data!==undefined?snap.data:snap);return v&&typeof v===`object`?v:null}catch(e){return null}}
let LAST_ID=``
function cfgForm(ctx){for(const id of ENTRY_IDS){const f=formOf(ctx,id);const v=snapshotValue(f);if(v&&Object.keys(v).length){LAST_ID=id;return f}}return formOf(ctx,ENTRY_IDS[0])}
function readCfg(ctx){return snapshotValue(cfgForm(ctx))}
function useCfg(ctx){const[cfg,set]=react.useState(()=>readCfg(ctx));react.useEffect(()=>{if(!ctx)return undefined;let d=null;const f=cfgForm(ctx);try{if(f&&typeof f.subscribe===`function`)d=f.subscribe(()=>set(readCfg(ctx)))}catch(e){}if(!d){const id=setTimeout(()=>set(readCfg(ctx)),400);d=()=>clearTimeout(id)}return()=>{try{d()}catch(e){}}},[ctx]);return cfg}

function Icon(props){const s=props&&typeof props.size===`number`?props.size:18;return h(`svg`,{width:s,height:s,viewBox:`0 0 24 24`,fill:`none`,stroke:`currentColor`,strokeWidth:1.8,strokeLinecap:`round`,strokeLinejoin:`round`},[h(`rect`,{key:1,x:3,y:4,width:18,height:5,rx:1.6}),h(`rect`,{key:2,x:3,y:12,width:8,height:8,rx:1.6}),h(`rect`,{key:3,x:14,y:12,width:7,height:8,rx:1.6})])}

let CSS_DONE=false
const CSS=`.hsh64-root{max-width:860px;margin:0 auto;padding:26px 30px 44px;display:flex;flex-direction:column;gap:20px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.7}
.hsh64-hero{display:flex;flex-direction:column;gap:8px;padding:20px 22px;border-radius:14px;border:1px solid var(--dsw-alias-border-l2);background:linear-gradient(135deg,var(--dsw-alias-bg-l2),transparent 72%)}
.hsh64-title{margin:0;font-size:21px;font-weight:700;letter-spacing:-.2px}
.hsh64-sub{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12.5px}
.hsh64-chips{display:flex;gap:8px;flex-wrap:wrap}
.hsh64-chip{padding:3px 10px;border-radius:999px;font-size:11.5px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-l1)}
.hsh64-chip b{font-weight:700}
.hsh64-sec{display:flex;flex-direction:column;gap:10px}
.hsh64-h2{margin:0;font-size:11.5px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:var(--dsw-alias-label-tertiary)}
.hsh64-card{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-l2);overflow:hidden}
.hsh64-row{display:flex;align-items:center;gap:14px;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l2);flex-wrap:wrap}
.hsh64-row:last-child{border-bottom:none}
.hsh64-col{display:flex;flex-direction:column;gap:10px;padding:14px 16px}
.hsh64-k{width:150px;flex-shrink:0;color:var(--dsw-alias-label-tertiary);font-size:12.5px}
.hsh64-v{flex:1;min-width:0;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.hsh64-hint{font-size:11.5px;color:var(--dsw-alias-label-tertiary);font-weight:400;line-height:1.6}
.hsh64-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.hsh64-seg{display:inline-flex;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;overflow:hidden}
.hsh64-seg button{all:unset;cursor:pointer;padding:5px 12px;font-size:12px;color:var(--dsw-alias-label-tertiary);border-right:1px solid var(--dsw-alias-border-l2)}
.hsh64-seg button:last-child{border-right:none}
.hsh64-seg button:hover{background:var(--dsw-alias-bg-l1);color:var(--dsw-alias-label-primary)}
.hsh64-seg button[data-on="1"]{background:#4d6bfe;color:#fff;font-weight:600}
.hsh64-num{width:64px;padding:5px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;font-family:ui-monospace,monospace;font-size:12px;text-align:center;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-l1);outline:none}
.hsh64-num:focus{border-color:#4d6bfe}
.hsh64-btn{cursor:pointer;padding:7px 14px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2);font-size:12.5px;font-weight:600;background:var(--dsw-alias-bg-l1);color:var(--dsw-alias-label-primary);font-family:inherit}
.hsh64-btn:hover{border-color:#4d6bfe}
.hsh64-acts{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.hsh64-toast{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.hsh64-toast[data-ok="1"]{color:#12a150}
.hsh64-toast[data-err="1"]{color:#e5484d}
.hsh64-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:10px}
.hsh64-tool{padding:12px 14px;border-radius:11px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-l1)}
.hsh64-tname{font-family:ui-monospace,monospace;font-size:12px;font-weight:700}
.hsh64-tdesc{font-size:11.5px;color:var(--dsw-alias-label-tertiary);margin-top:4px;line-height:1.6}
.hsh64-flow{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:11.5px;color:var(--dsw-alias-label-tertiary)}
.hsh64-step{padding:4px 10px;border-radius:7px;border:1px dashed var(--dsw-alias-border-l2);font-family:ui-monospace,monospace;font-size:11px}`
function injectCss(){if(CSS_DONE||typeof document===`undefined`)return;CSS_DONE=true;try{const st=document.createElement(`style`);st.setAttribute(`data-hsh64`,`1`);st.textContent=CSS;document.head.appendChild(st)}catch(e){}}

function Chip(k,v){return h(`span`,{className:`hsh64-chip`,key:k},k+`：`,h(`b`,null,v))}
function Row(label,value,hint){const kids=[h(`span`,{className:`hsh64-mono`,key:`v`,style:{wordBreak:`break-all`}},value)];if(hint)kids.push(h(`span`,{className:`hsh64-hint`,key:`h`},hint));return h(`div`,{className:`hsh64-row`,key:label},[h(`div`,{className:`hsh64-k`,key:`k`},label),h(`div`,{className:`hsh64-v`,key:`v`},kids)])}
function Seg(options,value,onPick){return h(`div`,{className:`hsh64-seg`},options.map(o=>h(`button`,{key:o[0],'data-on':value===o[0]?`1`:`0`,onClick:()=>onPick(o[0])},o[1])))}
function Tool(t){return h(`div`,{className:`hsh64-tool`,key:t[0]},[h(`div`,{className:`hsh64-tname`,key:`n`},t[0]),h(`div`,{className:`hsh64-tdesc`,key:`d`},t[1])])}

const TOOLS=[[`hsh_index`,`把一段文本编码进本地索引（码绝不进上下文）`],[`hsh_search`,`语义检索，只返回候选词与汉明距离`],[`hsh_locate`,`用该词的确切指纹定位全部出现位置`],[`hsh_extract`,`按模型指定的规则截取原文`],[`hsh_clear`,`清空本会话索引`],[`hsh_stats`,`查看段数、词数、磁盘占用`]];
const MODES=[[`hsh`,`编码 + 索引`],[`summary`,`仅官方摘要`],[`off`,`不挂载`]];
const POSTS=[[true,`开启`],[false,`关闭`]];

function HshPanel(props){
  injectCss()
  const ctx=props&&props.ctx
  const cfg=useCfg(ctx)||{}
  const diagState=react.useState(`探测中…`)
  const diag=diagState[0]
  const setDiag=diagState[1]
  react.useEffect(()=>{
    let alive=true
    const rs=remoteSettings(ctx)
    if(!rs||typeof rs.describe!==`function`){setDiag(`remote.settings 不可用`);return undefined}
    Promise.resolve(rs.describe()).then(d=>{
      if(!alive)return
      const list=d&&Array.isArray(d.namespaces)?d.namespaces:(Array.isArray(d)?d:[])
      const keys=list.map(n=>n&&(n.namespace||n.key||n.id)).filter(Boolean)
      const hit=list.find(n=>n&&(`hsh64`===(n.namespace||n.key||n.id)))
      if(hit){
        const w=hit.writable!==undefined?hit.writable:hit.providerWritable
        setDiag(`✅ 找到 hsh64，writable=${JSON.stringify(w)}，fields=${JSON.stringify(Object.keys((hit.values||hit.section||hit.config||{})))}`)
      } else {
        setDiag(`❌ describe 返回 ${keys.length} 个命名空间，没有 hsh64。现有：`+keys.slice(0,14).join(`, `))
      }
    }).catch(e=>{if(alive)setDiag(`describe 失败：`+safeText(e))})
    return()=>{alive=false}
  },[ctx])
  const toastState=react.useState(``)
  const toast=toastState[0]
  const setToast=toastState[1]
  const busyState=react.useState(``)
  const busy=busyState[0]
  const setBusy=busyState[1]

  function say(m,ok){try{setToast({m:m,ok:ok})}catch(e){try{setToast(m)}catch(e2){}}}
  function save(field,value){
    setBusy(field)
    const done=(ok,msg)=>{setBusy(``);say(msg,!!ok)}
    const ns=LAST_ID||`hsh64`
    // 优先走远程命名空间：ConfigForm.mutate 会把宿主的拒绝原因吞掉，只留 false。
    // 直接调 remote.settings.mutate 才能拿到 error.code / error.message。
    const rs=remoteSettings(ctx)
    if(rs&&typeof rs.mutate===`function`){
      Promise.resolve(rs.mutate(ns,[{op:`set`,path:[field],value:value}],undefined))
        .then(res=>{
          if(res&&res.ok){const rev=res.value&&res.value.revision;done(true,`${field} 已保存`+(rev!==undefined?`（rev ${rev}）`:``))}
          else {
            // RemoteError extends Error：宿主原话在 .message 里，而 Error.message 不可枚举，
            // 用 JSON.stringify 会把它丢掉 —— 必须显式取。
            const e=res&&res.error
            const parts=[]
            if(e&&e.code)parts.push(`[${e.code}]`)
            if(e&&e.message)parts.push(String(e.message))
            if(e&&e.details)parts.push(JSON.stringify(e.details))
            done(false,`${field} 被拒绝：`+(parts.length?parts.join(` `):`无错误详情`))
          }
        })
        .catch(e=>done(false,`${field} 写入异常：`+safeText(e)))
      return
    }
    const f=cfgForm(ctx)
    if(f&&typeof f.set===`function`){
      Promise.resolve(f.set(field,value)).then(ok=>done(ok,ok?`${field} 已保存（经表单）`:`${field} 被拒绝（经表单，详情不可见）`)).catch(e=>done(false,`${field} 失败：`+safeText(e)))
      return
    }
    setBusy(``);say(`设置服务不可用（remote.settings 与 configForms 均未就绪）`,false)
  }
  function copy(text){try{if(navigator&&navigator.clipboard){navigator.clipboard.writeText(text);return true}}catch(e){}return false}
  function cmd(line){const ok=copy(line);say(ok?`已复制 ${line}，粘贴到输入框回车执行`:`复制失败，请手动输入 ${line}`,ok)}

  const mode=cfg.mode||`hsh`
  const post=cfg.postproc!==false
  const toastText=toast&&typeof toast===`object`?toast.m:toast
  const toastOk=toast&&typeof toast===`object`?!!toast.ok:false

  const hero=h(`div`,{className:`hsh64-hero`,key:`hero`},[
    h(`h1`,{className:`hsh64-title`,key:`t`},`HSH-64 上下文中枢`),
    h(`p`,{className:`hsh64-sub`,key:`s`},`把溢出的上下文编码成本地 64 位码索引。码只留在磁盘上，上下文里只放一句指针 —— 实测 1.5 KB 中文编码后 2.5 KB，进上下文会膨胀 1.63 倍。`),
    h(`div`,{className:`hsh64-chips`,key:`c`},[Chip(`模式`,mode),Chip(`后处理`,post?`开`:`关`),Chip(`采样`,(cfg.sampleBits||40)+`/52`),Chip(`k`,String(cfg.defaultK||10)),Chip(`配置通道`,LAST_ID?LAST_ID+` ✓`:`未连接`)]),
  ])

  const actions=h(`div`,{className:`hsh64-sec`,key:`act`},[
    h(`div`,{className:`hsh64-h2`,key:`h`},`快速操作`),
    h(`div`,{className:`hsh64-card`,key:`c`},[h(`div`,{className:`hsh64-col`,key:`col`},[
      h(`div`,{className:`hsh64-acts`,key:`a`},[
        h(`button`,{className:`hsh64-btn`,key:1,onClick:()=>cmd(`/hsh-encode`)},`立即编码当前会话`),
        h(`button`,{className:`hsh64-btn`,key:2,onClick:()=>cmd(`/hsh-stats`)},`查看索引统计`),
        h(`button`,{className:`hsh64-btn`,key:3,onClick:()=>cmd(`/hsh-clear`)},`清空索引`),
      ]),
      h(`div`,{className:`hsh64-toast`,'data-ok':toastOk?`1`:`0`,key:`t`},[toastText?toastText:`点击后命令复制到剪贴板，粘贴到输入框回车执行（斜杠命令只能由输入框派发）。`]),
    ])]),
  ])

  const settingsRows=[
    h(`div`,{className:`hsh64-row`,key:`m`},[h(`div`,{className:`hsh64-k`,key:`k`},`压缩模式`),h(`div`,{className:`hsh64-v`,key:`v`},[Seg(MODES,mode,v=>save(`mode`,v)),busy===`mode`?h(`span`,{className:`hsh64-toast`,key:`b`},`保存中…`):null])]),
    h(`div`,{className:`hsh64-row`,key:`p`},[h(`div`,{className:`hsh64-k`,key:`k`},`段内后处理`),h(`div`,{className:`hsh64-v`,key:`v`},[Seg(POSTS,post,v=>save(`postproc`,v)),h(`span`,{className:`hsh64-hint`,key:`h`},post?`召回 0.80`:`召回 0.35（更快）`),busy===`postproc`?h(`span`,{className:`hsh64-toast`,key:`b`},`保存中…`):null])]),
    h(`div`,{className:`hsh64-row`,key:`k`},[h(`div`,{className:`hsh64-k`,key:`k`},`检索返回词数 k`),h(`div`,{className:`hsh64-v`,key:`v`},[h(`input`,{className:`hsh64-num`,key:`i`,type:`number`,defaultValue:cfg.defaultK||10,onBlur:e=>{const n=Number(e.target.value);if(Number.isFinite(n)&&n>0&&n!==cfg.defaultK)save(`defaultK`,n)}}),h(`span`,{className:`hsh64-hint`,key:`h`},`hsh_search 默认返回多少候选词`)])]),
    h(`div`,{className:`hsh64-row`,key:`s`},[h(`div`,{className:`hsh64-k`,key:`k`},`采样位宽`),h(`div`,{className:`hsh64-v`,key:`v`},[h(`input`,{className:`hsh64-num`,key:`i`,type:`number`,defaultValue:cfg.sampleBits||40,onBlur:e=>{const n=Number(e.target.value);if(Number.isFinite(n)&&n>=8&&n<=52&&n!==cfg.sampleBits)save(`sampleBits`,n)}}),h(`span`,{className:`hsh64-hint`,key:`h`},`从 52 位里随机取多少位算距离`)])]),
    Row(`模型 / 路径`,cfg.embedModel||`默认值`,`嵌入模型、索引目录、词表属于非即时字段，不进设置表单 —— 改动请编辑 profile 的 cordis.patch.yml 后重载插件`),
    Row(`设置诊断`,diag,`来自 remote.settings.describe()，用于定位“保存被拒”的原因`),
  ]
  const settings=h(`div`,{className:`hsh64-sec`,key:`set`},[h(`div`,{className:`hsh64-h2`,key:`h`},`配置（可直接修改，即时生效于后续编码/检索）`),h(`div`,{className:`hsh64-card`,key:`c`},settingsRows)])

  const tools=h(`div`,{className:`hsh64-sec`,key:`tools`},[h(`div`,{className:`hsh64-h2`,key:`h`},`六个工具`),h(`div`,{className:`hsh64-grid`,key:`g`},TOOLS.map(Tool))])

  const flow=h(`div`,{className:`hsh64-sec`,key:`flow`},[h(`div`,{className:`hsh64-h2`,key:`h`},`工作流`),h(`div`,{className:`hsh64-card`,key:`c`},[h(`div`,{className:`hsh64-col`,key:`col`},[
    h(`div`,{className:`hsh64-flow`,key:`f`},[h(`span`,{className:`hsh64-step`,key:1},`hsh_search`),h(`span`,{key:2,className:`hsh64-hint`},`→`),h(`span`,{className:`hsh64-step`,key:3},`hsh_locate`),h(`span`,{key:4,className:`hsh64-hint`},`→`),h(`span`,{className:`hsh64-step`,key:5},`hsh_extract`)]),
    h(`div`,{className:`hsh64-hint`,key:`d`},`先只取词（便宜）→ 用确切词定位字符偏移 → 由模型自定规则截取原文。默认在「。」处截断，不把「？」「！」当句末 —— 这是实测踩过的坑。`),
  ])])])

  return h(`div`,{className:`hsh64-root`},[hero,actions,settings,tools,flow])
}

function apply(ctx){
  // 清理旧版本（v0.2.1–v0.2.3）遗留在 body 上的诊断浮层。
  // 那个节点是 appendChild 上去的，页面不刷新就一直在，新 bundle 加载时必须主动摘掉。
  try{if(typeof document!==`undefined`&&document.body){const old=document.getElementById(`hsh64-diag`);if(old&&old.parentNode)old.parentNode.removeChild(old)}}catch(e){}
  ctx.slots.inject(`sidebar.panellist`,()=>ctx.slots.register({name:`sidebar.panellist`,id:`hsh64`,order:40,label:`上下文中枢 (HSH-64)`},Icon))
  ctx.slots.inject(`main`,()=>ctx.slots.register({name:`main`,key:`hsh64`},props=>h(HshPanel,{ctx:ctx,...(props||{})})))
}

exports.apply=apply
// slots 必需；remote / remote.settings 是设置页远程写入用的命名空间服务。
// 官方客户端包的 inject 常量就是 ['slots','locale','connection','remote','remote.settings',...]，
// 不声明就无法通过 ctx.remote.settings 直连宿主，只能拿到被吞掉错误的 configForms 表单。
exports.inject=['slots','remote','remote.settings']
return module.exports}});
