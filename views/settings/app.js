
const $=s=>document.querySelector(s);
const paths={
 rule:'M6 4h2m8 0h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M8 2h8v5H8zM8 12h8m-8 5h5',
 download:'M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
 eye:'M2 12q10-16 20 0-10 16-20 0Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
 shield:'M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM8.5 11.5l2.5 2.5 4.5-5',
 layers:'m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
 server:'M5 4h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM5 13h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2ZM7 7.5h.1M7 16.5h.1',
 spark:'M10 3c1 6 2 8 8 9-6 1-7 3-8 9-1-6-2-8-8-9 6-1 7-3 8-9ZM19 2v6M16 5h6',
 logo:'M2 11v2M6 7v10M10 3v18M14 8v8M18 5v14M22 10v4',
 headphones:'M3 14v-2a9 9 0 0 1 18 0v2M3 14a2 2 0 0 1 2-2h2a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H6a3 3 0 0 1-3-3zM21 14a2 2 0 0 0-2-2h-2a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h1a3 3 0 0 0 3-3z',
 save:'M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM7 3v6h9V3M7 21v-8h10v8',
 plus:'M12 5v14M5 12h14',down:'m6 9 6 6 6-6',up:'m6 15 6-6 6 6',
 x:'M6 6l12 12M18 6 6 18',question:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9 9a3 3 0 1 1 4.6 2.5c-1.4.8-1.6 1.2-1.6 2.5M12 17h.01',
 pen:'m15 5 4 4M4 20l4.5-1L21 6.5 17.5 3 5 15.5Z',
 stop:'M6 6h12v12H6z',
 user:'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4.5 21v-2a5 5 0 0 1 5-5h5a5 5 0 0 1 5 5v2',
 chat:'M21 13a5 5 0 0 1-5 5h-5l-6 3v-4a5 5 0 0 1-2-4V9a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5ZM8 11h.1M12 11h.1M16 11h.1',
 wave:'M3 10v4M7.5 6v12M12 3v18M16.5 8v8M21 10v4',
 wave2:'M3 10v4M7.5 8v8M12 5v14M16.5 3v18M21 9v6',
 wave3:'M3 9v6M7.5 4v16M12 8v8M16.5 6v12M21 10v4',
 sliders:'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M11 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM17 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM11 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
 play:'M7 4v16l12-8Z',copy:'M10 9h9q2 0 2 2v9q0 1-2 1h-9q-1 0-1-1V11q0-2 1-2ZM5 15H4q-1 0-1-2V5q0-2 2-2h8q2 0 2 2v1',
 bin:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
 check:'m4 12 5 5L20 6',right:'m9 6 6 6-6 6',left:'m15 18-6-6 6-6',
 more:'M5 12h.1M12 12h.1M19 12h.1'
};
function icon(k){
 const inside=k==='grip'?[6,12,18].map(y=>[9,15].map(x=>`<circle cx="${x}" cy="${y}" r="1.65"/>`).join('')).join(''):`<path d="${paths[k]}" ${k==='more'?'stroke-width="3.5"':''}/>`;
 return `<svg viewBox="0 0 24 24" aria-hidden="true">${inside}</svg>`;
}
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const action=(a,k,title,cls='icon',extra='')=>`<button class="${cls}" data-a="${a}" title="${esc(title)}" aria-label="${esc(title)}" ${extra}>${icon(k)}</button>`;
const help=k=>action('hint','question','查看说明','help',`data-key="${k}"`);
const toggle=(a,on,title,off=false)=>`<button class="switch" role="switch" aria-label="${title}" data-a="${a}" aria-checked="${on}" ${off?'disabled':''}></button>`;
const wave=n=>`<span class="wave" style="--accent:${['#6155ea','#e27a4f','#189c92','#b366bf'][n%4]}">${icon(['wave','wave2','wave3'][n%3])}</span>`;
const select=(label,key,choices,value)=>`<div class="select-wrap"><select aria-label="${label}" data-key="${key}">${choices.map(x=>`<option ${x===value?'selected':''}>${esc(x)}</option>`).join('')}</select>${icon('down')}</div>`;
const bridge=window.AstrBotPluginView;
async function bounded(task,ms=20000){
 let id;
 try{return await Promise.race([task,new Promise((_,reject)=>{
  id=setTimeout(()=>reject(Error('等待超时，请重试')),ms);
 })])}finally{clearTimeout(id)}
}
function sharedModel(v){
 const host=providerFor(v);
 return modelFor(v)?.model||state.hostModels.get(v.tts_provider_id)||v.model_id||
  Object.values(CTTS_PRESETS).find(o=>o.protocol===host?.protocol)?.model||'';
}
const outputs={'文字在前':'text_then_voice','语音在前':'voice_then_text','仅发语音':'voice_only'};
const languages=['跟随正文','中文','日语','英语','韩语','粤语'];
const fresh=()=>({voice_language:'中文',output_mode:'text_then_voice',speak_tendency:50,
 enable_smart_judge:true,enable_custom_judge:false,custom_judge_rules:'',enable_advanced_tts:true,single_round_tool:true,
 advanced:{max_voice_length:200,group_cooldown:0,enable_text_clean:true,custom_clean_rules:'',
 skip_code_and_url:true,skip_regex_rules:'',custom_prompt_template:''}});
let state,next,timer,people,labels,keys,details,baseline,saving=false;
const targetIcon=n=>n<people?'user':'chat';
const uid=()=>Array.from(crypto.getRandomValues(new Uint8Array(12)),b=>b.toString(16).padStart(2,'0')).join('');
const missingFields=p=>[
 !p.targets.length&&'目标',
 !p.muted&&!state.voices[p.voice]&&'声音',
 !p.muted&&state.voices[p.voice]&&!controlsFor(state.voices[p.voice])&&'供应商',
 !p.muted&&!ruleFor(p)&&'规则'
].filter(Boolean);
const defaultId=()=>state.rules.some(r=>r.id==='default')?'default':'';
const modelFor=v=>state.models.find(m=>m.id===v?.active_custom_tts_id);
const providerFor=v=>v?.tts_provider_id?state.providers.find(p=>p.id===v.tts_provider_id):null;
const controlsFor=v=>modelFor(v)||(providerFor(v)?.protocol?providerFor(v):null);
const voiceDefaults=m=>({voice_id:m.voice_id||'',speed:Math.max(m.protocol==='minimax' ? .5 : .25,m.speed??1),volume:m.volume??0});
function syncModels(){
 for(const m of state.models){
  if(state.voices.some(v=>v.active_custom_tts_id===m.id)){
   delete m.voice_id;delete m.speed;delete m.volume;
  }
 }
 for(const v of state.voices)v.model=v.active_custom_tts_id?(modelFor(v)?.name||'模型已失效'):(providerFor(v)?.id||'请选择供应商');
}
function normalizeTendency(value){
 if(value==null||value===''||!Number.isFinite(Number(value)))return 50;
 // Match the server's nearest tier, including ties to the even index.
 const scaled=Math.max(0,Math.min(100,Number(value)))/25;
 const lower=Math.floor(scaled);
 return 25*(scaled-lower===.5&&lower%2===0?lower:Math.round(scaled));
}
function makePlan(row,id){
 const s=row.settings;
 const targets=[...row.personas.map(k=>keys.indexOf(k)),...row.sessions.map(k=>keys.indexOf(k,people+1))];
 if(row.all_sessions)targets.push(people);
 return {id,name:row.name,ruleId:row.rule_id??defaultId(),settings:s,voice:state.voices.findIndex(v=>v.id===row.preset_id),
 targets,enabled:row.enabled,muted:row.muted,lang:s.voice_language,advanced:s.enable_advanced_tts!==false,
 smart:s.enable_smart_judge!==false,tendency:normalizeTendency(s.speak_tendency),
 out:Object.keys(outputs).find(k=>outputs[k]===s.output_mode),limit:s.advanced.max_voice_length,cooldown:s.advanced.group_cooldown};
}
function loadData(data){
 const cfg=data.config,r=data.routing;
 if(!r?.rule_template||!data.preview_samples?.['日语'])throw Error('请重载插件并刷新页面');
 const known=data.personas||['default'];
 keys=Array.from(new Set([...known,...r.voice_plans.flatMap(x=>x.personas)]));
 people=keys.length;
 labels=keys.map(k=>k==='default'?'默认人格':(known.includes(k)?k:k+'（未找到）'));
 details=keys.map(()=> '');
 keys.push('');labels.push('全部会话');details.push('');
 mergeSessions(data.sessions);
 for(const row of r.voice_plans)for(const umo of row.sessions){
  if(!keys.includes(umo,people+1))mergeSessions([{umo}]);
 }
 state={enabled:cfg.enable!==false,white:cfg.enable_whitelist,black:cfg.enable_blacklist,clean:cfg.advanced.auto_clean_cache,
  cfg,hostModels:new Map((cfg.provider_models||[]).map(o=>[o.id,o.model])),providers:data.tts_providers,models:cfg.custom_tts_models,voices:r.voice_presets,
  rules:r.voice_rules,template:r.rule_template,
  samples:data.preview_samples,
  test:{voice:r.voice_presets.length?0:-1,words:data.preview_samples['日语'],language:'日语'}};
 // Resolve every inherited value before removing defaults from shared models.
 for(const v of state.voices){
  const m=modelFor(v);
  if(m&&v.speed==null&&v.volume==null){
   const defaults=voiceDefaults(m);
   Object.assign(v,{...defaults,voice_id:v.voice_id||defaults.voice_id});
  }
 }
 for(const host of state.providers){
  const ids=new Set(state.voices.filter(v=>v.tts_provider_id===host.id).map(sharedModel));
  if(ids.size===1&&!state.hostModels.has(host.id))state.hostModels.set(host.id,[...ids][0]);
 }
 syncModels();
 state.plans=r.voice_plans.map(makePlan);next=state.plans.length;
 openSet.clear();
 if(state.plans.length)openSet.add(state.plans[0].id);
 if(state.plans[0]?.voice>=0)state.test.voice=state.plans[0].voice;
 render(); setupStudio();
 $('#alert').hidden=!data.native_tts_enabled;
 $('#version').textContent='v'+data.version;
 savedSettings=settingsSnapshot();baseline=snapshot();updateSettings();showPage();
}
function payload(){
 return {...state.cfg,enable:state.enabled,enable_whitelist:state.white,enable_blacklist:state.black,
  voice_rules:state.rules,advanced:{...state.cfg.advanced,auto_clean_cache:state.clean},
  persona_config_version:3,persona_voices:[],custom_tts_models:state.models,
  provider_models:Array.from(state.hostModels,([id,model])=>({id,model})),
  voice_presets:state.voices.map(({model,...v})=>{
   if(state.hostModels.has(v.tts_provider_id))delete v.model_id;
   return v;
  }),
  voice_plans:state.plans.map(p=>({
   name:p.name,rule_id:ruleFor(p)?.id||'',enabled:p.enabled,muted:p.muted,preset_id:state.voices[p.voice]?.id||'',
   personas:p.targets.filter(i=>i<people).map(i=>keys[i]),
   sessions:p.targets.filter(i=>i>people).map(i=>keys[i]),all_sessions:p.targets.includes(people),
   settings:{...p.settings,voice_language:p.lang,output_mode:outputs[p.out],enable_smart_judge:p.smart,
    enable_advanced_tts:p.advanced,single_round_tool:true,speak_tendency:p.tendency,
    advanced:{...p.settings.advanced,max_voice_length:p.limit,group_cooldown:p.cooldown}}
  }))};
}
function settingsSnapshot(){
 return {enable_whitelist:state.white,enable_blacklist:state.black,
  whitelist_umos:[...state.cfg.whitelist_umos],blacklist_umos:[...state.cfg.blacklist_umos],
  advanced:{...state.cfg.advanced,auto_clean_cache:state.clean}};
}
function settingsChanged(){
 return JSON.stringify(settingsSnapshot())!==JSON.stringify(savedSettings);
}
function snapshot(settings=savedSettings){
 return JSON.stringify({...payload(),...settings});
}
function dirty(){
 return !!baseline&&(desk?.changed||settingsChanged()||snapshot()!==baseline);
}
function updateSettings(){
 const changed=settingsChanged();
 $('#settingsActions').hidden=!changed;
 $('#save').disabled=!!requestedSettings||savingSettings;
 $('#undo').disabled=$('#save').disabled;
 $('#settingsDot').hidden=!changed;
}
let savedSettings,requestedSettings,savingSettings=false,failed=false,retrySettings=false;
function saveSettings(){
 if(!settingsChanged()||savingSettings||requestedSettings)return;
 failed=false;$('#failure').hidden=true;
 requestedSettings=settingsSnapshot();
 flushChanges();
}
// AstrBot accepts one config document. Serialize writes and exclude unconfirmed
// Settings edits even if the user changes tabs while a request is in flight.
async function flushChanges(){
 if(!baseline)return;
 updateSettings();
 if(saving||failed)return;
 const settings=requestedSettings||savedSettings;
 const snap=snapshot(settings),voiceSaved=pendingVoiceSave;
 if(snap===baseline&&!requestedSettings){pendingVoiceSave=null;return}
 savingSettings=!!requestedSettings;
 requestedSettings=null;
 saving=true;updateSettings();
 $('#sync').textContent='正在保存…';
 try{
  const result=await bounded(bridge.apiPost('config/save',JSON.parse(snap)));
  if(!result?.saved)throw Error('保存失败');
  savedSettings=settings;baseline=snap;
  $('#alert').hidden=!result.native_tts_enabled;
  $('#sync').textContent='已保存';
  if(savingSettings)message('设置已保存');
  if(voiceSaved&&pendingVoiceSave===voiceSaved){pendingVoiceSave=null;if(page==='studio')message('声音已保存')}
 }catch(e){
  failed=true;retrySettings=savingSettings?settings:requestedSettings;requestedSettings=null;
  $('#sync').textContent='保存失败';
  $('#failure').hidden=false;
  $('#failure span').textContent=e.message||'保存失败，修改仍保留在本页';
 }finally{
  saving=false;savingSettings=false;
  updateSettings();
  if(!failed&&(requestedSettings||snapshot()!==baseline))flushChanges();
 }
}
function restoreSettings(){
 state.white=savedSettings.enable_whitelist;
 state.black=savedSettings.enable_blacklist;state.clean=savedSettings.advanced.auto_clean_cache;
 for(const k of ['blacklist_umos','whitelist_umos'])state.cfg[k]=[...savedSettings[k]];
 renderGeneral();updateSettings();
}
const pages={plans:'语音方案',studio:'声音库',general:'设置'};
let page='';
function showPage(){
 const id=location.hash.replace(/^#\/?/,'');
 const nextPage=Object.hasOwn(pages,id)?id:'plans';
 if(page===nextPage)return;
 if(page==='studio'&&dialog.open){
  // Keep supplier dialogs and their captured drafts together on browser Back.
  location.replace('#/studio');
  dismiss();
  return;
 }
 if(page==='studio'&&desk?.changed){
  location.replace('#/studio');
  guardVoice(()=>{location.hash='/'+nextPage});
  return;
 }
 if(page==='studio'){studioAdding=false}
 cancelAnimationFrame(studioScrollRaf);studioScrollY=null;
 if($('#previewSlot'))$('#previewSlot').style.minHeight='';
 desk=null;
 drop(true);endSample();
 if(dialog.open)dialog.close();
 page=nextPage;
 for(const key of Object.keys(pages)){
  $('#'+key).hidden=key!==page;
  const tab=$('[data-page="'+key+'"]');
  if(key===page)tab.setAttribute('aria-current','page');else tab.removeAttribute('aria-current');
 }
 document.title='更好的TTS · '+pages[page];
 if(page==='studio')displayVoice();
 else $('#previewSlot').replaceChildren();
 window.scrollTo(0,0);
 updateBackTop();
}
window.addEventListener('hashchange',()=>{if(baseline)showPage()});
async function init(){
 try{
  if(!bridge)throw Error('请从 AstrBot 侧栏打开设置页');
  await bounded(bridge.ready());
  const data=await bounded(bridge.apiGet('config'));
  loadData(data);
  $('#loading').hidden=true;$('main').hidden=false;
 }catch(e){$('#loading').textContent=e.message||'读取配置失败，请刷新重试'}
}
const info={
 rank:['方案优先级','拖动左侧手柄排序。多个方案同时匹配时，使用最上方已开启的方案。也可以点「···」上移或下移。'],
 targets:['选择目标','人格或会话命中任意一项即可。选「全部会话」可作为通用方案，放在最后即可。'],
 global:['通用设置','黑白名单对所有方案生效。黑名单优先。']
};
const openSet=new Set();
const list=$('#list'), dialog=$('#dialog');
const getPlan=id=>state?.plans.find(p=>p.id===Number(id));
const message=t=>{clearTimeout(timer);$('#toast').textContent=t;$('#toast').hidden=false;timer=setTimeout(()=>$('#toast').hidden=true,2300)};
const tendencies=[
 ['应邀','只有对方明确要求发语音或念出来时才开口。'],
 ['偶尔','通常在安慰、撒娇或吐槽等情绪明显的互动中开口。'],
 ['日常','问候、闲聊和表达心情时开口，长篇解释通常只发文字。'],
 ['主动','大多数对话都开口，包括简短问答和确认。'],
 ['总是','适合朗读时尽量开口，长回答也配一句短台词。']
];
function frequency(p){
 const [label,effect]=tendencies[p.tendency/25];
 const summary=p.smart?label+' · '+effect:p.tendency?
  `每轮有 ${p.tendency}% 的概率请求语音，不根据聊天内容评分。明确要求时直接触发。`:
  '只在明确要求发语音时触发。';
 const segment=(a,k,selected,title)=>`<button type="button" data-a="${a}" data-n="${k}" aria-pressed="${selected}" class="${selected?'on':''}">${title}</button>`;
 return `<div class="group"><span class="lab">发声方式</span>
 <div class="segments">${segment('smart',1,p.smart,'智能判断')}${segment('smart',0,!p.smart,'按概率')}</div></div>
 <div class="group"><span class="lab">${p.smart?'说话倾向':'触发概率'}</span>
 <div class="segments">${tendencies.map(([name],i)=>segment('tendency',i*25,p.tendency===i*25,p.smart?name:i*25+'%')).join('')}</div>
 <small class="effect" aria-live="polite">${summary}</small></div>`;
}
function card(p){
 const open=openSet.has(p.id),v=state.voices[p.voice];
 const t=p.targets;
 const groups=[t.filter(i=>i<people),t.filter(i=>i>=people)].filter(a=>a.length);
 const wide=groups.map(a=>icon(targetIcon(a[0]))+'<span class="cut">'+esc(a.length===1?labels[a[0]]:a.length+(a[0]<people?' 个人格':' 个会话'))+'</span>').join('<span></span>');
 const narrow=groups.map(a=>icon(targetIcon(a[0]))+esc(t.length===1&&labels[t[0]].length<=4?labels[t[0]]:a.length)).join('<span></span>');
 const who=t.length?'<span class="wide">'+wide+'</span><span class="compact">'+narrow+'</span>':'未选择目标';
 const missing=missingFields(p);
 const caption=missing.length?`<span class="pending" title="缺少${missing.join('、')}，暂不发声"><b>!</b><span class="cut">缺少${missing.join('、')}</span></span>`:p.muted?'仅发文字':(open?`${icon('wave')}<span class="cut">${esc(v?.name||'未选声音')}</span><span class="sep"></span><span class="cut">${esc(p.lang)}</span><span class="output-summary"><span class="sep"></span>${p.out}</span>`:
 `${who}<span class="sep"></span>${icon('wave')}<span class="cut">${esc(v?.name||'未选声音')} · ${esc(p.lang)}</span>`);
 return `<article class="card ${open?'open':''} ${p.enabled?'':'disabled'}" data-id="${p.id}">
 <div class="head" data-a="fold">
 ${action('drag','grip','拖动排序，或按上下键移动','handle')}
 ${wave(p.id)}
 <div class="fill">
 <button class="name" data-a="rename" title="${open?'修改名称':'展开方案'}"><span class="cut" title="${esc(p.name)}">${esc(p.name)}</span>${icon('pen')}</button>
 <div class="caption">${caption}</div></div>
 <div class="tools">${toggle('enabled',p.enabled,'启用此方案')}${action('deletePlan','bin','删除方案','icon trash')}${action('fold','down',open?'收起方案':'展开方案','icon fold',`aria-expanded="${open}"`)}</div>
 </div>
 <div class="slide editor ${open?'shown':''}" ${open?'':'inert'}><div class="inner"><div class="body">
 <div class="group"><div class="lab"><span class="step" aria-hidden="true">1</span>目标${help('targets')}</div>
 <div class="tags">${t.map(i=>`<span class="chip ${i>=people?'chat':''}">${icon(targetIcon(i))}<span class="cut">${esc(labels[i])}</span>${action('remove','x','移除'+labels[i],'',`data-i="${i}"`)}</span>`).join('')}
 <button class="add" data-a="targets">${icon('plus')}${t.length?'添加':'选择人格或会话'}</button></div></div>
 ${p.muted?'':`<div class="group"><div class="lab"><span class="step" aria-hidden="true">2</span>声音</div><div class="sound">
 <button class="select fill ${!v&&!p.muted?'unfilled':''}" data-a="voices"><span class="miniwave">${icon('wave')}</span><span class="cut">${esc(v?.name||'选择声音')}</span><small>${esc(v?.model||'')}</small>${icon('down')}</button>
 ${v?action('audition','headphones','试听与调音','btn listen'):''}
 </div></div>
 <div class="group"><div class="lab"><span class="step" aria-hidden="true">3</span>规则</div><div class="sound">
 <button class="select fill ${!ruleFor(p)&&!p.muted?'unfilled':''}" data-a="rules" aria-haspopup="dialog"><span class="miniwave">${icon('rule')}</span><span class="cut">${esc(ruleFor(p)?.name||'选择规则')}</span>${icon('down')}</button>
 </div></div>
`}
 <div class="two pair delivery">
 <div class="control" ${p.muted?'hidden':''}><span class="lab">语音语言</span>${select('语音语言','lang',[...new Set([...languages,p.lang,'自定义…'])],p.lang)}</div>
 <div class="control"><span class="lab">输出方式</span>${select('输出方式','out',[...Object.keys(outputs),'仅发文字'],p.muted?'仅发文字':p.out)}</div></div>
 <div class="more">${p.muted?'<small class="effect">匹配此方案后只发送文字，不再继续匹配其他方案。</small>':`
 ${frequency(p)}
 <div class="two pair"><label class="control"><span class="lab">字数上限</span><input type="number" min="10" max="2000" data-key="limit" value="${esc(p.limit)}"></label>
 <label class="control"><span class="lab">冷却（秒）</span><input type="number" min="0" max="3600" data-key="cooldown" value="${esc(p.cooldown)}"></label></div>
 <div class="switches">
 <div class="control"><span class="lab">简单模式</span>${toggle('simple',!p.advanced,'简单模式')}</div>
 <small>通过标签生成语音台词，支持双语。使用已保存的声音参数，模型无法逐句调整情绪和语速。</small>
 </div>`}</div>
 <div class="foot"><button data-a="collapse">${icon('up')}收起方案</button>
 <div class="gather">${action('copy','copy','复制方案')}${action('options','more','更多操作')}</div></div>
 </div></div></div></article>`;
}
function render(){
 $('#top').innerHTML=`<div class="row"><span class="brand">${icon('logo')}</span><h1>更好的 TTS</h1><small id="version"></small></div>
 <small id="sync" role="status"></small>
 <div class="gather master">语音${toggle('master',state.enabled,'语音总开关')}</div>`;
 $('nav').innerHTML=Object.entries(pages).map(([id,title],i)=>`<a href="#/${id}" data-page="${id}">${icon(['layers','wave','sliders'][i])}${title}${id==='general'?'<i id="settingsDot" hidden></i>':''}</a>`).join('');
 $('#count').textContent=state.plans.length;
 $('#help').innerHTML=help('rank');
 $('#new').innerHTML=icon('plus')+'新建方案';
 $('#empty').innerHTML=`<div class="steps">${icon('chat')}${icon('right')}${icon('wave')}${icon('right')}${icon('check')}</div>
 <h3>创建第一个语音方案</h3><p>选择目标、声音和规则，修改会自动保存。</p>
 <button class="btn primary" data-a="new">${icon('plus')}新建方案</button>`;
 list.innerHTML=state.plans.map(card).join('');
 renderGeneral();
}
function mergeSessions(rows){
 for(const row of rows){
  if(!row.umo)continue;
  const k=row.group_id?[...row.umo.split(':').slice(0,2),row.group_id].join(':'):row.umo;
  let i=keys.indexOf(k,people+1);
  if(i<0){i=keys.length;keys.push(k)}
  labels[i]=row.name||k;details[i]=labels[i]===k?'':k;
 }
}
function accessSection(k,title){
 const entries=state.cfg[k+'list_umos'];
 const chips=entries.map((umo,i)=>{
  const label=labels[keys.indexOf(umo,people+1)]||umo;
  return `<span class="chip" title="${esc(umo)}"><span class="cut">${esc(label)}</span>
   ${action('removeAccess','x','移除'+label,'',`data-k="${k}" data-i="${i}"`)}</span>`;
 }).join('');
 return `<div class="control"><span class="lab">${title}${k==='black'?help('global'):''}</span>${toggle(k,state[k],title)}</div>
 <div class="access" id="${k}-sessions" ${state[k]?'':'hidden'}>
  <small>${k==='black'?'这些会话只收文字，黑名单优先。':entries.length?'只在这些会话中发语音。':'白名单为空时，所有会话都只收文字。'}</small>
  <button class="select" data-a="${k}list">${icon('chat')}选择会话${entries.length?`<small>已选 ${entries.length}</small>`:''}${icon('right')}</button>
  ${chips?`<div class="tags">${chips}</div>`:''}
 </div>`;
}
function renderGeneral(){
 $('#general').innerHTML=`<div class="heading"><h2>设置</h2></div>
 <div class="bottom">
 <div>${accessSection('black','黑名单')}</div><div>${accessSection('white','白名单')}</div>
 <div class="control">自动清理缓存${toggle('clean',state.clean,'自动清理缓存')}</div>
 </div>
 <div id="settingsActions" hidden><button id="undo" class="btn" data-a="undo">撤销更改</button>
 <button id="save" class="btn primary" data-a="save">${icon('save')}保存设置</button></div>`;
 if(savedSettings)updateSettings();
}
function refresh(p){
 const node=list.querySelector('[data-id="'+p.id+'"]');
 const before=node.offsetHeight;
 const fragment=document.createElement('template');fragment.innerHTML=card(p);
 node.replaceChildren(...fragment.content.firstElementChild.childNodes);
 const after=node.offsetHeight;
 if(!reduce.matches&&before!==after)node.animate([{height:before+"px"},{height:after+"px"}],{duration:260,easing:'cubic-bezier(.2,.78,.24,1)'});
}
let dialogBack;
function dismiss(){
 if(dialogBack)dialogBack();else dialog.close();
}
dialog.addEventListener('cancel',e=>{
 if(dialogBack){e.preventDefault();dismiss()}
});
let studioScrollY=null,studioScrollRaf=0;
function popup(title,content,footer='',back=null){
 if(page==='studio'){
  const slot=$('#previewSlot');
  if(studioScrollY===null)studioScrollY=window.scrollY;
  if(slot&&slot.offsetHeight)slot.style.minHeight=slot.offsetHeight+'px';
 }
 endSample();$('#previewSlot').replaceChildren();drop(true);dialogBack=back;
 dialog.innerHTML=`<div class="dialog-title"><h3 id="dialog-title">${esc(title)}</h3>${action('cancel','x','关闭')}</div><div class="dialog-body">${content}</div>${footer?`<div class="action">${footer}</div>`:''}`;
 if(!dialog.open)dialog.showModal();else if(!mobile.matches)fadeIn(dialog.querySelector('.dialog-body'));
 dialog.querySelector('.dialog-body').scrollTop=0;
 updateBackTop();
}
const ok=label=>`<button class="btn" data-a="cancel">取消</button><button class="btn primary" data-a="ok">${label}</button>`;
function finish(fn){dialog.querySelector('[data-a=ok]').onclick=()=>{if(fn()!==false)dialog.close()}}
function rename(p){
 popup('方案名称',`<input id="title" maxlength="255" aria-label="方案名称" value="${esc(p.name)}">`,ok('确定'));
 $('#title').select();
 finish(()=>{p.name=$('#title').value.trim()||p.name;refresh(p)});
}
function chooseTargets(p,create){
 let draft=new Set(p.targets);
 popup(create?'新建方案 · 选择目标':'选择目标',`<div class="tabs segments"><button class="on" id="tab0">人格</button><button id="tab1">会话</button></div>
 <input type="search" id="search" placeholder="搜索人格"><div id="choices"></div><div class="row" id="manual" hidden><input placeholder="完整会话 UMO" maxlength="1024"><button class="btn">添加</button></div>`,'<button id="reloadTargets" class="link">刷新列表</button>'+ok('确定'));
 let tab=0;
 function update(){
  $('#manual').hidden=!tab;
  const filter=$('#search').value.toLowerCase();
  $('#choices').innerHTML=labels.map((name,i)=>{
   if((i>=people)!==Boolean(tab)||!(name+' '+keys[i]).toLowerCase().includes(filter))return '';
   return `<label class="choice">${icon(targetIcon(i))}<span>${esc(name)}<small>${esc(details[i])}</small></span><input type="checkbox" value="${i}" ${draft.has(i)?'checked':''}></label>`;
  }).join('')||'<p style="text-align:center;padding:22px">无匹配结果</p>';
  numbers();
 }
 function numbers(){
  const a=[...draft].filter(i=>i<people).length;
  $('#tab0').textContent='人格'+(a?' · '+a:'');
  $('#tab1').textContent='会话'+(draft.size-a?' · '+(draft.size-a):'');
  dialog.querySelector('[data-a=ok]').textContent=(create?(draft.size?'创建方案':'稍后选目标'):'确定')+(draft.size?' ('+draft.size+')':'');
 }
 for(let j=0;j<2;j++)$('#tab'+j).onclick=()=>{tab=j;$('#tab0').classList.toggle('on',!j);$('#tab1').classList.toggle('on',!!j);$('#search').value='';$('#search').placeholder=j?'搜索群聊或私聊':'搜索人格';update()};
 $('#reloadTargets').onclick=async e=>{
  const btn=e.currentTarget;btn.disabled=true;
  try{
   const data=await bounded(bridge.apiGet('config'));
   if(!btn.isConnected||!dialog.open)return;
   // 插入新人格时同步平移所有会话索引，保留未确认的勾选和其他方案草稿。
   const incoming=(data.personas||[]).filter(k=>!keys.slice(0,people).includes(k));
   if(incoming.length){
    const shift=i=>i<people?i:i+incoming.length;
    for(const plan of state.plans)plan.targets=plan.targets.map(shift);
    draft=new Set([...draft].map(shift));
    keys.splice(people,0,...incoming);labels.splice(people,0,...incoming);
    details.splice(people,0,...incoming.map(()=>''));people+=incoming.length;
   }
   if(data.personas)for(let i=0;i<people;i++){
    labels[i]=keys[i]==='default'?'默认人格':keys[i]+(data.personas.includes(keys[i])?'':'（未找到）');
   }
   mergeSessions(data.sessions);
   renderGeneral();
   state.providers=data.tts_providers;syncModels();displayVoice();
   state.plans.forEach(refresh);update();btn.textContent='已刷新';
  }catch{btn.textContent='重试'}finally{btn.disabled=false}
 };
 $('#manual button').onclick=()=>{
  const val=$('#manual input').value.trim();
  if(!/^[^:]+:[^:]+:.+/.test(val)){
   const input=$('#manual input');input.setCustomValidity('请填写 实例:消息类型:会话 ID');
   input.reportValidity();input.oninput=()=>input.setCustomValidity('');return
  }
  let i=keys.indexOf(val,people+1);
  if(i===-1){i=keys.length;keys.push(val);labels.push(val);details.push('')}
  draft.add(i);$('#manual input').value='';$('#search').value=val;update();
 };
 $('#search').oninput=update;
 $('#choices').onchange=e=>{const i=Number(e.target.value);if(e.target.checked)draft.add(i);else draft.delete(i);numbers()};
 update();finish(()=>{
  p.targets=[...draft].sort((a,b)=>a-b);
  if(!create){refresh(p);return}
  if(p.targets.length){
   const suffix=p.targets.length>1?' 等 '+p.targets.length+' 个目标':'';
   p.name=Array.from(labels[p.targets[0]]).slice(0,230).join('')+suffix;
  }
  insertPlan(p);
 });
}
const reduce=matchMedia('(prefers-reduced-motion:reduce)');
const fadeIn=node=>{if(!reduce.matches)node.animate([{opacity:.2,transform:'translateY(4px)'},{opacity:1,transform:'none'}],{duration:220,easing:'ease-out'})};
function expand(node,yes){
 node.classList.toggle('shown',yes);
 node.inert=!yes;
}
const studio=$('#studio');
const mobile=matchMedia('(max-width:940px)');
let speaking=null,studioAdding=false;
// Real audio waveform rendered from decoded PCM samples and live playback position.
const waveState={peaks:null,buffer:null,raf:0,decodeGen:0,ctx:null};
function soundArt(){
 return '<canvas class="wave-canvas" role="img" aria-label="试听音频波形"></canvas>';
}
function activeWaveCanvas(){
 return (dialog.open?dialog:studio).querySelector('.wave-canvas');
}
function stopWaveLoop(){
 if(waveState.raf){cancelAnimationFrame(waveState.raf);waveState.raf=0}
}
function startWaveLoop(){
 if(waveState.raf)return;
 const step=()=>{
  waveState.raf=0;
  drawWave();
  if(speaking===true||speaking==='pending')waveState.raf=requestAnimationFrame(step);
 };
 waveState.raf=requestAnimationFrame(step);
}
function drawWave(){
 const canvas=activeWaveCanvas();
 if(!canvas)return;
 const rect=canvas.getBoundingClientRect();
 if(rect.width<2||rect.height<2)return;
 const dpr=Math.min(window.devicePixelRatio||1,2);
 const cw=Math.round(rect.width*dpr),ch=Math.round(rect.height*dpr);
 if(canvas.width!==cw||canvas.height!==ch){canvas.width=cw;canvas.height=ch}
 const ctx=canvas.getContext('2d');
 if(!ctx)return;
 ctx.save();
 ctx.scale(dpr,dpr);
 const w=rect.width,h=rect.height,mid=h/2,padX=14,usableW=Math.max(10,w-padX*2);
 ctx.clearRect(0,0,w,h);
 const grad=ctx.createLinearGradient(padX,0,w-padX,0);
 grad.addColorStop(0,'#5bbdff');grad.addColorStop(.32,'#5572ff');
 grad.addColorStop(.59,'#8453ff');grad.addColorStop(.85,'#bf75fc');grad.addColorStop(1,'#f899da');
 // Center hairline
 ctx.strokeStyle=grad;ctx.globalAlpha=.2;ctx.lineWidth=1;
 ctx.beginPath();ctx.moveTo(padX,mid);ctx.lineTo(w-padX,mid);ctx.stroke();
 const peaks=waveState.peaks;
 const dur=Number.isFinite(player.duration)&&player.duration>0?player.duration:(waveState.buffer?.duration||0);
 const prog=dur>0?Math.max(0,Math.min(1,player.currentTime/dur)):0;
 if(peaks&&peaks.length){
  // Compute real instantaneous energy from decoded PCM around currentTime while playing
  let liveBoost=0;
  if(speaking===true&&waveState.buffer){
   const chData=waveState.buffer.getChannelData(0),sr=waveState.buffer.sampleRate;
   const center=Math.floor(player.currentTime*sr),win=Math.max(64,Math.floor(sr*0.03));
   const start=Math.max(0,center-win),end=Math.min(chData.length,center+win);
   let sum=0;
   for(let k=start;k<end;k++){const s=chData[k];sum+=s*s}
   liveBoost=end>start?Math.min(1,Math.sqrt(sum/(end-start))*2.8):0;
  }
  const n=peaks.length,step=usableW/n,barW=Math.max(2,Math.min(4.5,step*0.58)),maxBarH=h*0.78;
  const playX=padX+prog*usableW;
  for(let i=0;i<n;i++){
   const x=padX+i*step+(step-barW)/2;
   const ratio=(i+0.5)/n;
   const played=sampleUrl&&(speaking===true||player.currentTime>0)&&ratio<=prog;
   let amp=peaks[i];
   if(speaking===true&&Math.abs(ratio-prog)<0.045){
    amp=Math.min(1,amp*(0.85+liveBoost*0.45));
   }
   const bh=Math.max(3,amp*maxBarH),y=mid-bh/2,r=barW/2;
   ctx.fillStyle=grad;
   ctx.globalAlpha=played?0.96:(sampleUrl&&player.currentTime>0?0.3:0.74);
   ctx.beginPath();
   if(ctx.roundRect)ctx.roundRect(x,y,barW,bh,r);
   else ctx.rect(x,y,barW,bh);
   ctx.fill();
  }
  if(sampleUrl&&(speaking===true||player.currentTime>0)){
   ctx.globalAlpha=0.9;ctx.fillStyle='#ffffff';
   ctx.fillRect(playX-1,h*0.1,2,h*0.8);
   ctx.globalAlpha=0.85;ctx.fillStyle=grad;
   ctx.fillRect(playX-0.75,h*0.1,1.5,h*0.8);
  }
 }else if(speaking==='pending'){
  const t=(performance.now()%1300)/1300;
  const segW=usableW*0.28,sx=padX+(usableW+segW)*t-segW;
  ctx.save();ctx.beginPath();ctx.rect(padX,mid-4,usableW,8);ctx.clip();
  ctx.globalAlpha=0.75;ctx.fillStyle=grad;
  ctx.beginPath();
  if(ctx.roundRect)ctx.roundRect(sx,mid-2,segW,4,2);
  else ctx.rect(sx,mid-2,segW,4);
  ctx.fill();ctx.restore();
 }else if(sampleUrl){
  // Fallback real progress bar if audio codec cannot be decoded by Web Audio
  ctx.globalAlpha=0.85;ctx.fillStyle=grad;
  ctx.fillRect(padX,mid-2,usableW*prog,4);
 }else{
  // Quiet resting meter (no decorative fake waveform)
  const ticks=48,step=usableW/ticks;
  ctx.fillStyle=grad;ctx.globalAlpha=0.22;
  for(let i=0;i<ticks;i++){
   const x=padX+i*step+step/2-1;
   ctx.fillRect(x,mid-2,2,4);
  }
 }
 ctx.restore();
}
async function decodeSampleWave(bytes){
 const gen=++waveState.decodeGen;
 waveState.peaks=null;waveState.buffer=null;
 const Ctx=window.AudioContext||window.webkitAudioContext;
 if(!Ctx){drawWave();return}
 try{
  if(!waveState.ctx)waveState.ctx=new Ctx();
  const ab=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
  const decoded=await waveState.ctx.decodeAudioData(ab);
  if(gen!==waveState.decodeGen)return;
  const ch=decoded.getChannelData(0),bars=64;
  const block=Math.max(1,Math.floor(ch.length/bars));
  const raw=new Float32Array(bars);
  let maxVal=0;
  for(let i=0;i<bars;i++){
   const s=i*block,e=i===bars-1?ch.length:Math.min(ch.length,s+block);
   let sumSq=0,peak=0;
   for(let j=s;j<e;j++){
    const a=Math.abs(ch[j]);
    if(a>peak)peak=a;
    sumSq+=a*a;
   }
   const rms=e>s?Math.sqrt(sumSq/(e-s)):0;
   const val=rms*0.65+peak*0.35;
   raw[i]=val;
   if(val>maxVal)maxVal=val;
  }
  const scale=maxVal>1e-4?1/maxVal:0;
  waveState.peaks=Array.from(raw,v=>Math.min(1,Math.pow(v*scale,0.85)));
  waveState.buffer=decoded;
  drawWave();
 }catch{
  if(gen===waveState.decodeGen){waveState.peaks=null;waveState.buffer=null;drawWave()}
 }
}
// The editor never puts draft values into state.voices until explicit confirmation.
let desk=null,pendingVoiceSave=null;
function guardVoice(next){
 if(!desk?.changed)return next();
 const leave=$('#leaveVoice');
 if(leave.open)return;
 endSample();
 leave.showModal();
 leave.onclose=()=>{
  const choice=leave.returnValue;
  leave.returnValue='';
  if(choice==='save'){
   if(desk.commit()===false)return;
  }else if(choice!=='discard')return;
  desk=null;
  next();
 };
}
function setupStudio(){
 studio.innerHTML=`<div class="studio-wrap">
   <div class="heading" id="studioHead">
    <div class="gather"><h2>声音库</h2><span class="count" id="voiceCount"></span></div>
    <button class="btn primary" id="another" data-a="another">${icon('plus')}新建声音</button>
   </div>
   <section id="auditionStage" class="audition-hero"></section>
   <div id="voiceShelf" class="voice-shelf"></div>
   <div id="previewSlot"></div>
  </div>`;
 displayVoice();
}
function voiceChip(v,i){
 const c=controlsFor(v),sel=!studioAdding&&state.test.voice===i;
 const meta=c?[esc(v.speed??1)+'×',...(['fish_audio','minimax'].includes(c.protocol)?[((Number(v.volume??0)>0?'+':'')+esc(v.volume??0)+' dB')]:[])].join(' · '):'需选供应商';
 return `<button type="button" class="v-chip ${sel?'selected':''} ${c?'':'warn'}" data-voice="${i}" aria-pressed="${sel}">
  ${wave(i)}
  <span class="v-chip-copy"><strong class="cut">${esc(v.name)}</strong><small class="cut">${meta}</small></span>
 </button>`;
}
function renderShelf(){
 const shelf=$('#voiceShelf');
 const items=state.voices.map(voiceChip);
 if(studioAdding){
  items.unshift(`<button type="button" class="v-chip temp selected" aria-pressed="true">
   <span class="wave" style="--accent:#8c83ff">${icon('spark')}</span>
   <span class="v-chip-copy"><strong class="cut">临时新声音</strong><small class="cut">未保存 · 离开消失</small></span>
  </button>`);
 }
 shelf.hidden=!items.length;
 shelf.innerHTML=items.join('');
 shelf.querySelectorAll('[data-voice]').forEach(btn=>{
  const i=Number(btn.dataset.voice);
  btn.onclick=()=>{
   if(!studioAdding&&desk?.i===i)return;
   guardVoice(()=>{
    studioAdding=false;
    state.test.voice=i;
    displayVoice();
   });
  };
 });
}
function displayVoice(){
 if(state.voices.length&&!state.voices[state.test.voice])state.test.voice=0;
 if(!state.voices.length)state.test.voice=-1;
 $('#voiceCount').textContent=state.voices.length;
 $('#another').hidden=studioAdding;
 renderShelf();
 inlineStudio();
}
function inlineStudio(){
 if(page!=='studio'||dialog.open)return;
 const slot=$('#previewSlot'),stage=$('#auditionStage');
 if(!state.voices.length&&!studioAdding){
  desk=null;
  slot.hidden=true;slot.replaceChildren();
  stage.innerHTML=`<div class="monitor"><div class="ribbon" aria-hidden="true">${soundArt()}</div></div>
   <div class="stage-empty">
    <h3>还没有配置声音</h3>
    <p>点击「新建声音」快速创建一个临时声音，在这里调参并试听，满意后再点保存。</p>
    <button type="button" class="btn primary" data-a="another">${icon('plus')}新建声音</button>
   </div>`;
  return;
 }
 slot.hidden=false;
 editVoice(null,studioAdding?undefined:(state.voices[state.test.voice]?state.test.voice:undefined));
}
function studioPanel(hero=false,voiceInfo=null){
 if(hero){
  const badge=voiceInfo?.isNew
   ?'<span class="stage-badge temp" id="stageBadge">临时 · 未保存</span>'
   :'<span class="stage-badge" id="stageBadge" hidden>未保存</span>';
  return `<div class="monitor"><div class="ribbon" aria-hidden="true">${soundArt()}</div></div>
   <div class="stage-bar">
    <div class="stage-who">
     <strong class="cut" id="stageVoiceName">${esc(voiceInfo?.name||(voiceInfo?.isNew?'临时新声音':'未命名声音'))}</strong>
     ${badge}
    </div>
    <div class="stage-right">
     <div class="select-wrap"><select id="language" aria-label="试听语言">${languages.map(l=>opt(l,l,l===state.test.language)).join('')}</select>${icon('down')}</div>
    </div>
   </div>
   <div class="stage-script">
    <textarea id="words" rows="2" placeholder="输入台词，留空使用示例文本" maxlength="300"></textarea>
    <div class="playback">
     <button type="button" id="play" class="btn primary">${icon('play')}播放试听</button>
     <a id="download" class="btn soft" hidden download>${icon('download')}下载</a>
    </div>
    <small id="playerNote" role="status">试听直接读取下方当前参数，可能产生费用。</small>
   </div>`;
 }
 return `<section class="audition">
  <div class="monitor"><div class="ribbon" aria-hidden="true">${soundArt()}</div></div>
  <div class="script-title"><label for="words" class="lab">试听文本</label>
   <div class="select-wrap"><select id="language" aria-label="试听语言">${languages.map(l=>opt(l,l,l===state.test.language)).join('')}</select>${icon('down')}</div></div>
  <textarea id="words" rows="4" placeholder="输入台词，留空使用示例文本" maxlength="300"></textarea>
  <div class="playback"><button id="play" class="btn primary">${icon('play')}播放试听</button>
   <a id="download" class="btn soft" hidden download>${icon('download')}下载</a></div>
  <small id="playerNote" role="status">试听可能产生费用。切换语言会替换示例文本。</small>
 </section>`;
}
const player=new Audio();
let generation=0,sampleUrl='';
function endSample(clear=true){
 generation++;speaking=null;player.pause();stopWaveLoop();
 if(clear&&sampleUrl){
  player.removeAttribute('src');player.load();
  URL.revokeObjectURL(sampleUrl);sampleUrl='';
  waveState.decodeGen++;waveState.peaks=null;waveState.buffer=null;
  dialog.classList.remove('has-audio');studio.classList.remove('has-audio');
  if($('#download')){$('#download').hidden=true;$('#download').removeAttribute('href')}
 }else if(clear){
  waveState.decodeGen++;waveState.peaks=null;waveState.buffer=null;
  dialog.classList.remove('has-audio');studio.classList.remove('has-audio');
 }
 dialog.classList.remove('playing');studio.classList.remove('playing');
 drawWave();
 if(!$('#play'))return;
 $('#play').style.removeProperty('--progress');
 $('#play').innerHTML=icon('play')+(sampleUrl?'重新播放':'播放试听');
}
function setSample(res,voice){
 const mime=(res.mime||'audio/wav').split(';')[0].toLowerCase();
 const ext={'audio/mpeg':'mp3','audio/mp3':'mp3','audio/aac':'aac','audio/flac':'flac','audio/mp4':'m4a','audio/ogg':'ogg','audio/opus':'opus','audio/webm':'webm'}[mime]||'wav';
 const binary=atob(res.audio_base64);
 const bytes=new Uint8Array(binary.length);
 for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
 sampleUrl=URL.createObjectURL(new Blob([bytes],{type:mime}));
 player.src=sampleUrl;
 (dialog.open?dialog:studio).classList.add('has-audio');
 decodeSampleWave(bytes);
 const link=$('#download');
 if(link){
  link.href=sampleUrl;
  link.download=(voice.name||'试听').replace(/[\\/:*?"<>|]/g,'_').slice(0,60)+'-'+state.test.language+'.'+ext;
  link.hidden=false;
 }
}
player.preload='none';
player.onplaying=()=>{
 if(!sampleUrl||player.paused||!$('#play'))return;
 speaking=true;(dialog.open?dialog:studio).classList.add('playing');$('#play').innerHTML=icon('stop')+'停止';
 startWaveLoop();
};
player.ontimeupdate=()=>{
 if(speaking===true&&Number.isFinite(player.duration)&&player.duration>0)
  $('#play')?.style.setProperty('--progress',100*player.currentTime/player.duration+'%');
};
player.onended=()=>{if(player.ended&&speaking===true)endSample(false)};
player.onpause=()=>{if(player.paused&&speaking===true)endSample(false)};
window.addEventListener('pagehide',()=>endSample());
dialog.addEventListener('close',()=>{if(!dialog.open){endSample();dialog.replaceChildren();dialogBack=null;if(page==='studio'&&!$('#previewSlot').childElementCount)inlineStudio();updateBackTop()}});
function bindStudio(read){
 const t=state.test, words=$('#words'),note=$('#playerNote');
 words.value=t.words;
 const reset=()=>{endSample();note.textContent='试听直接读取当前参数，可能产生费用。'};
 const scope=dialog.querySelector('.studio-page')||studio;
 const waveCanvas=scope.querySelector('.wave-canvas');
 if(waveCanvas){
  drawWave();
  waveCanvas.onclick=e=>{
   if(!sampleUrl||!Number.isFinite(player.duration)||player.duration<=0)return;
   const box=waveCanvas.getBoundingClientRect();
   const ratio=Math.max(0,Math.min(1,(e.clientX-box.left-14)/Math.max(10,box.width-28)));
   player.currentTime=ratio*player.duration;
   drawWave();
  };
 }
 scope.oninput=e=>{
  if(words.isConnected)t.words=words.value;
  if(e.target.id!=='voice-name')reset();
 };
 $('#language').onchange=e=>{
  reset();t.language=e.target.value;
  words.value=t.words=state.samples[t.language]||'';
 };
 words.onkeydown=e=>{
  if(e.key==='Enter'&&!e.isComposing&&!e.shiftKey){e.preventDefault();$('#play').click()}
 };
 $('#play').onclick=async()=>{
  if(speaking){endSample(false);note.textContent='已停止';return}
  const v=read();
  if(!v)return;
  const m=modelFor(v),gen=++generation;
  speaking='pending';
  if(!sampleUrl){
   $('#play').innerHTML=icon('stop')+'停止等待';
   note.textContent='正在生成试听音频…';
   startWaveLoop();
   try{
    const res=await bounded(bridge.apiPost('tts/preview',{
     text:words.value.trim(),voice_language:t.language,advanced:{},
     tts_provider_id:v.tts_provider_id,enable_advanced_tts:!!m,custom_tts_id:m?.id||'',
     custom_tts_model:m?{...m,voice_id:v.voice_id,speed:v.speed,volume:v.volume}:null,
     voice_options:{model_id:sharedModel(v),voice_id:v.voice_id,speed:v.speed,volume:v.volume},
     emotion:v.emotion||'',pitch:v.pitch??0
    }),39000);
    if(gen!==generation||!words.isConnected)return;
    if(!res?.audio_base64)throw Error('没有收到音频');
    setSample(res,v);note.textContent='修改参数后可重新试听。';
   }catch(e){
    if(gen===generation){endSample();note.textContent=e.message||'试听失败'}
    return;
   }
  }
  try{player.currentTime=0;await bounded(player.play(),8000)}
  catch{if(gen===generation){endSample(false);note.textContent='无法播放，请重试或下载音频'}}
 };
}
const protocols={fish_audio:'Fish Audio',openai:'OpenAI 兼容',minimax:'MiniMax',mimo:'MiMo'};
const modelInfo=m=>[protocols[m.protocol],m.model].filter(Boolean).join(' · ');
const voiceUsers=i=>state.plans.filter(p=>p.voice===i);
const modelUsers=m=>state.voices.filter(v=>v.active_custom_tts_id===m.id);
function optionRow(kind,index,selected,badge,title,subtitle,editable=true){
 const type=kind==='model'?'模型':'声音';
 const tools=`<div class="option-tools">
  ${editable?action('modify','pen','编辑'+type+'「'+title+'」'):''}
  ${action('removeItem','bin','删除'+type+'「'+title+'」','icon trash')}
 </div>`;
 return `<div class="option-row ${selected?'selected':''}">
  <button class="option-main" data-${kind}="${index}" aria-pressed="${selected}">
   ${badge}<span class="option-copy"><strong class="cut">${esc(title)}</strong><small class="cut">${esc(subtitle)}</small></span>
  </button>${tools}</div>`;
}
function confirmRemoval(type,name,users,remove,back,after=back){
 if(type==='连接'&&users.length){
  popup('连接正在使用',`<p>请先为「${esc(users[0].name)}」等声音更换连接。</p>`,'<button class="btn" data-a="cancel">返回</button>',back);
  return;
 }
 const impact=users.length?`<p>以下 ${users.length} 个方案的${type}将留空，可稍后重新选择。</p>
  <div class="rule-users"><div class="tags">${users.map(p=>`<span class="cut" title="${esc(p.name)}">${esc(p.name)}</span>`).join('')}</div></div>`:'';
 popup('删除'+type+'？',`<p>确定删除「${esc(name)}」吗？</p>${impact}<small>确认后将自动保存。</small>`,ok('确认删除'),back);
 const confirm=dialog.querySelector('[data-a=ok]');
 confirm.className='btn destructive';
 confirm.onclick=()=>{remove();after()};
}
function deleteVoice(i,back,after=back){
 const users=voiceUsers(i);
 const remove=()=>{
  state.voices.splice(i,1);
  for(const plan of state.plans){
   if(plan.voice===i)plan.voice=-1;
   else if(plan.voice>i)plan.voice--;
  }
  users.forEach(refresh);
  desk=null;
  if(state.test.voice===i){
   endSample();state.test.voice=state.voices.length?0:-1;studioAdding=false;
  }else if(state.test.voice>i){state.test.voice--}
  displayVoice();flushChanges();
 };
 confirmRemoval('声音',state.voices[i].name,users,remove,back,after);
}
const sourceKey=v=>v?.active_custom_tts_id?'m:'+v.active_custom_tts_id:v?.tts_provider_id?'p:'+v.tts_provider_id:'';
function addFromSource(p,v,back){
 const m=modelFor(v);
 if(!m&&!providerFor(v))return editVoice(p,undefined,null,back);
 editVoice(p,undefined,{id:uid(),name:'',active_custom_tts_id:m?.id||'',
  tts_provider_id:m?'':v.tts_provider_id,model_id:v.model_id,voice_id:'',...(m?voiceDefaults(m):{})},back);
}
function chooseSound(p){
 const selected=p.voice;
 const back=()=>chooseSound(p);
 const groups=new Map();
 state.voices.forEach((v,i)=>{
  const k=sourceKey(v);
  if(!groups.has(k))groups.set(k,[]);
  groups.get(k).push(i);
 });
 const rows=Array.from(groups.values(),indices=>{
  const first=indices[0],v=state.voices[first],m=modelFor(v);
  const title=m?connectionName(m):v.model;
  return `<section class="voice-group">
   <div class="source-label"><strong class="cut" title="${esc(title)}">${esc(title)}</strong>
    ${controlsFor(v)?`<button class="link" data-reuse="${first}">${icon('plus')}再添声音</button>`:''}
   </div>
   ${indices.map(i=>{
    const voice=state.voices[i];
    const hp=providerFor(voice);
    const sub=voice.voice_id||(hp?(hp.default_voice?'AstrBot 默认 · '+hp.default_voice:'AstrBot 默认音色'):'默认音色');
    return optionRow('voice',i,selected===i,wave(i),voice.name,sub);
   }).join('')}</section>`;
 });
 popup('选择声音',rows.join('')||'<small class="empty-library">还没有声音，添加后即可选用。</small>',
  `<button class="btn primary" id="create">${icon('plus')}添加声音</button>`);
 dialog.querySelectorAll('[data-reuse]').forEach(btn=>{
  btn.onclick=()=>addFromSource(p,state.voices[btn.dataset.reuse],back);
 });
 $('#create').onclick=()=>editVoice(p,undefined,null,back);
 dialog.querySelectorAll('[data-voice]').forEach(btn=>{
  const n=Number(btn.dataset.voice),row=btn.parentElement;
  btn.onclick=()=>{
   p.voice=n;refresh(p);
   dialog.close();
  };
  row.querySelector('[data-a=modify]').onclick=()=>editVoice(null,n,null,back);
  row.querySelector('[data-a=removeItem]').onclick=()=>deleteVoice(n,back);
 });
}
function setPlanOpen(plan,yes){
 const node=list.querySelector('[data-id="'+plan.id+'"]');
 if(!node)return;
 if(yes)openSet.add(plan.id);else openSet.delete(plan.id);
 node.classList.toggle('open',yes);
 const fold=node.querySelector('.fold');
 node.querySelector('.name').title=yes?'修改名称':'展开方案';
 fold.title=yes?'收起方案':'展开方案';fold.setAttribute('aria-label',fold.title);
 fold.setAttribute('aria-expanded',String(yes));
 const temp=document.createElement('template');temp.innerHTML=card(plan);
 node.querySelector('.caption').innerHTML=temp.content.querySelector('.caption').innerHTML;
 expand(node.querySelector('.editor'),yes);
}
function controlPlan(p,block){
 const yes=!openSet.has(p.id);
 if(yes){
  for(const otherId of [...openSet]){
   if(otherId!==p.id){
    const other=getPlan(otherId);
    if(other)setPlanOpen(other,false);
    else openSet.delete(otherId);
   }
  }
 }
 setPlanOpen(p,yes);
 if(block==='collapse'){
  const node=list.querySelector('[data-id="'+p.id+'"]');
  node?.querySelector('.fold')?.focus({preventScroll:true});
  node?.scrollIntoView({block:'start'});
 }
}
function flip(mutate,skip=null){
 const nodes=[...list.children].filter(x=>x!==skip);
 const prev=nodes.map(n=>n.getBoundingClientRect().top);
 mutate();
 if(reduce.matches)return;
 nodes.forEach(n=>n._shift?.cancel());
 const ys=nodes.map(n=>n.getBoundingClientRect().top);
 nodes.forEach((n,i)=>{
  const delta=prev[i]-ys[i];
  if(Math.abs(delta)>.5)n._shift=n.animate([{transform:'translateY('+delta+'px)'},{transform:'translateY(0)'}],{duration:255,easing:'cubic-bezier(.19,.8,.2,1)'});
 });
}
function syncOrder(){
 flip(()=>state.plans.forEach(p=>list.appendChild(list.querySelector('[data-id="'+p.id+'"]'))));
}

const CTTS_PRESETS = {
  fish: {
    name: "Fish Audio 官方",
    protocol: "fish_audio",
    base_url: "https://api.fish.audio",
    model: "s1",
    format: "mp3",
  },
  openai: {
    name: "OpenAI 官方 TTS",
    protocol: "openai",
    base_url: "https://api.openai.com/v1",
    model: "gpt-4o-mini-tts",
    format: "mp3",
  },
  siliconflow: {
    name: "硅基流动 CosyVoice2",
    protocol: "openai",
    base_url: "https://api.siliconflow.cn/v1",
    model: "FunAudioLLM/CosyVoice2-0.5B",
    format: "mp3",
  },
  minimax: {
    name: "MiniMax T2A v2",
    protocol: "minimax",
    base_url: "https://api.minimaxi.com/v1",
    model: "speech-2.8-hd",
    format: "mp3",
  },
  mimo: {
    name: "小米 MiMo TTS",
    protocol: "mimo",
    base_url: "https://api.xiaomimimo.com/v1",
    model: "mimo-v2.5-tts",
    format: "mp3",
  },
  relay: {
    name: "自定义中转兼容",
    protocol: "fish_audio",
    base_url: "https://",
    model: "s1",
    format: "mp3",
  },
};
const opt=(value,label,selected)=>`<option value="${esc(value)}" ${selected?'selected':''}>${esc(label)}</option>`;
const field=(text,id,val='',limit=200,type='text')=>`<label class="field">${text}<input autocomplete="off" type="${type}" maxlength="${limit}" id="${id}" value="${esc(val)}"></label>`;
const errorBox='<div id="error" role="alert" class="danger"></div>';
function warn(msg){$('#error').textContent=msg;$('#error').scrollIntoView({block:'nearest'});return false}
function connectionName(m){
 const same=state.models.filter(o=>o.name===m.name);
 return same.length>1||state.providers.some(o=>o.id===m.name)
  ?m.name+' · '+modelInfo(m)+' #'+(same.indexOf(m)+1):m.name;
}
function editVoice(p,i,draft,back){
 const inline=page==='studio';
 const keepY=inline?(studioScrollY!==null?studioScrollY:window.scrollY):0;
 if(inline){
  studioScrollY=null;
  endSample();
  if(dialog.open){dialog.close();dialog.replaceChildren()}
 }
 const root=inline?$('#previewSlot'):dialog;
 const v=draft||state.voices[i]||{id:uid(),name:'',active_custom_tts_id:'',tts_provider_id:'',voice_id:''};
 const m=modelFor(v),controls=controlsFor(v),used=voiceUsers(i).length;

 const min=controls?.protocol==='minimax' ? .5 : .25;
 const volumeSupported=['fish_audio','minimax'].includes(controls?.protocol);
 const current=sourceKey(v);
 const missing=current&&!controls;
 const connections=[
  ...state.models.map(model=>({key:'m:'+model.id,name:connectionName(model),model})),
  ...state.providers.filter(o=>o.protocol).map(o=>({key:'p:'+o.id,name:o.label||o.id}))
 ];
 const count=state.voices.filter(o=>sourceKey(o)===current).length;
 const host=providerFor(v);
 const currentObj=connections.find(o=>o.key===current);
 const currentLabel=missing?(v.tts_provider_id||'原连接')+'（未找到）':(currentObj?.name||'请选择供应商');
 const source=`<div class="field connection">
  <div class="source-label"><label>供应商</label><button type="button" id="addModel" class="link">${icon('plus')}接入新 API</button></div>
  <div class="sound">
   <button type="button" class="select fill ${!current?'unfilled':''}" id="model" aria-haspopup="dialog">
    <span class="miniwave">${icon(m?'server':'layers')}</span>
    <span class="cut">${esc(currentLabel)}</span>
    ${current&&!missing?`<small>${esc(sharedModel(v)||'')}</small>`:''}
    ${icon('down')}
   </button>
   ${m?action('modify','pen','编辑共享连接')+action('removeItem','bin','删除连接','icon trash'):host?action('modify','pen','设置供应商模型'):''}
  </div>
  ${!current&&connections.length?`<small>复用 API 地址和 Key</small><div class="quick-api">${connections.slice(0,4).map((o,n)=>`<button type="button" class="cut" data-api="${n}">${esc(o.name)}</button>`).join('')}</div>`:
   `<small>${missing?'请重新选择供应商':current?esc(sharedModel(v)||'默认模型')+' · '+count+' 个声音共用连接'+(host?' · AstrBot 后台托管':''):'还没有可用的连接，请先接入 API。'}</small>`}
 </div>`;

 // Speed uses a piece-wise linear slider [-100..100] so default 1x sits at exact 50% center!
 const speedToPos=val=>{
  const x=Math.max(min,Math.min(2,Number(val)));
  return x<=1?((x-min)/(1-min)-1)*100:(x-1)*100;
 };
 const posToSpeed=pos=>{
  const p=Number(pos);
  const raw=p<=0?min+(1-min)*(p+100)/100:1+p/100;
  return Math.round(raw*100)/100;
 };
 const snapMap={speed:{def:1,tol:4,sym:true},volume:{def:0,tol:1,sym:false},pitch:{def:0,tol:0,sym:false}};
 const numeric=(label,id,lo,hi,step,unit)=>{
  const cfg=snapMap[id],def=cfg.def;
  const raw=v[id];
  const cur=(raw===''||raw==null||!Number.isFinite(Number(raw)))?def:Number(raw);
  const sMin=cfg.sym?-100:lo,sMax=cfg.sym?100:hi,sStep=cfg.sym?0.5:step;
  const sVal=cfg.sym?speedToPos(cur):cur;
  const pct=cfg.sym?'50.00':((def-lo)/(hi-lo)*100).toFixed(2);
  const atDef=Math.abs(cur-def)<1e-6;
  return `<div class="field parameter">
   <div class="param-head">
    <div class="gather"><label for="${id}">${label}</label>
     <button type="button" class="snap-reset" data-reset="${id}" data-def="${def}" ${atDef?'hidden':''}>恢复默认</button>
    </div>
    <span class="numeric"><input id="${id}" type="number" ${m?'required':''} step="${step}" min="${lo}" max="${hi}" placeholder="${def}" value="${esc(raw===''||raw==null?'':cur)}"><small>${unit}</small></span>
   </div>
   <div class="slider-wrap ${atDef?'at-default':''}" style="--def:${pct}%">
    <span class="snap-tick" aria-hidden="true" title="默认值 ${def}${unit}"></span>
    <input class="slider" type="range" aria-label="调节${label}" data-range="${id}" min="${sMin}" max="${sMax}" step="${sStep}" value="${esc(sVal)}">
   </div>
  </div>`;
 };
 const params=controls?`<div id="direct">
  <div class="voice-params">
   ${numeric('语速','speed',min,2,'.01','×')}
   ${volumeSupported?numeric('音量','volume',-20,20,'.1','dB'):''}
   ${controls.protocol==='minimax'?numeric('音调','pitch',-12,12,1,''):''}
  </div>
  ${controls.protocol==='minimax'?`<label class="field">情绪<div class="select-wrap"><select id="emotion">${['','happy','sad','angry','fearful','disgusted','surprised','calm'].map((val,n)=>opt(val,['自动','开心','悲伤','生气','害怕','厌恶','惊讶','平静'][n],v.emotion===val)).join('')}</select>${icon('down')}</div></label>`:
   controls.protocol==='openai'&&sharedModel(v).startsWith('tts-1')?'':field('情绪或风格','emotion',v.emotion,120)}
  ${controls.protocol==='mimo'?'<small>MiMo 通过提示词调整语速。</small>':''}
 </div>`:'';
 const fields=`<section class="voice-fields">
 <div class="tuner-group">${source}
 <div class="voice-identity">${field('声音名称','voice-name',v.name,255)}
 ${controls?field('音色 ID','voice-id',v.voice_id):''}</div></div>
 ${controls?`<div class="tuner-divider"></div><div class="tuner-group">${params}
 <small class="tune-note">工具模式可在保存的语速上微调 ±15%。手动指定的情绪保持固定。</small></div>`:''}
 ${used?'<small class="usage">保存后会同步到 '+used+' 个方案</small>':''}</section>`;
 if(inline){
  $('#auditionStage').innerHTML=studioPanel(true,{name:v.name,isNew:i==null});
  root.innerHTML=`<div class="tuner-head">
    <strong class="tuner-title cut">${i==null?'新建临时声音':'调音参数'}</strong>
    <div class="gather tuner-status"><small id="voiceState"></small>
    <button type="button" class="link" id="resetVoice">${i==null?'放弃':'还原'}</button></div>
   </div>
   <div class="tuner-body">${fields}${errorBox}</div>
   <div class="voice-actions">
    ${i==null?'<button type="button" id="continueVoice" class="link">保存并继续新建</button>':'<button type="button" id="deleteVoice" class="btn danger-ghost">'+icon('bin')+'删除声音</button>'}
    <button type="button" id="saveVoice" class="btn primary">${icon('save')}保存声音</button>
   </div>`;
  root.style.minHeight='';
  if(keepY>0){
   window.scrollTo(0,keepY);
   cancelAnimationFrame(studioScrollRaf);
   studioScrollRaf=requestAnimationFrame(()=>{if(page==='studio'&&!dialog.open)window.scrollTo(0,keepY)});
  }
  $('#resetVoice').onclick=()=>{if(i==null)studioAdding=false;desk=null;displayVoice()};
  if($('#deleteVoice'))$('#deleteVoice').onclick=()=>deleteVoice(i,()=>dialog.close());
  $('#another').hidden=i==null;
 }else{
  popup(i==null?'添加声音':'试听与调音',`<div class="studio-page">${fields}${studioPanel(false)}</div>`+errorBox,
   ok(p?'添加并选用':'保存声音'),back);
 }
 root.querySelectorAll('[data-range]').forEach(slider=>{
  const id=slider.dataset.range,input=$('#'+id),wrap=slider.parentElement;
  const resetBtn=root.querySelector(`[data-reset="${id}"]`);
  const cfg=snapMap[id];
  const syncSnap=val=>{
   const num=(val===''||val==null||!Number.isFinite(Number(val)))?cfg.def:Number(val);
   const atDef=Math.abs(num-cfg.def)<1e-6;
   wrap.classList.toggle('at-default',atDef);
   if(resetBtn)resetBtn.hidden=atDef;
  };
  slider.oninput=()=>{
   if(cfg.sym){
    let pos=Number(slider.value);
    if(Math.abs(pos)<=cfg.tol){pos=0;slider.value='0'}
    const val=posToSpeed(pos);
    input.value=String(val);
    syncSnap(val);
   }else{
    let val=Number(slider.value);
    if(cfg.tol&&Math.abs(val-cfg.def)<=cfg.tol){val=cfg.def;slider.value=String(val)}
    input.value=String(val);
    syncSnap(val);
   }
  };
  input.oninput=()=>{
   const num=(input.value===''||!Number.isFinite(Number(input.value)))?cfg.def:Number(input.value);
   slider.value=String(cfg.sym?speedToPos(num):num);
   syncSnap(num);
  };
  if(resetBtn)resetBtn.onclick=()=>{
   slider.value=String(cfg.sym?0:cfg.def);
   input.value=String(cfg.def);
   syncSnap(cfg.def);
   input.dispatchEvent(new Event('input',{bubbles:true}));
  };
 });
 if($('#emotion')?.tagName==='INPUT')$('#emotion').placeholder='留空由模型决定';
 $('#voice-name').placeholder='声音名称';
 if(controls)$('#voice-id').placeholder=host?(host.default_voice?'留空默认使用 AstrBot 音色：'+host.default_voice:'留空默认使用 AstrBot 后台音色'):'默认音色';
 const read=()=>({...v,name:$('#voice-name').value,...(controls?{
  emotion:$('#emotion')?.value||'',pitch:$('#pitch')?.value,voice_id:$('#voice-id').value,speed:$('#speed').value,volume:$('#volume')?.value
 }:{})});
 const resume=d=>editVoice(p,i,d,back);
 const initial=inline&&desk?.id===v.id?desk.initial:(state.voices[i]||v);
 const normNum=(val,def)=>{
  if(val===''||val==null)return String(def);
  const n=Number(val);
  return Number.isFinite(n)?String(n):String(val);
 };
 const signature=o=>{
  const c=controlsFor(o),volOk=['fish_audio','minimax'].includes(c?.protocol),isMini=c?.protocol==='minimax';
  return JSON.stringify([
   String(o.name??'').trim(),
   sourceKey(o),
   String(o.voice_id??'').trim(),
   c?normNum(o.speed,1):'',
   volOk?normNum(o.volume,0):'',
   isMini?normNum(o.pitch,0):'',
   c&&!(c.protocol==='openai'&&sharedModel(o).startsWith('tts-1'))?String(o.emotion??'').trim():''
  ]);
 };
 // 在同一份编辑草稿中，切换模型再返回时恢复该模型的音色参数。
 const choose=(d,key,model)=>{
  const drafts=d.drafts||new Map();
  drafts.set(current,{emotion:d.emotion,pitch:d.pitch,model_id:d.model_id,voice_id:d.voice_id,speed:d.speed,volume:d.volume});
  const defaults=model?voiceDefaults(model):{voice_id:'',speed:undefined,volume:undefined};
  resume({...d,drafts,emotion:"",pitch:undefined,model_id:undefined,...defaults,...drafts.get(key),active_custom_tts_id:model?.id||'',
   tts_provider_id:key.startsWith('p:')?key.slice(2):''});
 };
 const chooseConnection=d=>{
  const backToVoice=()=>resume(d);
  const customRows=state.models.map(model=>{
   const key='m:'+model.id,sel=current===key,users=modelUsers(model).length;
   const sub=[protocols[model.protocol],model.model,users?users+' 个声音共用':'暂未绑定声音'].filter(Boolean).join(' · ');
   return `<div class="option-row ${sel?'selected':''}">
    <button type="button" class="option-main" data-conn="${esc(key)}" aria-pressed="${sel}">
     <span class="tile">${icon('server')}</span>
     <span class="option-copy"><strong class="cut">${esc(connectionName(model))}</strong><small class="cut">${esc(sub)}</small></span>
    </button>
    <div class="option-tools">
     ${action('editConn','pen','编辑共享连接')}
     ${action('delConn','bin','删除连接','icon trash')}
    </div></div>`;
  }).join('');
  const hostList=state.providers.filter(o=>o.protocol);
  const hostRows=hostList.map(h=>{
   const key='p:'+h.id,sel=current===key;
   const users=state.voices.filter(o=>o.tts_provider_id===h.id).length;
   const hModel=state.hostModels.get(h.id)||Object.values(CTTS_PRESETS).find(o=>o.protocol===h.protocol)?.model||'';
   const sub=[protocols[h.protocol],hModel,users?users+' 个声音共用':'','AstrBot 托管'].filter(Boolean).join(' · ');
   return `<div class="option-row ${sel?'selected':''}">
    <button type="button" class="option-main" data-conn="${esc(key)}" aria-pressed="${sel}">
     <span class="tile hosted">${icon('layers')}</span>
     <span class="option-copy"><strong class="cut">${esc(h.label||h.id)}</strong><small class="cut">${esc(sub)}</small></span>
    </button>
    <div class="option-tools">
     ${action('editHostConn','pen','设置供应商模型')}
    </div></div>`;
  }).join('');
  const sections=[];
  if(customRows)sections.push(`<div class="conn-group"><small class="conn-title">插件直连 API</small>${customRows}</div>`);
  if(hostRows)sections.push(`<div class="conn-group"><small class="conn-title">AstrBot 后台供应商（请在 AstrBot 后台增删）</small>${hostRows}</div>`);
  popup('选择供应商',sections.join('')||'<small class="empty-library">还没有可用的供应商，点击下方「接入新 API」添加。</small>',
   `<button type="button" class="btn primary" id="connAdd">${icon('plus')}接入新 API</button>`,backToVoice);
  $('#connAdd').onclick=()=>editModel(null,model=>choose(d,'m:'+model.id,model),()=>chooseConnection(d));
  dialog.querySelectorAll('[data-conn]').forEach(btn=>{
   const key=btn.dataset.conn,row=btn.parentElement;
   const cm=key.startsWith('m:')?state.models.find(o=>'m:'+o.id===key):null;
   const ch=key.startsWith('p:')?hostList.find(o=>'p:'+o.id===key):null;
   btn.onclick=()=>{
    if(inline)dialog.close();
    choose(d,key,cm);
   };
   const eBtn=row.querySelector('[data-a=editConn]');
   if(eBtn&&cm)eBtn.onclick=()=>editModel(cm,()=>chooseConnection(d),()=>chooseConnection(d));
   const dBtn=row.querySelector('[data-a=delConn]');
   if(dBtn&&cm)dBtn.onclick=()=>confirmRemoval('连接',cm.name,modelUsers(cm),()=>{
    state.models.splice(state.models.indexOf(cm),1);
    if(d.active_custom_tts_id===cm.id){d.active_custom_tts_id='';d.voice_id='';delete d.speed;delete d.volume}
    syncModels();
   },()=>chooseConnection(d));
   const hBtn=row.querySelector('[data-a=editHostConn]');
   if(hBtn&&ch)hBtn.onclick=()=>editHost(ch,d,()=>chooseConnection(d));
  });
 };
 $('#model').onclick=()=>chooseConnection(read());
 root.querySelectorAll('[data-api]').forEach(btn=>btn.onclick=()=>{
  const {key,model}=connections[btn.dataset.api];
  choose(read(),key,model);
  if(!mobile.matches)$('#voice-name').focus({preventScroll:true});
 });
 $('#addModel').onclick=()=>{
  const d=read();
  editModel(null,model=>choose(d,'m:'+model.id,model),()=>resume(d));
 };
 if(host){
  root.querySelector('[data-a=modify]').onclick=()=>{
   const d=read();
   editHost(host,d,()=>resume(d));
  };
 }
 if(m){
  root.querySelector('[data-a=modify]').onclick=()=>{
   const d=read();
   editModel(m,()=>resume({...d,volume:d.volume??0}),()=>resume(d));
  };
  root.querySelector('[data-a=removeItem]').onclick=()=>{
   const d=read();
   confirmRemoval('连接',m.name,modelUsers(m),()=>{
    state.models.splice(state.models.indexOf(m),1);
    d.active_custom_tts_id='';d.voice_id='';delete d.speed;delete d.volume;
   },()=>resume(d));
  };
 }
 const buildVoice=(saving=false)=>{
  const d=read();
  if(!controls)return warn('请选择供应商或接入新 API');
  if(saving&&!d.name.trim())return warn('请输入声音名称');
  if(!$('#speed').checkValidity())return warn('语速范围为 '+min+' 到 2，最多两位小数');
  if(volumeSupported&&!$('#volume').checkValidity())return warn('音量范围为 -20 到 20 dB，最多一位小数');
  if($('#pitch')&&!$('#pitch').checkValidity())return warn('音调应为 -12 到 12 的整数');
  $('#error').textContent='';
  return {id:d.id,name:d.name.trim()||'试听',active_custom_tts_id:m?m.id:'',
   tts_provider_id:m?'':d.tts_provider_id,voice_id:controls?d.voice_id.trim():'',
   ...(!m&&d.model_id&&!state.hostModels.has(d.tts_provider_id)?{model_id:d.model_id}:{}),
   ...(d.emotion.trim()?{emotion:d.emotion.trim()}:{}),
   ...(d.pitch?{pitch:Number(d.pitch)}:{}),
   ...(controls&&d.speed!==''?{speed:Number(d.speed)}:{}),
   ...(volumeSupported&&d.volume!==''?{volume:Number(d.volume)}:{})};
 };
 bindStudio(buildVoice);
 $('#play').disabled=!controls;
 if(!controls)$('#playerNote').textContent='选择供应商后即可试听。';
 const commit=()=>{
  const voice=buildVoice(true);
  if(!voice)return false;
  const index=i??state.voices.length;
  state.voices[index]=voice;
  syncModels();
  if(p)p.voice=index;
  voiceUsers(index).forEach(refresh);
  desk=null;studioAdding=false;
  if(inline)pendingVoiceSave=voice;
  endSample();state.test.voice=index;displayVoice();
  flushChanges();
  if(back&&i!=null){back();return false}
 };
 if(inline){
  desk={id:v.id,i,initial,commit,changed:false};
  const update=()=>{
   desk.changed=signature(read())!==signature(initial)||!!root.querySelector(':invalid');
   $('#error').textContent='';
   $('#voiceState').textContent=i==null?'未保存（离开消失）':(desk.changed?'未保存':'');
   $('#voiceState').classList.toggle('unsaved',i==null||desk.changed);
   if($('#stageVoiceName'))$('#stageVoiceName').textContent=$('#voice-name').value.trim()||(i==null?'临时新声音':'未命名声音');
   if($('#stageBadge')){
    $('#stageBadge').hidden=i!=null&&!desk.changed;
    $('#stageBadge').textContent=i==null?'临时 · 未保存':'已修改 · 未保存';
   }
   $('#resetVoice').hidden=i!=null&&!desk.changed;
   $('#saveVoice').disabled=!controls||(!desk.changed&&i!=null);
   if($('#continueVoice'))$('#continueVoice').disabled=!controls;
  };
  root.querySelector('.voice-fields').oninput=update;
  $('#saveVoice').onclick=commit;
  update();
 }else finish(commit);
 if($('#continueVoice'))$('#continueVoice').onclick=()=>{
  if(commit()===false)return;
  const added=state.voices[state.test.voice];
  studioAdding=true;
  addFromSource(null,added,back);
  const note=document.createElement('small');
  note.className='added-note';
  note.setAttribute('role','status');
  note.textContent='已添加「'+added.name+'」，可继续添加同一供应商的声音。';
  $('#previewSlot .connection').after(note);
  $('#voice-name').focus({preventScroll:true});
 };
}
const knownModels={
 openai:['gpt-4o-mini-tts','tts-1','tts-1-hd'],
 fish_audio:['s1','s2-pro','speech-1.5'],
 minimax:['speech-2.8-hd','speech-2.8-turbo','speech-02-hd','speech-02-turbo'],
 mimo:['mimo-v2.5-tts','mimo-v2.5-tts-voicedesign']
};
function modelFields(value){
 return `<div class="field"><label for="catalog">语音模型</label>
  <select id="catalog"></select>
  <input id="modelId" aria-label="自定义模型 ID" maxlength="120" placeholder="输入模型 ID" value="${esc(value)}">
  <small id="probeStatus" role="status">测试连接可读取模型列表，部分接口可能产生合成费用。</small></div>`;
}
function bindCatalog(protocol,request){
 const picker=$('#catalog'),input=$('#modelId'),status=$('#probeStatus'),btn=$('#ping');
 let generation=0;
 function fill(ids=[]){
  const choices=[...new Set([...ids,...(knownModels[protocol()]||[])])];
  const custom=!choices.includes(input.value);
  picker.innerHTML=choices.map((id,n)=>opt(id,id+(ids.length&&n>=ids.length?'（预设）':''),id===input.value)).join('')+opt('','手动输入模型 ID',custom);
  input.hidden=!custom;
 }
 picker.onchange=()=>{
  input.hidden=!!picker.value;
  input.value=picker.value;
  if(!input.hidden)input.focus();
 };
 const reset=()=>{
  generation++;btn.disabled=false;
  status.textContent='测试连接可读取模型列表，部分接口可能产生合成费用。';
  fill();
 };
 for(const el of dialog.querySelectorAll('#url,#key,#preset,#protocol')){
  el.addEventListener('input',reset);
  el.addEventListener('change',reset);
 }
 btn.onclick=async()=>{
  const body=request();
  if(!body)return;
  const ticket=++generation;
  btn.disabled=true;status.textContent='正在测试连接…';$('#error').textContent='';
  try{
   const result=await bounded(bridge.apiPost('tts/ping',body),22000);
   if(!btn.isConnected||ticket!==generation)return;
   const ids=result.models||[];
   fill(ids);
   status.textContent=ids.length?'已获取 '+ids.length+' 个模型，语音相关项优先。请试听确认支持。':'连接成功，接口未返回模型列表，可选预设或手填。';
   picker.scrollIntoView({block:'nearest'});
  }catch(err){
   if(ticket===generation)status.textContent=err.message||'连接失败';
  }finally{if(ticket===generation)btn.disabled=false}
 };
 reset();
}
function editHost(host,v,back){
 const used=state.voices.filter(o=>o.tts_provider_id===host.id);
 const conflict=new Set(used.map(sharedModel)).size>1;
 popup('供应商设置',`<p>${esc(host.label||host.id)} · ${esc(protocols[host.protocol])}</p>
  <small>API 地址和 Key 由 AstrBot 管理。</small>
  ${modelFields(sharedModel(v))}
  <small class="usage">${conflict?'旧声音使用了不同模型。确认后将统一模型。':''}此设置影响共用连接的 ${used.length} 个声音。</small>${errorBox}`,
  '<button class="btn soft" id="ping">测试连接</button>'+ok('确定'),back);
 bindCatalog(()=>host.protocol,()=>({tts_provider_id:host.id,model_id:$('#modelId').value.trim()}));
 dialog.querySelector('[data-a=ok]').onclick=()=>{
  const value=$('#modelId').value.trim();
  if(!value)return warn('请选择模型或输入模型 ID');
  state.hostModels.set(host.id,value);
  back();
 };
}
function editModel(existing,done,back){
 const m=existing||{...CTTS_PRESETS.fish,id:uid(),api_key:''};
 const formats={fish_audio:['mp3','wav','opus'],minimax:['mp3','wav','flac'],openai:['mp3','wav','opus','flac'],mimo:['wav','mp3','pcm16']};
 popup(existing?'编辑共享连接':'接入新 API',`
 ${existing?'':'<label class="field">接口预设<select id="preset">'+Object.entries(CTTS_PRESETS).map(([id,o])=>opt(id,o.name,false)).join('')+'</select></label>'}
 ${field('连接名称','m-name',m.name,80)}
 <label class="field">协议<select id="protocol">${Object.entries(protocols).map(([id,label])=>opt(id,label,id===m.protocol)).join('')}</select></label>
 ${field('API 地址','url',m.base_url,500,'url')}${field('API Key','key',m.api_key,500,'password')}
 ${modelFields(m.model)}
 <label class="field">音频格式<select id="format"></select></label>
 ${existing?'<small>修改连接设置会影响共用此连接的 '+modelUsers(m).length+' 个声音。</small>':''}
 ${errorBox}`, '<button class="btn soft" id="ping">测试连接</button>'+ok('确定'),back);
 const formatsFor=fmt=>{$('#format').innerHTML=formats[$('#protocol').value].map(f=>opt(f,f,f===fmt)).join('')};
 formatsFor(m.format);
 $('#protocol').onchange=()=>{formatsFor('');$('#modelId').value=knownModels[$('#protocol').value][0]};
 if($('#preset'))$('#preset').onchange=e=>{
  const o=CTTS_PRESETS[e.target.value];
  $('#m-name').value=o.name;$('#protocol').value=o.protocol;$('#url').value=o.base_url;
  $('#modelId').value=o.model;$('#key').value='';formatsFor(o.format);
 };
 const read=()=>({id:m.id,name:$('#m-name').value.trim(),protocol:$('#protocol').value,
  base_url:$('#url').value.trim(),api_key:$('#key').value.trim(),model:$('#modelId').value.trim(),
  format:$('#format').value});
 const valid=o=>{
  if(!o.name||!/^https?:\/\/[^/\s]+/i.test(o.base_url))return warn('请填写名称和有效的 API 地址');
  return true;
 };
 bindCatalog(()=>$('#protocol').value,()=>{
  const o=read();return valid(o)?{custom_tts_model:o}:null;
 });
 dialog.querySelector('[data-a=ok]').onclick=()=>{
  const o=read();if(!valid(o))return;
  if(!o.model)return warn('请选择模型或输入模型 ID');
  if(!existing&&state.models.length>=30)return warn('最多可添加 30 个连接');
  if(existing)Object.assign(existing,o);else state.models.push(o);
  syncModels();endSample();displayVoice();state.plans.forEach(refresh);done(o);
 };
}
const ruleFor=p=>state.rules.find(r=>r.id===p.ruleId);
const ruleUsers=r=>state.plans.filter(p=>p.ruleId===r.id);
const ruleBadge=r=>`<span class="tile ${r.id==='default'?'':'hosted'}">${icon(r.id==='default'?'shield':'rule')}</span>`;
function ruleSummary(r){
 const features=[];
 if(r.enable_custom_judge)features.push('自定义判断');
 if(r.enable_text_clean)features.push('文本清洗');
 if(r.skip_code_and_url)features.push('跳过代码和链接');
 if(r.skip_regex_rules)features.push('额外跳过条件');
 if(r.custom_prompt_template)features.push('提示词');
 return features.join(' · ')||'不清洗或跳过文本';
}
function ruleRows(p){
 return state.rules.map((r,i)=>{
  const selected=p?.ruleId===r.id;
  const used=ruleUsers(r).length;
  const label=(r.id==='default'?'默认 · ':'')+(used?used+' 个方案使用 · ':'')+ruleSummary(r);
  return `<div class="option-row ${selected?'selected':''}">
   <button class="option-main" data-rule="${i}" aria-pressed="${selected}">
    ${ruleBadge(r)}<span class="option-copy"><strong class="cut">${esc(r.name)}</strong><small class="cut">${esc(label)}</small></span>
   </button>
   <div class="option-tools">
    ${action('inspect','pen','编辑规则')}
    ${action('cloneRule','copy','复制规则')}
    ${action('removeItem','bin','删除规则','icon trash')}
   </div></div>`;
 }).join('');
}
function bindRules(root,p){
 const back=p?()=>chooseRule(p):null;
 root.querySelectorAll('[data-rule]').forEach(btn=>{
  const r=state.rules[btn.dataset.rule],row=btn.parentElement;
  const inspect=()=>editRule(r,null,back);
  btn.onclick=()=>{
   p.ruleId=r.id;refresh(p);dialog.close();
  };
  const view=row.querySelector('[data-a=inspect]');
  if(view)view.onclick=inspect;
  const clone=row.querySelector('[data-a=cloneRule]');
  if(clone)clone.onclick=()=>editRule(null,p,back,r);
  const remove=row.querySelector('[data-a=removeItem]');
  if(remove)remove.onclick=()=>confirmRemoval('规则',r.name,ruleUsers(r),()=>{
   const users=ruleUsers(r);
   state.rules.splice(state.rules.indexOf(r),1);
   for(const plan of users){plan.ruleId='';refresh(plan)}
  },back||(()=>dialog.close()));
 });
}
function chooseRule(p){
 popup('选择语音规则',ruleRows(p)||'<small class="empty-library">还没有规则，新建后即可选用。</small>',`<button class="btn primary" id="createRule">${icon('plus')}新建规则</button>`);
 $('#createRule').onclick=()=>editRule(null,p,()=>chooseRule(p));
 bindRules(dialog,p);
}
function editRule(existing,p,back,copy){
 const r=existing||copy||state.template;
 const users=existing?ruleUsers(existing):[];
 const name=existing?r.name:copy?r.name.slice(0,250)+' 副本':'';
 const section=(symbol,title,hint,body,key='')=>`<section class="rule-part" data-switch="${key}">
  <div class="control"><div class="gather">${icon(symbol)}<strong>${title}</strong></div>
  ${key?toggle('ruleSwitch',r[key],title):''}</div>
  <small>${hint}</small>${body}</section>`;
 const area=(label,key,placeholder)=>`<label class="rule-input">${label}
  <textarea maxlength="5000" rows="3" data-field="${key}" placeholder="${esc(placeholder)}">${esc(r[key])}</textarea></label>`;
 const optional=(label,key,body)=>`<details ${r[key]?'open':''}><summary>${label}</summary>${body}</details>`;
 const summary=users.length?`<div class="rule-users"><small>确认后同步更新以下 ${users.length} 个方案</small><div class="tags">${users.map(plan=>`<span class="cut" title="${esc(plan.name)}">${esc(plan.name)}</span>`).join('')}</div></div>`:'';
 const info=field('规则名称','rule-name',name,255)+(existing?.id==='default'?'<small class="builtin-note">新建方案会选用这条规则。</small>':'');
 const custom=area('判断条件','custom_judge_rules','例如，问候或表达情绪时优先发语音。');
 const clean=area('替换或删除文本','custom_clean_rules','TTS => 语音合成');
 const skip=area('每行一个关键词或正则表达式','skip_regex_rules','例如，订单号');
 const prompt=area('提示词模板','custom_prompt_template','用 {lang} 标记语言，保留 <voice>...</voice> 标签。');
 popup(existing?'编辑语音规则':copy?'复制语音规则':'新建语音规则',
  `<div class="rule-editor">${info}${summary}<div class="rule-grid">
  ${section('chat','自定义判断','智能判断开启时，让模型参考你写的条件决定是否发语音。',custom,'enable_custom_judge')}
  ${section('spark','文本清洗','朗读前移除网址、格式符号和动作描写。每行一条，只写原词即可删除。',optional('自定义替换','custom_clean_rules',clean),'enable_text_clean')}
  ${section('shield','跳过代码和链接','待朗读内容含代码块或网址时跳过语音。额外条件单独生效。',optional('额外跳过条件','skip_regex_rules',skip),'skip_code_and_url')}
  ${section('rule','双语提示词','简单模式生成双语台词时使用。留空使用内置模板。',optional('自定义模板','custom_prompt_template',prompt))}
  </div>${errorBox}</div>`,
  ok(p?'创建并选用':existing?'确定':'创建规则'),back);
 $('#rule-name').placeholder='例如，日常闲聊';
 const values={...r};
 dialog.querySelectorAll('[data-a=ruleSwitch]').forEach(btn=>{
  const key=btn.closest('.rule-part').dataset.switch;
  const input=btn.closest('.rule-part').querySelector('details,.rule-input');
  function update(){
   btn.setAttribute('aria-checked',String(values[key]));
   if(key!=='skip_code_and_url')input.hidden=!values[key];
  }
  btn.onclick=()=>{values[key]=!values[key];update()};
  update();
 });
 finish(()=>{
  const title=$('#rule-name').value.trim();
  if(!title){$('#rule-name').focus();return warn('请输入规则名称')}
  if(state.rules.some(item=>item!==existing&&item.name===title)&&title!==existing?.name)return warn('已有同名规则，请换一个名称');
  dialog.querySelectorAll('[data-field]').forEach(t=>values[t.dataset.field]=t.value.trim());
  values.id=existing?.id||uid();values.name=title;
  if(existing)Object.assign(existing,values);else state.rules.push(values);
  if(p){p.ruleId=values.id;refresh(p)}
  users.forEach(refresh);
  if(back&&!p){back();return false}
 });
}
function access(k){
 const key=k+'list_umos',draft=new Set(state.cfg[key]);
 popup((k==='white'?'白名单':'黑名单')+' · 选择会话',`
  <input type="search" id="search" aria-label="搜索会话" placeholder="搜索群聊、私聊或号码">
  <details class="manual-access"><summary>手动添加号码或会话 UMO</summary>
   <textarea id="entries" rows="3" aria-label="手动添加" placeholder="每行一条，支持批量粘贴"></textarea>
  </details><div id="choices"></div>${errorBox}`,'<button id="reloadTargets" class="link">刷新列表</button>'+ok('确定'));
 function update(){
  const q=$('#search').value.trim().toLowerCase();
  const all=new Map(keys.slice(people+1).map((umo,i)=>[umo,labels[i+people+1]]));
  for(const umo of draft)if(!all.has(umo))all.set(umo,umo);
  $('#choices').innerHTML=[...all].map(([umo,label])=>{
   if(!(label+' '+umo).toLowerCase().includes(q))return '';
   return `<label class="choice">${icon('chat')}<span>${esc(label)}${label!==umo?`<small>${esc(umo)}</small>`:''}</span>
    <input type="checkbox" value="${esc(umo)}" ${draft.has(umo)?'checked':''}></label>`;
  }).join('')||`<small class="empty-library">${q?'未找到匹配的会话':'还没有记录，可刷新列表或手动添加。'}</small>`;
  count();
 }
 function count(){
  dialog.querySelector('[data-a=ok]').textContent='确定'+(draft.size?' ('+draft.size+')':'');
 }
 $('#choices').onchange=({target})=>{
  if(target.checked)draft.add(target.value);else draft.delete(target.value);
  count();
 };
 $('#search').oninput=update;
 $('#reloadTargets').onclick=async e=>{
  const btn=e.currentTarget;btn.disabled=true;
  try{
   const data=await bounded(bridge.apiGet('sessions'));
   if(!btn.isConnected||!dialog.open)return;
   mergeSessions(data.sessions);renderGeneral();update();btn.textContent='已刷新';
  }catch{btn.textContent='重试'}finally{btn.disabled=false}
 };
 update();
 finish(()=>{
  const extra=$('#entries').value.split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
  const entries=[...new Set([...draft,...extra])];
  if(entries.length>500)return warn('最多 500 条');
  state.cfg[key]=entries;renderGeneral();
 });
}
function move(p,step){
 const index=state.plans.indexOf(p);
 const dest=index+step;
 if(dest<0||dest>=state.plans.length)return;
 state.plans.splice(index,1);state.plans.splice(dest,0,p);syncOrder();
 list.querySelector('[data-id="'+p.id+'"] .handle').focus({preventScroll:true});
}
function options(p){
 const i=state.plans.indexOf(p);
 popup(p.name,`<button class="choice" id="raise" ${i===0?'disabled':''}>${icon('up')}上移</button>
 <button class="choice" id="lower" ${i===state.plans.length-1?'disabled':''}>${icon('down')}下移</button>
 <button class="choice" id="edit">${icon('pen')}重命名</button>
`);
 $('#raise').onclick=()=>{dialog.close();move(p,-1)};
 $('#lower').onclick=()=>{dialog.close();move(p,1)};
 $('#edit').onclick=()=>rename(p);
}
function deletePlan(p){
 confirmRemoval('方案',p.name,[],()=>{
  state.plans.splice(state.plans.indexOf(p),1);
  openSet.delete(p.id);

  list.querySelector('[data-id="'+p.id+'"]').remove();
  $('#count').textContent=state.plans.length;
 },()=>dialog.close());
}
function addPlan(copy){
 const p=copy?{...structuredClone(copy),id:next++,name:copy.name.slice(0,250)+' 副本'}:makePlan({name:'新方案',enabled:true,muted:false,personas:[],sessions:[],settings:fresh()},next++);
 if(!copy)return chooseTargets(p,true);
 insertPlan(p,copy);
}
function insertPlan(p,copy){
 if(copy) state.plans.splice(state.plans.indexOf(copy)+1,0,p);
 else state.plans.unshift(p)
 $('#count').textContent=state.plans.length;
 const slot=copy?list.querySelector('[data-id="'+copy.id+'"]'):list;
 slot.insertAdjacentHTML(copy?'afterend':'afterbegin',card(p));
 const node=list.querySelector('[data-id="'+p.id+'"]');
 fadeIn(node);controlPlan(p,'fold');
 if(!copy){
  requestAnimationFrame(()=>{
   node.querySelector(p.targets.length?'[data-a=voices]':'[data-a=targets]').focus({preventScroll:true});
   node.scrollIntoView({block:'start',behavior:reduce.matches?'instant':'smooth'});
  });
  return;
 }
 node.scrollIntoView({block:'nearest',behavior:reduce.matches?'instant':'smooth'});
 const btn=node.querySelector('.name');
 const input=document.createElement('input');
 input.value=p.name;input.maxLength=255;input.setAttribute('aria-label','方案名称');
 btn.replaceWith(input);input.select();
 input.onkeydown=e=>{if(e.isComposing)return;if(e.key==='Escape')input.value=p.name;if(['Escape','Enter'].includes(e.key))input.blur()};
 input.onblur=()=>{p.name=input.value.trim()||p.name;btn.querySelector('.cut').textContent=p.name;btn.querySelector('.cut').title=p.name;input.replaceWith(btn)};
}
document.addEventListener('click',e=>{
 if(e.target===dialog){const box=dialog.getBoundingClientRect();if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)dismiss();return}
 if(e.target.matches('input,select,textarea'))return;
 const btn=e.target.closest('[data-a]');
 if(!btn||btn.disabled)return;
 const p=getPlan(btn.closest('article')?.dataset.id),a=btn.dataset.a;
 if(a==='cancel')return dismiss();
 if(a==='save')return saveSettings();
 if(a==='retry'){
  failed=false;$('#failure').hidden=true;$('#sync').textContent='';
  if(retrySettings&&settingsChanged()&&JSON.stringify(retrySettings)===JSON.stringify(settingsSnapshot()))saveSettings();else flushChanges();
  return;
 }
 if(a==='new')return addPlan();
 if(a==='another')return guardVoice(()=>{
  studioAdding=true;
  const seed=state.voices[state.test.voice];
  displayVoice();
  if(seed)addFromSource(null,seed);
  $('#previewSlot').scrollIntoView({block:'nearest',behavior:reduce.matches?'instant':'smooth'});
 });
 if(a==='hint'){const [title,content]=info[btn.dataset.key];popup(title,'<p>'+content+'</p>');return}
 if(a==='undo')return restoreSettings();
 if(a==='rules')return state.rules.length?chooseRule(p):editRule(null,p);
 if(a==='whitelist'||a==='blacklist')return access(a.slice(0,-4));
 if(a==='removeAccess'){
  state.cfg[btn.dataset.k+'list_umos'].splice(Number(btn.dataset.i),1);renderGeneral();return;
 }
 if(a==='white'||a==='black'){
  state[a]=!state[a];renderGeneral();
  const control=$('#general [data-a='+a+']');
  control.focus({preventScroll:true});
  if(state[a])$('#'+a+'-sessions .select').scrollIntoView({block:'nearest'});
  return;
 }
 if(['master','clean'].includes(a)){const k=a==='master'?'enabled':a;state[k]=!state[k];btn.setAttribute('aria-checked',String(state[k]));return}
 if(!p)return;
 if(a==='fold'||a==='rename'&&!openSet.has(p.id))return controlPlan(p,'fold');
 if(a==='rename')return rename(p);
 if(a==='collapse')return controlPlan(p,'collapse');
 if(a==='simple'){p.advanced=!p.advanced;btn.setAttribute('aria-checked',String(!p.advanced));return}
 if(a==='enabled'){
  p.enabled=!p.enabled;btn.setAttribute('aria-checked',String(p.enabled));
  btn.closest('.card').classList.toggle('disabled',!p.enabled);
  return;
 }
 if(a==='remove'){p.targets=p.targets.filter(i=>i!==Number(btn.dataset.i));refresh(p);return}
 if(a==='targets')return chooseTargets(p);
 if(a==='voices')return state.voices.length?chooseSound(p):editVoice(p);
 if(a==='audition'){
  state.test.voice=p.voice;studioAdding=false;location.hash='/studio';return;
 }
 if(a==='deletePlan')return deletePlan(p);
 if(a==='copy')return addPlan(p);
 if(a==='options')return options(p);
 if(a==='tendency'||a==='smart'){
  p[a]=a==='smart'?btn.dataset.n==='1':Number(btn.dataset.n);
  refresh(p);
  list.querySelector(`[data-id="${p.id}"] [data-a="${a}"][aria-pressed=true]`)?.focus({preventScroll:true});
 }
});
list.addEventListener('change',e=>{
 const k=e.target.dataset.key;if(!k)return;
 const p=getPlan(e.target.closest('article').dataset.id);
 if(e.target.type==='number'){
  p[k]=Math.max(Number(e.target.min),Math.min(Number(e.target.max),Math.round(Number(e.target.value))));
  e.target.value=p[k];
 }else if(k==='out'){
  p.muted=e.target.value==='仅发文字';
  if(!p.muted)p.out=e.target.value;
  refresh(p);
 }else if(k==='lang'&&e.target.value==='自定义…'){
  const wrap=e.target.closest('.select-wrap');
  wrap.hidden=true;
  const line=document.createElement('div');
  line.className='language-edit';
  line.innerHTML=`<input aria-label="语言或方言" maxlength="64" placeholder="语言或方言" value="${esc(languages.includes(p.lang)?'':p.lang)}">
   ${action('applyLang','check','确定语言')}${action('cancelLang','x','取消输入')}`;
  wrap.after(line);
  const input=line.querySelector('input');
  const finishLang=apply=>{
   const val=input.value.trim();
   if(apply&&(!val||val==='自定义…')){input.focus();return}
   if(apply)p.lang=val;
   refresh(p);flushChanges();
  };
  line.querySelector('[data-a=applyLang]').onclick=()=>finishLang(true);
  line.querySelector('[data-a=cancelLang]').onclick=()=>finishLang(false);
  input.onkeydown=ev=>{
   if(ev.isComposing)return;
   if(['Enter','Escape'].includes(ev.key)){ev.preventDefault();finishLang(ev.key==='Enter')}
  };
  input.focus();input.select();
 }else{p[k]=e.target.value;refresh(p)}
});
document.addEventListener('keydown',e=>{
 if($('#leaveVoice').open)return;
 if(dialog.open){if(dialog.querySelector('.studio-page'))return;if(e.key==='Enter'&&!e.isComposing&&e.target.closest('#manual')){e.preventDefault();$('#manual button').click();return}if(e.key==='Enter'&&!e.isComposing&&e.target.tagName==='INPUT'&&e.target.type==='text')dialog.querySelector('[data-a=ok]')?.click();return}
 if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s'){e.preventDefault();document.activeElement.blur();if(page==='general')saveSettings();else if(page==='studio')$('#saveVoice')?.click();else flushChanges()}
 if(e.target.closest('.handle')&&['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();move(getPlan(e.target.closest('article').dataset.id),e.key==='ArrowUp'?-1:1)}
});
let drag;
list.addEventListener('pointerdown',e=>{
 if(e.button!==0||drag||state.plans.length<2||!e.target.closest('.handle'))return;
 const node=e.target.closest('article');
 const box=node.getBoundingClientRect();
 drag={node,y:e.clientY,start:e.clientY,box,id:e.pointerId,offset:e.clientY-box.top};
 list.setPointerCapture(e.pointerId);
});
function position(){
 const d=drag;
 if(!d?.ghost)return;
 d.ghost.style.transform='translate3d(0,'+(d.y-d.offset-d.box.top)+'px,0) scale(1.012)';
 const others=[...list.children].filter(n=>n!==d.node);
 const y=d.y-list.getBoundingClientRect().top;
 const before=others.find(n=>y<n.offsetTop+n.offsetHeight/2)||null;
 if(before!==d.node.nextElementSibling)flip(()=>list.insertBefore(d.node,before),d.node);
}
function tick(){
 if(!drag?.ghost)return;
 const y=drag.y;
 if(y<66||y>innerHeight-66){scrollBy(0,y<66?-Math.min(18,(66-y)*.24):Math.min(18,(y-innerHeight+66)*.24));position()}
 drag.frame=requestAnimationFrame(tick);
}
list.addEventListener('pointermove',e=>{
 if(!drag||e.pointerId!==drag.id)return;
 if(!e.buttons&&e.pointerType==='mouse')return drop(true);
 drag.y=e.clientY;
 if(!drag.ghost){
  if(Math.abs(drag.start-e.clientY)<5)return;
  const g=drag.ghost=drag.node.cloneNode(true);
  g.classList.add('ghost');g.style.width=drag.box.width+'px';g.style.left=drag.box.left+'px';
  g.style.top=drag.box.top+'px';g.style.transformOrigin='center '+drag.offset+'px';g.inert=true;
  document.body.appendChild(g);
  drag.node.classList.add('placeholder');
  document.body.classList.add('sorting');tick();
 }
 position();
});
function drop(cancel){
 if(!drag)return;
 if(list.hasPointerCapture(drag.id))list.releasePointerCapture(drag.id);
 if(drag.ghost){
  const {node,ghost,frame,box}=drag;
  cancelAnimationFrame(frame);document.body.classList.remove('sorting');
  if(!cancel)state.plans=[...list.children].map(n=>getPlan(n.dataset.id)).filter(Boolean);
  else syncOrder();
  const goal=node.getBoundingClientRect().top-box.top;
  const landing=ghost.animate([{transform:ghost.style.transform,opacity:.97},{transform:'translateY('+goal+'px)',opacity:1}],
   {duration:reduce.matches?0:210,easing:'cubic-bezier(.16,.78,.22,1)',fill:'forwards'});
  landing.onfinish=()=>{node.classList.remove('placeholder');node.style.transition='none';void node.offsetHeight;node.style.transition='';ghost.remove()};
 }
 drag=null;
}
window.addEventListener('blur',()=>drop(true));
document.addEventListener('visibilitychange',()=>{if(document.hidden)drop(true)});
list.addEventListener('pointerup',()=>drop(false));
list.addEventListener('pointercancel',()=>drop(true));
list.addEventListener('lostpointercapture',()=>drop(true));
document.addEventListener('keydown',e=>{if(e.key==='Escape')drop(true)});
let dirtyTimer;
for(const event of ['click','change','pointerup','keydown','focusout']){
 document.addEventListener(event,e=>{
  if(e.type==='keydown'&&!e.target.closest('.handle'))return;
  if(dialog.open&&e.type!=='click')return;
  if(e.type==='pointerup'&&!drag)return;
  clearTimeout(dirtyTimer);dirtyTimer=setTimeout(flushChanges,0);
 },true);
}
const backTopBtn=$('#backTop');
function updateBackTop(){
 if(!backTopBtn)return;
 const show=window.scrollY>140&&!dialog.open&&!$('#leaveVoice').open;
 backTopBtn.hidden=!show;
 if(show){
  const label=page==='studio'?'回顶试听':'回到顶部';
  if(backTopBtn.dataset.label!==label){
   backTopBtn.dataset.label=label;
   backTopBtn.setAttribute('aria-label',label);
   backTopBtn.innerHTML=icon('up')+label;
  }
 }
}
if(backTopBtn){
 backTopBtn.onclick=()=>window.scrollTo({top:0,behavior:reduce.matches?'instant':'smooth'});
}
window.addEventListener('scroll',updateBackTop,{passive:true});
window.addEventListener('resize',()=>{updateBackTop();if(page==='studio'||dialog.open)drawWave()});
window.addEventListener('beforeunload',e=>{if(dirty()){e.preventDefault();e.returnValue=''}});
init();
