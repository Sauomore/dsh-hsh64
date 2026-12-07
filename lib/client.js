window.__ModuleLoader__.load({id:`dsh-hsh64`,factory:require=>{var module={exports:{}};var exports=module.exports;Object.defineProperty(exports,Symbol.toStringTag,{value:`Module`});const react=require("react");const h=react.createElement;const PKG=`dsh-hsh64`;

/* ---------------- 配置通道（宿主条目 id 优先，包名兜底） ---------------- */
function cfgSvc(ctx){try{return ctx&&typeof ctx.get===`function`?ctx.get(`configForms`):null}catch(e){return null}}
const ENTRY_IDS=[`hsh64`,`dsh-hsh64`]
let LAST_ID=``
function formOf(ctx,id){try{const s=cfgSvc(ctx);if(!s||typeof s.get!==`function`)return null;return s.get(id)||null}catch(e){return null}}
function snapshotValue(f){try{if(!f||typeof f.getSnapshot!==`function`)return null;const snap=f.getSnapshot();const v=snap&&snap.value!==undefined?snap.value:(snap&&snap.data!==undefined?snap.data:snap);return v&&typeof v===`object`?v:null}catch(e){return null}}
function cfgForm(ctx){for(const id of ENTRY_IDS){const f=formOf(ctx,id);const v=snapshotValue(f);if(v&&Object.keys(v).length){LAST_ID=id;return f}}return formOf(ctx,ENTRY_IDS[0])}
function readCfg(ctx){return snapshotValue(cfgForm(ctx))}
function useCfg(ctx){const[cfg,set]=react.useState(()=>readCfg(ctx));react.useEffect(()=>{if(!ctx)return undefined;let d=null;const f=cfgForm(ctx);try{if(f&&typeof f.subscribe===`function`)d=f.subscribe(()=>set(readCfg(ctx)))}catch(e){}if(!d){const id=setTimeout(()=>set(readCfg(ctx)),400);d=()=>clearTimeout(id)}return()=>{try{d()}catch(e){}}},[ctx]);return cfg}
function remoteSettings(ctx){try{const r=ctx&&typeof ctx.get===`function`?ctx.get(`remote`):null;return r&&r.settings?r.settings:null}catch(e){return null}}
/* 可选服务注入得到的命名空间（ctx.inject 只在服务存在时回调，不会阻塞插件） */
const NS={session:null,commands:null,settings:null,errors:[]}
const TRACE={tries:0,last:null}
/**
 * 解析一个远程命名空间：注入得到的服务、ctx.remote 上的同名属性、remote.namespaces 里的条目，
 * 三条路径都试，取第一个真的有该方法的对象。客户端远程层的服务实例与可直接调用的命名空间
 * 不一定是同一个东西，所以不能只认一条路。
 */
function pickNs(ctx,name,method){
  const cands=[]
  const push=(label,v)=>{if(v&&typeof v===`object`)cands.push([label,v])}
  push(`inject`,NS[name])
  try{push(`ctx.remote`,ctx&&ctx.remote?ctx.remote[name]:null)}catch(e){}
  try{const r=ctx&&typeof ctx.get===`function`?ctx.get(`remote`):null
      if(r){
        push(`get.remote`,r[name]||null)
        const nss=r.namespaces
        if(nss){
          if(typeof nss.get===`function`){
            try{push(`namespaces.get(${name})`,nss.get(name))}catch(e){}
            try{push(`namespaces.get(remote.${name})`,nss.get(`remote.`+name))}catch(e){}
          }
          push(`namespaces[${name}]`,nss[name]||null)
        }
      }}catch(e){}
  for(const[label,v]of cands){
    if(method===undefined||typeof v[method]===`function`)return v
  }
  NS.resolveErrors=NS.resolveErrors||{}
  NS.resolveErrors[name]=cands.map(([l,v])=>l+`:`+(method?typeof v[method]:`obj`)).join(`,`)
  return null
}
function remoteSession(ctx){return pickNs(ctx,`session`,`list`)}
function remoteCommands(ctx){return pickNs(ctx,`commands`,`execute`)}
function probeRemote(ctx){
  try{
    const r=ctx&&typeof ctx.get===`function`?ctx.get(`remote`):null
    const shape=(v)=>{
      if(!v)return null
      try{
        const proto=v&&Object.getPrototypeOf(v)
        return {
          keys:Object.keys(v).slice(0,14),
          proto:proto?Object.getOwnPropertyNames(proto).slice(0,18):null,
          hasList:typeof v.list,
          hasExecute:typeof v.execute,
        }
      }catch(e){return {err:e.message}}
    }
    NS.probe={
      remoteType:typeof r,
      keys:(()=>{try{return r?Object.keys(r).slice(0,20):[]}catch(e){return [`keys() 抛错: `+e.message]}})(),
      injected:{session:shape(NS.session),commands:shape(NS.commands),settings:shape(NS.settings)},
      ctxRemoteSession:(()=>{try{return shape(ctx&&ctx.remote?ctx.remote.session:null)}catch(e){return {err:e.message}}})(),
      resolveErrors:NS.resolveErrors||null,
      titles:TRACE.titles||null,
    }
  }catch(e){NS.probe={error:safeText(e)}}
  return NS.probe
}
/** 从客户端 sessionController 的快照里取会话摘要（带 displayTitle 与 cwd）。 */
function sessionStore(ctx){
  try{
    const ctr=ctx&&typeof ctx.get===`function`?ctx.get(`sessionController`):null
    if(!ctr||!ctr.list||typeof ctr.list.getSnapshot!==`function`)return null
    const snap=ctr.list.getSnapshot()
    const items=snap&&(snap.items||snap.summaries)||null
    return Array.isArray(items)?items:null
  }catch(e){return null}
}
function baseName(p){
  try{
    if(!p)return `未归属工作区`
    const parts=String(p).split(/[\\/]+/).filter(Boolean)
    return parts.length?parts[parts.length-1]:String(p)
  }catch(e){return `未归属工作区`}
}
function shortTime(v){try{if(v===undefined||v===null)return ``;const d=new Date(v);if(isNaN(d.getTime()))return ``;const pad=n=>String(n).padStart(2,`0`);return `${d.getMonth()+1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`}catch(e){return ``}}
function safeText(e){try{return e&&(e.message||e.code||String(e))||`unknown`}catch(x){return `unknown`}}

/* ---------------- 图标 ---------------- */
function Icon(props){const s=props&&typeof props.size===`number`?props.size:18;return h(`svg`,{width:s,height:s,viewBox:`0 0 24 24`,fill:`none`,stroke:`currentColor`,strokeWidth:1.8,strokeLinecap:`round`,strokeLinejoin:`round`},[h(`rect`,{key:1,x:3,y:4,width:18,height:5,rx:1.6}),h(`rect`,{key:2,x:3,y:12,width:8,height:8,rx:1.6}),h(`rect`,{key:3,x:14,y:12,width:7,height:8,rx:1.6})])}
function Svg(props){const s=props.size||16;const kids=props.children||[];return h(`svg`,{width:s,height:s,viewBox:`0 0 24 24`,fill:`none`,stroke:`currentColor`,strokeWidth:1.7,strokeLinecap:`round`,strokeLinejoin:`round`,style:{flexShrink:0}},kids)}
const I={book:props=>h(Svg,props,[h(`path`,{key:1,d:`M4 5.5A2.5 2.5 0 0 1 6.5 3H19v18H6.5A2.5 2.5 0 0 1 4 18.5z`}),h(`path`,{key:2,d:`M8 7h7M8 11h7`})]),
  search:props=>h(Svg,props,[h(`circle`,{key:1,cx:11,cy:11,r:6.5}),h(`path`,{key:2,d:`M16 16l4 4`})]),
  pin:props=>h(Svg,props,[h(`path`,{key:1,d:`M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11z`}),h(`circle`,{key:2,cx:12,cy:10,r:2.4})]),
  quote:props=>h(Svg,props,[h(`path`,{key:1,d:`M7 7h10v10H7z`}),h(`path`,{key:2,d:`M9 11h6M9 15h4`})]),
  trash:props=>h(Svg,props,[h(`path`,{key:1,d:`M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13`})]),
  chart:props=>h(Svg,props,[h(`path`,{key:1,d:`M5 20V9M12 20V4M19 20v-7`})]),
  spark:props=>h(Svg,props,[h(`path`,{key:1,d:`M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z`})]),
  check:props=>h(Svg,props,[h(`path`,{key:1,d:`M4 12.5l5 5L20 6.5`})]),
  bolt:props=>h(Svg,props,[h(`path`,{key:1,d:`M13 3L5 14h5l-1 7 8-11h-5z`})])}

/* ---------------- 样式 ---------------- */
let CSS_DONE=false
const CSS=`
.hsh64-root{max-width:880px;margin:0 auto;padding:28px 30px 56px;height:100%;box-sizing:border-box;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l1) transparent;display:flex;flex-direction:column;gap:26px;color:var(--dsw-alias-label-primary);font-size:13.5px;line-height:1.7}
.hsh64-root>*{flex:0 0 auto}
.hsh64-root::-webkit-scrollbar{width:11px}
.hsh64-root::-webkit-scrollbar-track{background:transparent}
.hsh64-root::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l1);border-radius:9px;border:3px solid transparent;background-clip:content-box}
.hsh64-root::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-label-tertiary);background-clip:content-box}
.hsh64-hero{position:relative;display:flex;flex-direction:column;gap:10px;padding:26px 26px 24px;border-radius:18px;border:1px solid var(--dsw-alias-border-l2);background:radial-gradient(120% 140% at 0% 0%,rgba(77,107,254,.16),transparent 62%),radial-gradient(120% 140% at 100% 0%,rgba(18,161,80,.10),transparent 55%),var(--dsw-alias-bg-l2);overflow:hidden}
.hsh64-hero-top{display:flex;align-items:center;gap:12px}
.hsh64-logo{display:flex;align-items:center;justify-content:center;width:38px;height:38px;border-radius:11px;background:#4d6bfe;color:#fff;box-shadow:0 6px 18px rgba(77,107,254,.35)}
.hsh64-title{margin:0;font-size:23px;font-weight:750;letter-spacing:-.3px}
.hsh64-tag{margin-left:auto;font-size:11px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:var(--dsw-alias-label-tertiary);border:1px solid var(--dsw-alias-border-l2);padding:4px 9px;border-radius:999px;background:var(--dsw-alias-bg-l1)}
.hsh64-sub{margin:0;color:var(--dsw-alias-label-tertiary);font-size:13px;max-width:660px}
.hsh64-pills{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px}
.hsh64-pill{display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:999px;font-size:12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-l1)}
.hsh64-pill b{font-weight:700}
.hsh64-dot{width:7px;height:7px;border-radius:50%;background:#12a150;box-shadow:0 0 0 3px rgba(18,161,80,.16)}
.hsh64-sec{display:flex;flex-direction:column;gap:12px}
.hsh64-sh{display:flex;align-items:baseline;gap:10px}
.hsh64-st{margin:0;font-size:15.5px;font-weight:720;letter-spacing:-.1px}
.hsh64-sd{margin:0;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.hsh64-card{border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-l2);overflow:hidden}
.hsh64-row{display:flex;align-items:flex-start;gap:16px;padding:16px 18px;border-bottom:1px solid var(--dsw-alias-border-l2);transition:background .15s}.hsh64-row{padding:15px 18px}.hsh64-rowmain{flex:1 1 auto}.hsh64-ctl{min-width:0}.hsh64-status{display:inline-block;width:52px;text-align:left;white-space:nowrap;overflow:hidden}.hsh64-row[data-danger="1"]:hover{background:rgba(229,72,77,.06)}.hsh64-row[data-danger="1"] .hsh64-k{color:#e5484d}.hsh64-grp{display:flex;align-items:center;gap:8px;padding:13px 18px 9px;background:var(--dsw-alias-bg-l1);border-bottom:1px solid var(--dsw-alias-border-l2)}.hsh64-grp b{font-size:11.5px;font-weight:750;letter-spacing:.5px;text-transform:uppercase;color:var(--dsw-alias-label-tertiary)}.hsh64-grp span{font-size:11.5px;color:var(--dsw-alias-label-tertiary);opacity:.85}.hsh64-grp i{width:3px;height:13px;border-radius:2px;background:#4d6bfe;flex:none}.hsh64-text{max-width:280px}.hsh64-diag-wrap{padding:0}.hsh64-diag{display:none;white-space:pre-wrap}.hsh64-diag[data-open="1"]{display:block}.hsh64-toggle{display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:11.5px;color:var(--dsw-alias-label-tertiary);padding:10px 18px;background:transparent;border:none;border-top:1px dashed var(--dsw-alias-border-l2);width:100%;text-align:left;font-family:inherit}.hsh64-toggle:hover{color:var(--dsw-alias-label-primary)}.hsh64-toggle::before{content:"\u2192";font-size:10px;transition:transform .15s}.hsh64-toggle[data-open="1"]::before{transform:rotate(90deg)}
.hsh64-row:last-child{border-bottom:none}
.hsh64-row:hover{background:var(--dsw-alias-bg-l1)}
.hsh64-rowmain{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.hsh64-k{font-size:13.5px;font-weight:650}
.hsh64-h{font-size:12px;color:var(--dsw-alias-label-tertiary);line-height:1.6}
.hsh64-ctl{flex-shrink:0;display:flex;align-items:center;gap:10px;padding-top:2px}
.hsh64-seg{display:inline-flex;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-l1);padding:2px;gap:2px}
.hsh64-seg button{cursor:pointer;border:none;background:transparent;padding:6px 13px;border-radius:8px;font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-tertiary);font-family:inherit;transition:all .14s}
.hsh64-seg button:hover{color:var(--dsw-alias-label-primary)}
.hsh64-seg button[data-on="1"]{background:#4d6bfe;color:#fff;box-shadow:0 2px 8px rgba(77,107,254,.32)}
.hsh64-switch{position:relative;width:46px;height:26px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-l1);cursor:pointer;transition:all .18s;flex-shrink:0;padding:0}
.hsh64-switch::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:var(--dsw-alias-label-tertiary);transition:all .18s}
.hsh64-switch[data-on="1"]{background:#4d6bfe;border-color:transparent}
.hsh64-switch[data-on="1"]::after{left:23px;background:#fff}
.hsh64-num{width:70px;padding:7px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;font-family:ui-monospace,monospace;font-size:13px;text-align:center;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-l1);outline:none;transition:border-color .15s}
.hsh64-num:focus{border-color:#4d6bfe;box-shadow:0 0 0 3px rgba(77,107,254,.14)}
.hsh64-status{font-size:11.5px;color:var(--dsw-alias-label-tertiary);min-width:52px}
.hsh64-status[data-ok="1"]{color:#12a150}
.hsh64-status[data-err="1"]{color:#e5484d}
.hsh64-acts{display:flex;gap:10px;flex-wrap:wrap;padding:16px 18px}
.hsh64-btn{display:inline-flex;align-items:center;gap:7px;cursor:pointer;padding:9px 15px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);font-size:12.5px;font-weight:650;background:var(--dsw-alias-bg-l1);color:var(--dsw-alias-label-primary);font-family:inherit;transition:all .14s}
.hsh64-btn:hover{border-color:#4d6bfe;color:#4d6bfe;transform:translateY(-1px)}
.hsh64-btn:active{transform:translateY(0)}
.hsh64-btn[data-danger="1"]:hover{border-color:#e5484d;color:#e5484d}
.hsh64-toast{padding:0 18px 16px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.hsh64-toast[data-ok="1"]{color:#12a150}
.hsh64-toast[data-err="1"]{color:#e5484d}
.hsh64-steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px}
.hsh64-step{border:1px solid var(--dsw-alias-border-l2);border-radius:13px;padding:15px 16px;background:var(--dsw-alias-bg-l2);display:flex;flex-direction:column;gap:7px}
.hsh64-stepn{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:700;color:#4d6bfe}
.hsh64-stepc{display:flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;background:rgba(77,107,254,.14);font-size:11.5px}
.hsh64-stept{font-size:13px;font-weight:650}
.hsh64-stepd{font-size:11.5px;color:var(--dsw-alias-label-tertiary);line-height:1.65}
.hsh64-tools{display:grid;grid-template-columns:repeat(auto-fill,minmax(255px,1fr));gap:10px}
.hsh64-tool{display:flex;gap:10px;padding:13px 14px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-l1);transition:all .14s}
.hsh64-tool:hover{border-color:rgba(77,107,254,.5);transform:translateY(-1px)}
.hsh64-ti{color:#4d6bfe;padding-top:1px}
.hsh64-tn{font-size:12.5px;font-weight:650}
.hsh64-td{font-size:11.5px;color:var(--dsw-alias-label-tertiary);line-height:1.6;margin-top:2px}
.hsh64-ws{display:flex;align-items:baseline;gap:8px;padding:12px 18px 6px;background:var(--dsw-alias-bg-l1);border-bottom:1px solid var(--dsw-alias-border-l2)}
.hsh64-wsn{font-size:12.5px;font-weight:700}
.hsh64-wsp{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hsh64-text{width:100%;max-width:420px;padding:7px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;font-family:ui-monospace,monospace;font-size:12px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-l1);outline:none;transition:border-color .15s}
.hsh64-text:focus{border-color:#4d6bfe;box-shadow:0 0 0 3px rgba(77,107,254,.14)}
.hsh64-modes{display:flex;flex-direction:column;gap:6px;padding:4px 18px 14px}
.hsh64-mode{display:flex;gap:10px;align-items:flex-start;font-size:12px;line-height:1.65}
.hsh64-modeb{flex-shrink:0;min-width:74px;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700;text-align:center;border:1px solid var(--dsw-alias-border-l2)}
.hsh64-modeb[data-on="1"]{background:#4d6bfe;color:#fff;border-color:transparent}
.hsh64-moded{color:var(--dsw-alias-label-tertiary)}
.hsh64-warn{margin:0;padding:10px 16px;font-size:12px;line-height:1.65;color:#c2410c;background:rgba(234,88,12,.08);border-top:1px solid rgba(234,88,12,.25)}
.hsh64-empty{padding:18px;font-size:12.5px;color:var(--dsw-alias-label-tertiary);text-align:center}
.hsh64-foot{font-size:11.5px;color:var(--dsw-alias-label-tertiary);text-align:center;line-height:1.7;padding-top:4px}
.hsh64-adv{margin-top:2px}
.hsh64-adv summary{cursor:pointer;font-size:12px;color:var(--dsw-alias-label-tertiary);padding:8px 2px;list-style:none;display:flex;align-items:center;gap:6px}
.hsh64-adv summary::-webkit-details-marker{display:none}
.hsh64-adv summary:hover{color:var(--dsw-alias-label-primary)}
.hsh64-diag{font-family:ui-monospace,monospace;font-size:11px;color:var(--dsw-alias-label-tertiary);padding:10px 18px;border-top:1px dashed var(--dsw-alias-border-l2);word-break:break-all;line-height:1.6}
`
function injectCss(){if(CSS_DONE||typeof document===`undefined`)return;CSS_DONE=true;try{const st=document.createElement(`style`);st.setAttribute(`data-hsh64`,`1`);st.textContent=CSS;document.head.appendChild(st)}catch(e){}}

/* ---------------- 小组件 ---------------- */
function Pill(k,v,opts){const o=opts||{};return h(`span`,{className:`hsh64-pill`,key:k},[o.dot?h(`span`,{key:`d`,className:`hsh64-dot`}):null,h(`span`,{key:`k`},k+` `),h(`b`,{key:`v`},v)])}
function Grp(title,note){return h(`div`,{className:`hsh64-grp`,key:`grp-`+title},[h(`i`,{key:`i`}),h(`b`,{key:`b`},title),note?h(`span`,{key:`s`},note):null])}
function Row(props){return h(`div`,{className:`hsh64-row`,'data-danger':props.danger?`1`:`0`},[
  h(`div`,{className:`hsh64-rowmain`,key:`m`},[h(`div`,{className:`hsh64-k`,key:`k`},props.label),props.hint?h(`div`,{className:`hsh64-h`,key:`h`},props.hint):null]),
  h(`div`,{className:`hsh64-ctl`,key:`c`},props.ctl),
])}
function Seg(options,value,onPick){return h(`div`,{className:`hsh64-seg`},options.map(o=>h(`button`,{key:String(o[0]),'data-on':value===o[0]?`1`:`0`,type:`button`,onClick:()=>onPick(o[0])},o[1])))}
function Switch(on,onToggle){return h(`button`,{className:`hsh64-switch`,'data-on':on?`1`:`0`,type:`button`,'aria-pressed':on?`true`:`false`,onClick:()=>onToggle(!on)})}
function TextInput(value,onCommit,placeholder){return h(`input`,{className:`hsh64-text`,type:`text`,defaultValue:value||``,placeholder:placeholder||``,onKeyDown:e=>{if(e.key===`Enter`){e.target.blur()}},onBlur:e=>{const v=String(e.target.value||``).trim();if(v!==(value||``))onCommit(v)}})}
function Num(value,props){const p=props||{};return h(`input`,{className:`hsh64-num`,type:`number`,defaultValue:value,min:p.min,max:p.max,onBlur:e=>{const n=Number(e.target.value);if(Number.isFinite(n)&&n>=(p.min||0)&&n<=(p.max||999)&&n!==value)p.onCommit(n)}})}

/* ---------------- 面板 ---------------- */
const MODES=[[`hsh`,`启用`],[`off`,`关闭`]]
const TOOLS=[
  [`hsh_index`,`记录内容`,`把一段长文本存成本地目录，不占对话空间`,I.book],
  [`hsh_search`,`找相关片段`,`只说“哪几句相关”，先不读原文`,I.search],
  [`hsh_locate`,`定位位置`,`在原文里找到这个词出现的位置`,I.pin],
  [`hsh_extract`,`取出原句`,`按你要求的范围把原句取回来`,I.quote],
  [`hsh_stats`,`看占用`,`这段对话的记录占了多少磁盘`,I.chart],
  [`hsh_clear`,`清空记录`,`删掉这段对话的全部记录`,I.trash],
]

function HshPanel(props){
  injectCss()
  const ctx=props&&props.ctx
  const cfg=useCfg(ctx)||{}
  const toastState=react.useState(``);const toast=toastState[0];const setToast=toastState[1]
  const diagOpenState=react.useState(false);const diagOpen=diagOpenState[0];const setDiagOpen=diagOpenState[1]
  const busyState=react.useState(``);const busy=busyState[0];const setBusy=busyState[1]
  const diagState=react.useState(``);const diag=diagState[0];const setDiag=diagState[1]
  const sessState=react.useState(null);const sessions=sessState[0];const setSessions=sessState[1]
  const sessErrState=react.useState(``);const sessErr=sessErrState[0];const setSessErr=sessErrState[1]
  const rowState=react.useState(``);const rowBusy=rowState[0];const setRowBusy=rowState[1]

  /**
   * list() 返回的条目里 title 通常为空，displayTitle 于是退化成项目名。
   * 真实标题由会话投影提供，逐条取一次补上（最多 14 条，并发）。
   */
  function enrichTitles(rows){
    const ns=remoteSession(ctx)
    if(!ns||typeof ns.projections!==`function`)return Promise.resolve(rows)
    const need=rows.filter(r=>!r.title||r.title===baseName(r.cwd))
    if(!need.length)return Promise.resolve(rows)
    return Promise.all(need.map(r=>{
      let call=null
      try{ call=ns.projections({sessionId:r.id},undefined) }catch(e){ return Promise.resolve([r.id,null]) }
      return Promise.resolve(call).then(res=>{
        const v=res&&res.ok?res.value:null
        const vals=v&&(v.values||v.projectionValues)
        const t=vals?(vals.title||vals.displayTitle):null
        return [r.id, typeof t===`string`&&t.trim()?t.trim():null]
      }).catch(()=>[r.id,null])
    })).then(pairs=>{
      const map=new Map(pairs)
      TRACE.titles=`${pairs.filter(p=>p[1]).length}/${pairs.length}`
      return rows.map(r=>{const t=map.get(r.id);return t?{...r,title:t}:r})
    })
  }

  function loadSessions(){
    let thrown=null
    // 优先用客户端 sessionController 快照：它带 displayTitle 与 cwd，能按工作区分组，
    // 而且标题是“持久化标题 → 项目名 → 会话 id”的最终展示名。
    let rich=null
    try{ rich=sessionStore(ctx) }catch(e){ thrown=safeText(e) }
    TRACE.tries=(TRACE.tries||0)+1
    if(rich&&rich.length){
      const rows=rich
        .filter(x=>x&&!x.blank&&x.origin!==`subagent`)
        .map(x=>({
          id:String(x.sessionId||x.id||``),
          title:x.displayTitle||x.title||baseName(x.cwd),
          cwd:x.cwd||``,
          updatedAt:x.updatedAt,
          running:!!x.running,
        }))
        .filter(x=>x.id)
        .sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0))
      TRACE.last={source:`sessionController`,total:rich.length,shown:rows.length,thrown}
      setSessErr(``)
      setSessions(rows.slice(0,14))
      enrichTitles(rows.slice(0,14)).then(fixed=>{setSessions(fixed)}).catch(()=>{})
      return Promise.resolve(true)
    }
    // 退回远程列表（只有 title / updatedAt / cwd，标题常缺失）
    let rs=null
    try{ rs=remoteSession(ctx) }catch(e){ thrown=safeText(e) }
    TRACE.last={source:`remote.session`,rs:rs?`object`:`null`,thrown,
      storeItems:rich?rich.length:`null`}
    if(!rs||typeof rs.list!==`function`){
      setSessions([])
      setSessErr(`会话服务尚未就绪（第 ${TRACE.tries} 次）。`+JSON.stringify(TRACE.last))
      return Promise.resolve(false)
    }
    return Promise.resolve(rs.list({})).then(res=>{
      if(res&&res.ok&&res.value&&Array.isArray(res.value.items)){
        const rows=res.value.items
          .filter(x=>x&&!x.blank&&x.origin!==`subagent`)
          .map(x=>({id:String(x.sessionId||x.id||``),title:x.title||baseName(x.cwd),cwd:x.cwd||``,updatedAt:x.updatedAt,running:!!x.running}))
          .filter(x=>x.id)
        setSessErr(``)
        setSessions(rows.slice(0,14))
        TRACE.last.ok=`items=${rows.length}`
        enrichTitles(rows.slice(0,14)).then(fixed=>{setSessions(fixed)}).catch(()=>{})
        return true
      }
      setSessErr(`list() 返回非预期结构：`+JSON.stringify(res).slice(0,300))
      setSessions([])
      return false
    }).catch(e=>{setSessErr(`读取对话列表失败：`+safeText(e));setSessions([]);return false})
  }
  react.useEffect(()=>{
    // 可选服务注入是异步的：首次渲染时 NS 往往还是空的。
    // 之前只重试一次(900ms)且可能早于注入完成，于是错误信息被永久设上。
    // 改为最多 16 次、每 700ms 一次，拿到列表就停。
    let alive=true
    let timer=null
    let tries=0
    const tick=async()=>{
      if(!alive)return
      const ok=await loadSessions()
      tries++
      if(!alive||ok)return
      if(tries<16)timer=setTimeout(tick,700)
    }
    tick()
    return()=>{alive=false;if(timer)clearTimeout(timer)}
  },[ctx])

  function runOn(sessionId,line,label){
    const cmds=remoteCommands(ctx)
    if(!cmds||typeof cmds.execute!==`function`){say(`命令通道不可用，无法在面板里执行 ${line}`,false);return}
    setRowBusy(sessionId)
    Promise.resolve(cmds.execute(sessionId,line,[])).then(res=>{
      setRowBusy(``)
      if(res&&res.ok!==false){say(`${label}：已在该对话执行 ${line}，结果见该对话的消息流`,true)}
      else{const e=res&&res.error;say(`${label} 失败：`+(e&&(e.message||e.code)||`未知原因`),false)}
    }).catch(e=>{setRowBusy(``);say(`${label} 失败：`+safeText(e),false)})
  }

  react.useEffect(()=>{let alive=true;const rs=remoteSettings(ctx);if(!rs||typeof rs.describe!==`function`){setDiag(`设置服务不可用`);return undefined}
    Promise.resolve(rs.describe()).then(d=>{if(!alive)return;const list=Array.isArray(d)?d:[];const hit=list.find(n=>n&&n.ns===`hsh64`);if(hit)setDiag(`settings.describe() = ${list.length} 个命名空间，hsh64 已就绪，autoGenerate=${hit.autoGenerate}`);else setDiag(`settings.describe() = ${list.length} 个命名空间，未含 hsh64`) }).catch(e=>{if(alive)setDiag(`describe 失败：`+safeText(e))})
    return()=>{alive=false}},[ctx])

  function say(m,ok){try{setToast({m:m,ok:ok})}catch(e){try{setToast(m)}catch(e2){}}}
  function save(field,value){
    setBusy(field)
    const done=(ok,msg)=>{setBusy(``);say(msg,!!ok)}
    const ns=LAST_ID||`hsh64`
    const rs=remoteSettings(ctx)
    if(rs&&typeof rs.mutate===`function`){
      Promise.resolve(rs.mutate(ns,[{op:`set`,path:[field],value:value}],undefined)).then(res=>{
        if(res&&res.ok){const rev=res.value&&res.value.revision;done(true,`已保存`+(rev!==undefined?`（修订 ${rev}）`:``))}
        else{const e=res&&res.error;const parts=[];if(e&&e.code)parts.push(`[`+e.code+`]`);if(e&&e.message)parts.push(String(e.message));done(false,`保存失败：`+(parts.length?parts.join(` `):`原因未知`))}
      }).catch(e=>done(false,`保存失败：`+safeText(e)))
      return
    }
    const f=cfgForm(ctx)
    if(f&&typeof f.set===`function`){Promise.resolve(f.set(field,value)).then(ok=>done(ok,ok?`已保存`:`被拒绝`)).catch(e=>done(false,`保存失败：`+safeText(e)));return}
    setBusy(``);say(`设置服务不可用`,false)
  }
  function copy(text){try{if(navigator&&navigator.clipboard){navigator.clipboard.writeText(text);return true}}catch(e){}return false}
  function cmd(line,tip){const ok=copy(line);say(ok?`已复制「`+line+`」，粘贴到下方输入框回车即可`:`复制失败，请手动输入 `+line,ok)}

  const mode=cfg.mode||`hsh`
  const post=cfg.postproc!==false
  const modeLabel=mode===`hsh`?`插件接管`:`官方接管`
  const toastText=toast&&typeof toast===`object`?toast.m:toast
  const toastOk=toast&&typeof toast===`object`?!!toast.ok:false

  const hero=h(`div`,{className:`hsh64-hero`,key:`hero`},[
    h(`div`,{className:`hsh64-hero-top`,key:`t`},[
      h(`span`,{className:`hsh64-logo`,key:`l`},h(Icon,{size:20})),
      h(`h1`,{className:`hsh64-title`,key:`h`},`上下文管家`),
      h(`span`,{className:`hsh64-tag`,key:`g`},`HSH-64`),
    ]),
    h(`p`,{className:`hsh64-sub`,key:`s`},`长对话聊到后面，前面的内容会被挤掉。这个插件把前文整理成本机的一份「目录」——对话里只留一句提示，需要细节时再按目录把原句找回来。`),
    h(`div`,{className:`hsh64-pills`,key:`p`},[
      Pill(`工作方式`,modeLabel,{dot:true}),
      Pill(`编码引擎`,(cfg.engine||`auto`)===`auto`?`自动`:(cfg.engine===`semantic`?`语义`:`轻量`)),
      Pill(`检索优化`,post?`开`:`关`),
      Pill(`每次候选`,String(cfg.defaultK||10)+` 个`),
    ]),
  ])

  const steps=h(`div`,{className:`hsh64-sec`,key:`how`},[
    h(`div`,{className:`hsh64-sh`,key:`h`},[h(`h2`,{className:`hsh64-st`,key:`t`},`它是怎么省空间的`)]),
    h(`div`,{className:`hsh64-steps`,key:`g`},[
      h(`div`,{className:`hsh64-step`,key:1},[h(`div`,{className:`hsh64-stepn`,key:`n`},[h(`span`,{className:`hsh64-stepc`,key:`c`},`1`),`整理`]),h(`div`,{className:`hsh64-stept`,key:`t`},`把长文拆成词，做成本地目录`),h(`div`,{className:`hsh64-stepd`,key:`d`},`目录存在你的磁盘上，不进对话。`)]),
      h(`div`,{className:`hsh64-step`,key:2},[h(`div`,{className:`hsh64-stepn`,key:`n`},[h(`span`,{className:`hsh64-stepc`,key:`c`},`2`),`查找`]),h(`div`,{className:`hsh64-stept`,key:`t`},`需要时先只看目录里的词`),h(`div`,{className:`hsh64-stepd`,key:`d`},`只回几个候选词，成本很低。`)]),
      h(`div`,{className:`hsh64-step`,key:3},[h(`div`,{className:`hsh64-stepn`,key:`n`},[h(`span`,{className:`hsh64-stepc`,key:`c`},`3`),`取回`]),h(`div`,{className:`hsh64-stept`,key:`t`},`确认后再取原句`),h(`div`,{className:`hsh64-stepd`,key:`d`},`按位置精确切出你要的那几句。`)]),
    ]),
  ])

  const actions=h(`div`,{className:`hsh64-sec`,key:`act`},[
    h(`div`,{className:`hsh64-sh`,key:`h`},[h(`h2`,{className:`hsh64-st`,key:`t`},`常用操作`),h(`p`,{className:`hsh64-sd`,key:`d`},`点一下会把指令复制到剪贴板，粘贴到输入框回车即可执行`)]),
    h(`div`,{className:`hsh64-card`,key:`c`},[
      h(`div`,{className:`hsh64-acts`,key:`a`},[
        h(`button`,{className:`hsh64-btn`,type:`button`,key:1,onClick:()=>cmd(`/hsh-encode`)},[h(I.book,{key:`i`}),`把当前对话整理进目录`]),
        h(`button`,{className:`hsh64-btn`,type:`button`,key:2,onClick:()=>cmd(`/hsh-stats`)},[h(I.chart,{key:`i`}),`看看占了多少空间`]),
        h(`button`,{className:`hsh64-btn`,type:`button`,key:3,onClick:()=>cmd(`/hsh-doctor`)},[h(I.search,{key:`i`}),`检查运行环境`]),
        h(`button`,{className:`hsh64-btn`,type:`button`,key:4,'data-danger':`1`,onClick:()=>cmd(`/hsh-clear`)},[h(I.trash,{key:`i`}),`清空本对话记录`]),
      ]),
      toastText?h(`div`,{className:`hsh64-toast`,'data-ok':toastOk?`1`:`0`,'data-err':toastOk?`0`:`1`,key:`t`},toastText):null,
    ]),
  ])

  // 按工作区(cwd)分组，和左侧栏的结构一致
  const groups=(()=>{
    const list=Array.isArray(sessions)?sessions:[]
    const map=new Map()
    for(const s of list){
      const key=s.cwd||``
      if(!map.has(key))map.set(key,[])
      map.get(key).push(s)
    }
    return [...map.entries()].sort((a,b)=>{
      const ta=Math.max(...a[1].map(x=>x.updatedAt||0))
      const tb=Math.max(...b[1].map(x=>x.updatedAt||0))
      return tb-ta
    })
  })()

  const sessionSec=h(`div`,{className:`hsh64-sec`,key:`sess`},[
    h(`div`,{className:`hsh64-sh`,key:`h`},[h(`h2`,{className:`hsh64-st`,key:`t`},`对话`),h(`p`,{className:`hsh64-sd`,key:`d`},`按工作区分组，选一个对话直接压缩并建索引`)]),
    h(`div`,{className:`hsh64-card`,key:`c`},
      sessions===null
        ? [h(`div`,{className:`hsh64-empty`,key:`e`},`正在读取对话列表…`)]
        : sessions.length===0
          ? [h(`div`,{className:`hsh64-empty`,key:`e`},`没有读到对话列表`+(sessErr?`：`+sessErr:``))]
          : groups.map(([cwd,rows])=>[
              h(`div`,{className:`hsh64-ws`,key:`ws-`+cwd},[
                h(`span`,{className:`hsh64-wsn`,key:`n`},baseName(cwd)),
                h(`span`,{className:`hsh64-wsp`,key:`p`},cwd||`未归属工作区`),
              ]),
              ...rows.map(s=>{
                const busy=rowBusy===s.id
                const meta=[s.running?`运行中`:null,shortTime(s.updatedAt)].filter(Boolean).join(` · `)
                return h(`div`,{className:`hsh64-row`,key:s.id},[
                  h(`div`,{className:`hsh64-rowmain`,key:`m`},[
                    h(`div`,{className:`hsh64-k`,key:`k`},s.title||`未命名对话`),
                    h(`div`,{className:`hsh64-h`,key:`h`},meta||`—`),
                  ]),
                  h(`div`,{className:`hsh64-ctl`,key:`c`},[
                    h(`button`,{className:`hsh64-btn`,type:`button`,key:`b1`,disabled:busy,onClick:()=>runOn(s.id,`/hsh-encode`,`压缩`)},busy?`执行中…`:`压缩并索引`),
                    h(`button`,{className:`hsh64-btn`,type:`button`,key:`b2`,disabled:busy,onClick:()=>runOn(s.id,`/hsh-stats`,`查占用`)},`查占用`),
                  ]),
                ])
              }),
            ])
    ),
  ])

  const S = (f) => (busy === f ? h(`span`, { key: `b${f}`, className: `hsh64-status` }, `保存中`) : null)

  const settingsRows = [
    // —— 一、插件行为：最常改的一项放最前，关闭单独标注危险
    Grp(`插件行为`, `接管压缩还是交回官方`),
    Row({
      label: `本插件`,
      hint: `开启 = 完全接管压缩并建索引；关闭 = 交回官方压缩。切换即刻生效，已达阈值会立刻压缩一次以避免超限`,
      ctl: [Seg(MODES, mode, (v) => save(`mode`, v)), S(`mode`)],
    }),
    h(`div`, { className: `hsh64-modes`, key: `modes` }, [
      h(`div`, { className: `hsh64-mode`, key: `on` }, [
        h(`span`, { className: `hsh64-modeb`, 'data-on': mode === `hsh` ? `1` : `0`, key: `b` }, `启用`),
        h(`span`, { className: `hsh64-moded`, key: `d` }, `本插件完全接管上下文压缩：压缩后把这段原文编码进本机索引，之后可以用检索工具把原句找回来。`),
      ]),
      h(`div`, { className: `hsh64-mode`, key: `off` }, [
        h(`span`, { className: `hsh64-modeb`, 'data-on': mode !== `hsh` ? `1` : `0`, key: `b` }, `关闭`),
        h(`span`, { className: `hsh64-moded`, key: `d` }, `交回官方压缩逻辑（官方算法、官方阈值），本插件不再建索引。`),
      ]),
    ]),

    // —— 二、编码引擎
    Grp(`编码引擎`, `决定「相近」判断的准确度`),
    Row({
      label: `引擎`,
      hint: `自动 = 装了语义模型就用语义，否则用轻量模式（零依赖，立刻可用）。语义能认同义词，但更吃资源`,
      ctl: [Seg([[`auto`, `自动`], [`semantic`, `语义`], [`lexical`, `轻量`]], cfg.engine || `auto`, (v) => save(`engine`, v)), S(`engine`)],
    }),

    // —— 三、检索质量
    Grp(`检索质量`, `结果找得准不准、找得全不全`),
    Row({
      label: `检索优化`,
      hint: post ? `开启：找得更准，但整理时多花几秒` : `关闭：整理更快，但相关片段可能找不全`,
      ctl: [Switch(post, (v) => save(`postproc`, v)), S(`postproc`)],
    }),
    Row({
      label: `返回候选数`,
      hint: `太少可能找不全，太多会占用对话空间。推荐 10 个`,
      ctl: [Num(cfg.defaultK || 10, { min: 1, max: 50, onCommit: (n) => save(`defaultK`, n) }), S(`defaultK`)],
    }),

    // —— 四、精排：三件事放一起，模型目录只在开启时才展开
    Grp(`精排`, `用专门的打分模型重排候选，比只看指纹更准`),
    Row({
      label: `精排`,
      hint: `开启后对「你的查询 × 原文片段」重新排序，更准但会慢一些`,
      ctl: [Switch(cfg.rerank === true, (v) => save(`rerank`, v)), S(`rerank`)],
    }),
    cfg.rerank === true
      ? Row({
          label: `精排模型目录`,
          hint: `填 CrossEncoder 模型文件夹的完整路径（内含 config.json 与权重）。留空则不生效`,
          ctl: [TextInput(cfg.rerankModel || ``, (v) => save(`rerankModel`, v), `例如 F:\\hsh64_models\\bge-reranker-v2-m3`), S(`rerankModel`)],
        })
      : null,
    cfg.rerank === true
      ? Row({
          label: `精排后保留条数`,
          hint: `精排会把候选重排，这里决定最终留下多少条`,
          ctl: [Num(cfg.rerankTopM || 5, { min: 1, max: 30, onCommit: (n) => save(`rerankTopM`, n) }), S(`rerankTopM`)],
        })
      : null,
    cfg.rerank === true && !String(cfg.rerankModel || ``).trim()
      ? h(`div`, { className: `hsh64-warn`, key: `rw` }, `已开启精排，但还没填模型目录：检索会退回为仅按指纹排序。本机没有内置精排模型，请先下载一个 CrossEncoder 模型（如 BAAI/bge-reranker-base 或 v2-m3），把它的文件夹路径填到上面。`)
      : null,
  ].filter(Boolean)

  const settings=h(`div`,{className:`hsh64-sec`,key:`set`},[
    h(`div`,{className:`hsh64-sh`,key:`h`},[h(`h2`,{className:`hsh64-st`,key:`t`},`设置`),h(`p`,{className:`hsh64-sd`,key:`d`},`改完立即生效，不需要重启`)]),
    h(`div`,{className:`hsh64-card`,key:`c`},settingsRows),
  ])

  const adv=h(`details`,{className:`hsh64-adv`,key:`adv`},[
    h(`summary`,{key:`s`},`高级设置（一般不用动）`),
    h(`div`,{className:`hsh64-card`,key:`c`,style:{marginTop:`8px`}},[
      Row({label:`检索随机程度`,hint:`每次比对时随机取几位指纹。数值越小越随机，命中更依赖多次查询；40 是默认值`,ctl:[
        Num(cfg.sampleBits||40,{min:8,max:52,onCommit:n=>save(`sampleBits`,n)}),
        busy===`sampleBits`?h(`span`,{key:`b`,className:`hsh64-status`},`保存中`):null,
      ]}),
      Row({label:`语义模型目录`,hint:`把词和句子变成向量的模型，决定“相近”判断准不准。留空会自动扫描 F:\\hsh64_models、~/.dsh/hsh64/models、HuggingFace 缓存，并选用体积最大的可用模型；也可以填一个完整目录。改动后需重载插件生效`,ctl:[
        TextInput(cfg.embedModelPath||``,v=>save(`embedModelPath`,v),`留空 = 自动发现`),
        busy===`embedModelPath`?h(`span`,{key:`b`,className:`hsh64-status`},`保存中`):null,
      ]}),
      Row({label:`目录位置`,hint:`相对工作区，这些文件不会进对话`,ctl:h(`span`,{style:{fontFamily:`ui-monospace,monospace`,fontSize:`12px`,color:`var(--dsw-alias-label-tertiary)`},key:`v`},cfg.indexDir||`.hsh`)}),
      h(`div`,{className:`hsh64-diag-wrap`,key:`dgw`},[
        h(`button`,{className:`hsh64-toggle`,type:`button`,key:`tg`,'data-open':diagOpen?`1`:`0`,onClick:()=>setDiagOpen(!diagOpen)},`诊断信息`),
        diagOpen?h(`div`,{className:`hsh64-diag`,'data-open':`1`,key:`dg`},`远程注入：\n`+(NS.errors.length?NS.errors.join(`\n`):`（无回调记录）`)+`\n\nremote 探测：\n`+JSON.stringify(probeRemote(ctx),null,2)+(diag?`\n\n`+diag:``)):null,
      ]),
    ]),
  ])

  const tools=h(`div`,{className:`hsh64-sec`,key:`tools`},[
    h(`div`,{className:`hsh64-sh`,key:`h`},[h(`h2`,{className:`hsh64-st`,key:`t`},`它能做什么`),h(`p`,{className:`hsh64-sd`,key:`d`},`这些是助手可以调用的能力，你也可以直接用上面的话让它去做`)]),
    h(`div`,{className:`hsh64-tools`,key:`g`},TOOLS.map(t=>h(`div`,{className:`hsh64-tool`,key:t[0]},[
      h(`span`,{className:`hsh64-ti`,key:`i`},h(t[3],{size:17})),
      h(`div`,{key:`b`},[h(`div`,{className:`hsh64-tn`,key:`n`},t[1]),h(`div`,{className:`hsh64-td`,key:`d`},t[2])]),
    ]))),
  ])

  const foot=h(`div`,{className:`hsh64-foot`,key:`f`},`目录与编码器缓存都保存在本机，不会上传。关闭插件时会把压缩交回官方，并立即按官方阈值检查一次，避免上下文超限。`)

  return h(`div`,{className:`hsh64-root`},[hero,steps,actions,sessionSec,settings,adv,tools,foot])
}

function apply(ctx){
  try{if(typeof document!==`undefined`&&document.body){const old=document.getElementById(`hsh64-diag`);if(old&&old.parentNode)old.parentNode.removeChild(old)}}catch(e){}
  // 用可选服务注入拿远程命名空间：服务不存在时回调永不执行，插件照常运行。
  // 直接 ctx.get('remote').session 在未声明 remote.session 时拿不到（服务门禁）。
  const probe=(name,store)=>{
    try{
      if(!ctx||typeof ctx.inject!==`function`){NS.errors.push(`${name}: ctx.inject 不存在`);return}
      ctx.inject([name],(child)=>{
        try{const got=child.get(name);if(got){store(got);NS.errors.push(`${name}: ok`) }else NS.errors.push(`${name}: 注入成功但 get 为空`)}
        catch(e){NS.errors.push(`${name}: 注入回调取服务失败 ${e.message}`)}
      })
    }catch(e){NS.errors.push(`${name}: inject 抛错 ${e.message}`)}
  }
  probe(`remote.session`,(v)=>{NS.session=v})
  probe(`remote.commands`,(v)=>{NS.commands=v})
  probe(`remote.settings`,(v)=>{NS.settings=v})
  ctx.slots.inject(`sidebar.panellist`,()=>ctx.slots.register({name:`sidebar.panellist`,id:`hsh64`,order:40,label:`上下文管家`},Icon))
  ctx.slots.inject(`main`,()=>ctx.slots.register({name:`main`,key:`hsh64`},props=>h(HshPanel,{ctx:ctx,...(props||{})})))
}

exports.apply=apply
exports.inject=['slots','remote','remote.settings']
return module.exports}});
