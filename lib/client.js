window.__ModuleLoader__.load({id:`dsh-hsh64`,factory:require=>{var module={exports:{}};var exports=module.exports;Object.defineProperty(exports,Symbol.toStringTag,{value:`Module`});const react=require("react");const h=react.createElement;const NS=`dsh-hsh64`;const PKG=`dsh-hsh64`;

// ---- 自诊断：右下角绿框（定位期用，确认后移除）
const DIAG=[]
function diag(t){try{DIAG.push(t);if(typeof document===`undefined`||!document.body)return;let el=document.getElementById(`hsh64-diag`);if(!el){el=document.createElement(`div`);el.id=`hsh64-diag`;el.style.cssText=[`position:fixed`,`right:14px`,`bottom:74px`,`z-index:2147483647`,`background:#0b8`,`color:#fff`,`font:12px/1.5 ui-monospace,monospace`,`padding:8px 10px`,`border-radius:8px`,`max-width:520px`,`white-space:pre-wrap`,`box-shadow:0 4px 16px rgba(0,0,0,.35)`].join(`;`);document.body.appendChild(el)}el.textContent=DIAG.join(`\n`)}catch(e){}}

diag(`hsh64: client bundle 已执行`)

function cfgService(ctx){try{return ctx&&typeof ctx.get===`function`?ctx.get(`configForms`):null}catch(e){return null}}
function readCfg(ctx){try{const svc=cfgService(ctx);if(!svc||typeof svc.get!==`function`)return null;const st=svc.get(PKG);if(!st)return null;const v=typeof st.getSnapshot===`function`?st.getSnapshot():st;return v&&typeof v===`object`?v:null}catch(e){return null}}

function useCfg(ctx){const[cfg,set]=react.useState(()=>readCfg(ctx));react.useEffect(()=>{if(!ctx)return undefined;let d=null;try{const svc=cfgService(ctx);const st=svc&&typeof svc.get===`function`?svc.get(PKG):null;if(st&&typeof st.subscribe===`function`)d=st.subscribe(()=>set(readCfg(ctx)))}catch(e){}if(!d){const id=setTimeout(()=>set(readCfg(ctx)),300);d=()=>clearTimeout(id)}return()=>{try{d()}catch(e){}}},[ctx]);return cfg}

function Icon(props){const s=props&&typeof props.size===`number`?props.size:18;return h(`svg`,{width:s,height:s,viewBox:`0 0 24 24`,fill:`none`,stroke:`currentColor`,strokeWidth:1.8,strokeLinecap:`round`,strokeLinejoin:`round`},h(`rect`,{x:3,y:4,width:18,height:5,rx:1.6}),h(`rect`,{x:3,y:12,width:8,height:8,rx:1.6}),h(`rect`,{x:14,y:12,width:7,height:8,rx:1.6}))}

const TOOLS=[[`hsh_index`,`把一段文本编码进本地索引（码绝不进上下文）`],[`hsh_search`,`语义检索，只返回候选词与汉明距离`],[`hsh_locate`,`用该词的确切指纹定位全部出现位置`],[`hsh_extract`,`按模型指定的规则截取原文`],[`hsh_clear`,`清空本会话索引`],[`hsh_stats`,`查看段数、词数、磁盘占用`]];

const S={page:{maxWidth:820,padding:`24px 28px`,display:`flex`,flexDirection:`column`,gap:18,color:`var(--dsw-alias-label-primary)`},h1:{margin:0,fontSize:22,fontWeight:700},lead:{margin:`6px 0 0`,fontSize:13,color:`var(--dsw-alias-label-tertiary)`,lineHeight:1.75},chips:{display:`flex`,gap:8,flexWrap:`wrap`},chip:{padding:`4px 10px`,borderRadius:999,fontSize:12,background:`var(--dsw-alias-bg-l2)`,border:`1px solid var(--dsw-alias-border-l2)`},h2:{margin:`0 0 6px`,fontSize:15,fontWeight:700},row:{display:`flex`,gap:12,padding:`10px 0`,borderBottom:`1px solid var(--dsw-alias-border-l2)`},rl:{width:170,flexShrink:0,color:`var(--dsw-alias-label-tertiary)`,fontSize:13},rv:{flex:1,minWidth:0,fontSize:13,fontWeight:600,wordBreak:`break-all`},rh:{fontSize:12,color:`var(--dsw-alias-label-tertiary)`,marginTop:2,fontWeight:400},grid:{display:`grid`,gridTemplateColumns:`repeat(auto-fill,minmax(340px,1fr))`,gap:8},card:{padding:`10px 12px`,borderRadius:10,border:`1px solid var(--dsw-alias-border-l2)`,background:`var(--dsw-alias-bg-l2)`},mono:{fontFamily:`ui-monospace,SFMono-Regular,monospace`,fontSize:12,fontWeight:700},cardd:{fontSize:12,color:`var(--dsw-alias-label-tertiary)`,marginTop:3,lineHeight:1.6},note:{margin:0,fontSize:12,color:`var(--dsw-alias-label-tertiary)`,lineHeight:1.75}};

function Row(p){return h(`div`,{style:S.row},h(`div`,{style:S.rl},p.label),h(`div`,{style:S.rv},p.value,p.hint?h(`div`,{style:S.rh},p.hint):null))}

function HshPanel(props){const cfg=useCfg(props&&props.ctx)||{};const mode=cfg.mode||`hsh`;const modeText=mode===`hsh`?`编码并建索引（推荐）`:mode===`summary`?`仅官方摘要（不建索引）`:`不挂载压缩后端`;const post=cfg.postproc===false?`关闭`:`开启`;
return h(`div`,{style:S.page},
h(`div`,null,h(`h1`,{style:S.h1},`HSH-64 上下文中枢`),h(`p`,{style:S.lead},`把溢出的上下文编码成本地 64 位码索引。码只留在磁盘上，上下文里只放一句指针 —— 实测一段 1.5 KB 中文编码后是 2.5 KB，进上下文会膨胀 1.63 倍。`)),
h(`div`,{style:S.chips},h(`span`,{style:S.chip},`模式：`+modeText),h(`span`,{style:S.chip},`后处理：`+post),h(`span`,{style:S.chip},`采样位宽：`+(cfg.sampleBits||40)+`/52`)),
h(`div`,null,h(`h2`,{style:S.h2},`当前配置`),cfg&&Object.keys(cfg).length?null:h(`p`,{style:S.note},`（配置服务尚未就绪，以下为默认值）`),
h(Row,{label:`压缩模式`,value:modeText,hint:`hsh 会同时建索引；summary 只做官方摘要`}),
h(Row,{label:`嵌入模型`,value:cfg.embedModel||`bge-large-zh-v1.5`,hint:`需本机存在完整权重目录`}),
h(Row,{label:`索引目录`,value:cfg.indexDir||`.hsh`,hint:`相对宿主工作目录`}),
h(Row,{label:`段内后处理`,value:String(cfg.postproc!==false),hint:`教师 top-`+(cfg.postprocPosK||10)+` → 贪心翻转 `+(cfg.postprocIters||10)+` 轮；召回 0.35 → 0.80`}),
h(Row,{label:`检索默认参数`,value:`n=`+(cfg.defaultN||3)+`  k=`+(cfg.defaultK||10),hint:`n 次随机码位采样 + 多个查询变体取并集`}),
h(Row,{label:`词表`,value:cfg.vocabPath||`（未设置）`,hint:cfg.codecPath?`编码器缓存：`+cfg.codecPath:`编码器缓存：~/.dsh/hsh64/codec.npz`}),
h(Row,{label:`Python 解释器`,value:cfg.pythonPath||`自动探测`,hint:`探测顺序：配置 → DSH_HSH64_PYTHON → PYTHON → python → python3 → py`})),
h(`div`,null,h(`h2`,{style:S.h2},`六个工具`),h(`div`,{style:S.grid},TOOLS.map(t=>h(`div`,{key:t[0],style:S.card},h(`div`,{style:S.mono},t[0]),h(`div`,{style:S.cardd},t[1]))))),
h(`p`,{style:S.note},`本页只读。改配置请到「插件 → dsh-hsh64」的配置表单，改完需重载插件生效。日常不必敲斜杠命令 —— 编码、查看、清除都可直接让模型调用上面的工具。`),
h(`p`,{style:S.note},`工作流：hsh_search 只回词（便宜）→ hsh_locate 拿确切词定位字符偏移 → hsh_extract 由模型自定规则截取原文（默认在「。」处截断，不把「？」「！」当句末）。`))}

function apply(ctx){
  try{
    diag(`apply 已调用`)
    if(!ctx||!ctx.slots){diag(`❌ ctx.slots 不存在`);return}
    diag(`ctx.slots 存在`)
    ctx.slots.inject(`sidebar.panellist`,()=>{diag(`注册 sidebar.panellist`);return ctx.slots.register({name:`sidebar.panellist`,id:`hsh64`,order:40,label:`上下文中枢 (HSH-64)`},Icon)})
    diag(`sidebar.panellist 注入已提交`)
    ctx.slots.inject(`main`,()=>{diag(`注册 main`);return ctx.slots.register({name:`main`,key:`hsh64`},props=>h(HshPanel,{ctx:ctx,...(props||{})}))})
    diag(`main 注入已提交`)
    diag(`✅ 完成`)
  }catch(e){diag(`❌ 异常: `+(e&&e.message||String(e)))}
}

exports.apply=apply
exports.inject=['slots']
diag(`模块导出就绪`)
return module.exports}});
