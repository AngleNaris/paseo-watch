import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build, stop } from "esbuild";
import { RN_SHIM, PASEO_SHIM } from "./browser-ui-shims.mjs";

const PASEO = PASEO_SHIM.replace(
  'export const Modal = Object.assign(() => null, { Content: () => null });',
  `export const Modal = Object.assign(({open, title, onOpenChange, children}) => {
    React.useEffect(() => {
      if (!open) return;
      const onKey = e => { if (e.key === "Escape") { e.preventDefault(); onOpenChange(false); } };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }, [open, onOpenChange]);
    if (!open) return null;
    const compact = innerWidth < 640;
    return React.createElement("div", {
      "data-testid": "paseo-modal-backdrop",
      style: {
        position: "fixed", inset: 0, zIndex: 80, display: "flex",
        alignItems: compact ? "flex-end" : "center", justifyContent: "center",
        padding: compact ? 0 : 20, backgroundColor: "rgba(0,0,0,0.48)",
      },
    }, React.createElement("section", {
      role: "dialog", "aria-modal": true, "aria-label": title,
      style: {
        display: "flex", flexDirection: "column",
        width: compact ? "100%" : "min(520px, calc(100vw - 40px))",
        maxHeight: compact ? "88vh" : "min(740px, calc(100vh - 40px))",
        backgroundColor: "var(--pw-ui-surface0)", border: "1px solid var(--pw-ui-border)",
        minWidth: 0,
      },
    },
      React.createElement("header", {
        style: {
          display: "flex", flexDirection: "row", alignItems: "center", justifyContent: "space-between",
          gap: 10, padding: "12px 16px", backgroundColor: "var(--pw-ui-surface)",
          borderBottom: "1px solid var(--pw-ui-border)", flexShrink: 0,
        },
      },
        React.createElement("h2", { style: { margin: 0, fontSize: 14, fontWeight: 600, color: "var(--pw-ui-fg)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, title),
        React.createElement("button", {
          type: "button", "aria-label": "关闭", onClick: () => onOpenChange(false),
          style: {
            display: "flex", alignItems: "center", justifyContent: "center",
            width: 28, height: 28, padding: 0, border: "1px solid transparent",
            backgroundColor: "transparent", color: "var(--pw-ui-muted)", cursor: "pointer",
            outline: "none", boxShadow: "none",
          },
        }, React.createElement(Icon, { name: "X", size: 15, color: "currentColor" })),
      ),
      children,
    ));
  }, {
    Content: ({children, style, contentContainerStyle}) => {
      const flat = s => Array.isArray(s) ? Object.assign({}, ...s.filter(Boolean).map(flat)) : (s || {});
      const norm = raw => {
        const s = flat(raw);
        for (const [k, sides] of Object.entries({
          paddingHorizontal: ["paddingLeft", "paddingRight"],
          paddingVertical: ["paddingTop", "paddingBottom"],
        })) {
          if (s[k] !== undefined) { for (const side of sides) s[side] = s[k]; delete s[k]; }
        }
        return s;
      };
      return React.createElement("div", {
        "data-testid": "paseo-modal-content",
        style: {
          flex: 1, minHeight: 0, overflowY: "auto", scrollbarWidth: "thin",
          scrollbarColor: "var(--pw-ui-muted) transparent",
          ...norm(style),
        },
      }, React.createElement("div", {
        style: { display: "flex", flexDirection: "column", padding: 24, gap: 16, ...norm(contentContainerStyle) },
      }, children));
    },
  });`,
).replace("...style, ...contentContainerStyle", "...(Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean)) : style), ...(Array.isArray(contentContainerStyle) ? Object.assign({}, ...contentContainerStyle.filter(Boolean)) : contentContainerStyle)") + `
  const row = ({label, hint, error, children, testID}) => React.createElement("div",
    {style:{display:"grid",gap:5,padding:"6px 0"}, "data-testid":testID}, label, children,
    hint && React.createElement("small",null,hint), error && React.createElement("small",{role:"alert",style:{color:"var(--pw-ui-accent)"}},error));
  export const SettingsSection = ({title, children}) => React.createElement("section",
    {style:{display:"grid",gap:8}}, React.createElement("h2",{style:{fontSize:15,margin:"6px 0"}},title),children);
  export const SettingsInput = p=>row({...p,children:React.createElement("input",{"aria-label":p.label,defaultValue:p.initialValue,placeholder:p.placeholder,disabled:p.disabled,onChange:e=>p.onChangeText(e.target.value)})});
  export const SettingsSwitch = p=>row({...p,children:React.createElement("input",{type:"checkbox","aria-label":p.label,checked:p.value,disabled:p.disabled,onChange:e=>p.onValueChange(e.target.checked)})});
  export const SettingsAction = p=>row({...p,children:React.createElement("button",{onClick:p.onPress,disabled:p.disabled},p.actionLabel)});
  export const useSettings=()=>React.useSyncExternalStore(window.__settings.subscribe,window.__settings.get);
  export const SidebarRow=()=>null;
`;

const entry = String.raw`
  import React from "react";
  import {createRoot} from "react-dom/client";
  import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
  import {WatchSettingsScreen} from "./client/WatchSettingsScreen";
  import {WatchBotConversation} from "./client/WatchBotConversation";
  import contribute from "./index.client";
  import {WatchQueuePanel} from "./client/WatchQueuePanel";
  import {WatchMemoryPanel} from "./client/WatchMemoryPanel";
  import {WatchCollapsible} from "./client/WatchCollapsible";
  import {contributeWatchTimelineCards} from "./client/WatchTimelineCards";
  import {ensureWatchCardStyles,mountWebTopTabs,openWatchImageLightbox} from "./client/web";
  import {WatchSettingsSchema} from "./shared/contracts";
  const params = new URLSearchParams(location.search);
  const theme = {colors:params.get("theme")==="light" ? {
    surface0:"#F7F8FA",surface1:"#FFFFFF",surface2:"#EEF1F5",border:"#D6DCE4",
    foreground:"#161B22",foregroundMuted:"#57606A",accent:"#76509C",accentForeground:"#FFFFFF",
    statusSuccess:"#1A7F37",statusWarning:"#9A6700",statusDanger:"#B62535",
  } : {
    surface0:"#121518",surface1:"#181C20",surface2:"#252B33",border:"#2E353F",
    foreground:"#EDF0F5",foregroundMuted:"#949EAE",accent:"#916DB0",accentForeground:"#FFFFFF",
    statusSuccess:"#4ADE80",statusWarning:"#F59E0B",statusDanger:"#F87171",
  }};
  const scene=params.get("scene")||"settings";
  const host={id:"review-host",label:params.get("host")||"本地测试主机"};
  const layout={compact:innerWidth<640,platform:"web"};
  const qc=new QueryClient({defaultOptions:{queries:{retry:false}}});
  const now=new Date().toISOString();
  const ago=mins=>new Date(Date.now()-mins*60_000).toISOString();
  const providers=[{id:"codex",label:"Codex",available:true,models:[{id:"review-model",label:"测试模型",thinkingOptions:["low","high"]}],modes:[]}];
  if(params.has("claude")) {
    const models=Array.from({length:18},(_,i)=>({id:"model-"+i,label:"Model "+i}));
    models.push({id:"anria",label:"anria",thinkingOptions:["low","high"]});
    providers.push({id:"claude",label:"Claude Code",available:true,models,modes:[{id:"default",label:"默认"}]});
  }
  let botProvider=params.get("provider")||"codex";
  let botModel=params.get("model")||(botProvider==="claude"?"anria":"review-model");
  let botModeId=botProvider==="claude"?"default":null;
  let persona=params.has("richMemories")
    ? "你是观星台值班搭档。\n1. 汇报时先给结论和需要拍板的选项，不粘贴冗长原始日志。\n2. 遇到高风险操作先确认影响范围，仅做插件级重载，不重启宿主守护进程。"
    : "已保存的人格设定";
  let memories=params.has("richMemories") ? [
    {id:"m-g1",key:"goal.bot-settings-kfl",category:"goal",scope:"paseo-watch",content:"依据 KFL 视觉规范重构观星 Bot 设定弹窗：分组清晰、按钮等宽主次分明、长期记忆分区独立且支持悬停操作。",updatedAt:ago(4)},
    {id:"m-g2",key:"goal.multi-host-sync",category:"goal",scope:"global",content:"保持本机与远端主机待关注队列状态同步，避免重复转发同一权限请求。",updatedAt:ago(35)},
    {id:"m-g3",key:"goal.clean-store-build",category:"goal",scope:"paseo-watch",content:"每次改动前后端均通过零 node_modules 洁净商店构建校验与类型检查。",updatedAt:ago(120)},
    {id:"m-p1",key:"pref.reply-style",category:"preference",scope:"global",content:"回复简短直给，藏起底层命令与行号细节，重点说明结果与需要拍板的事项。",updatedAt:ago(18)},
    {id:"m-p2",key:"pref.square-theme",category:"preference",scope:"global",content:"界面严格继承 FanFrame 直角炭灰与浅色体系，禁用焦点外框与阴影光环。",updatedAt:ago(90)},
    {id:"m-pr1",key:"proj.paseo-watch",category:"project",scope:"paseo-watch",content:"Paseo 多主机值班与异步调度插件，包含待关注队列、原生对话、长期记忆与跨主机媒体预览。",updatedAt:ago(240)},
    {id:"m-r1",key:"rule.no-daemon-restart",category:"rule",scope:"global",content:"严禁关闭、停止或重启 Paseo 守护进程；插件更新统一使用 paseo plugin reload。",updatedAt:ago(12)},
    {id:"m-r2",key:"rule.verify-real-pixels",category:"rule",scope:"global",content:"所有界面改动必须保存非隐藏目录的实拍截图并逐像素核对，覆盖宽屏与窄屏交互。",updatedAt:ago(60)},
    {id:"m-r3",key:"rule.clean-test-artifacts",category:"rule",scope:"global",content:"测试完成后确认临时浏览器进程与临时目录全部退出清理，不留残留端口。",updatedAt:ago(180)},
    {id:"m-h1",key:"host.test-desktop",category:"host",scope:"TEST-DESKTOP",content:"主力 Windows 开发主机，运行观星台本地插件源码目录与测试环境。",updatedAt:ago(300)},
    {id:"m-n1",key:"note.claude-catalog",category:"note",scope:"global",content:"Claude 模型目录包含 anria 等自定义模型，切换模型服务后需清空旧模型选择并保持列表完整。",updatedAt:ago(480)},
    {id:"m-n2",key:"note.long-unbroken-check",category:"note",scope:"paseo-watch",content:"校验超长文本与连续路径换行表现：https://example.invalid/paseo-watch/bot-settings/kfl-verification-long-segment-check-0123456789 不得引发横向溢出。",updatedAt:ago(720)},
  ] : [{id:"review-memory",key:"pref.tone",category:"preference",content:"先给结论，再说明需要我决定的事项。",updatedAt:now}];
  const baseEvent={seq:2,createdAt:now,category:"completed",serverId:null,hostLabel:host.label,agentId:"review-agent",
    agentTitle:"检查发布说明",workspaceId:"review-ws",workspaceName:"样例项目",provider:"codex",
    summary:"已完成版本说明核对。",detail:"两处旧链接已更新。\n仍需确认维护窗口。\n其余发布项已全部通过复查，可直接归档或打开原对话继续核对。",handled:false};
  const permEvent={id:"review-permission",seq:3,createdAt:now,category:"permission",serverId:null,hostLabel:host.label,agentId:"review-perm-agent",
    agentTitle:"发布前构建权限确认",workspaceId:"review-ws",workspaceName:"样例项目",provider:"codex",
    summary:"请求执行发布前构建校验脚本。",detail:"请求执行发布前构建校验脚本。\n将在样例项目目录运行只读类型检查并汇总结果。",handled:false,
    permission:{requestId:"req-review-1",kind:"tool",toolName:"bash",title:"执行发布前构建校验",description:"只读运行类型检查与单测。",resolved:false}};
  let events=[permEvent, {...baseEvent,id:"review-event"}, {...baseEvent,id:"review-handled",seq:1,handled:true}];
  const hosts=Array.from({length:23},(_,i)=>({serverId:i===0?host.id:"review-"+i,hostLabel:i===0?host.label:"测试主机 "+i,
    running:0,question:0,permission:1,failed:0,completed:1,totalActive:2,authoritative:i===0}));
  const counts={running:0,question:0,permission:1,failed:0,completed:1,totalActive:2,hosts};
  const status=()=>({running:false,botAgentId:"review-bot",botWorkspaceId:"review-ws",provider:botProvider,model:botModel,modeId:botModeId,thinkingOptionId:null,persona,error:null});
  const calls=[];
  window.__harness={toasts:[],calls, personaFails:true,async invokeRpc(name,input){
    calls.push({name,input});
    if(scene==="conversation" && ["watch.ensure-native-bot","watch.read-bot-conversation","watch.send-conversation","watch.trim-bot","watch.media.inspect","watch.media.chunk","watch.media.cancel","watch.media.fetch"].includes(name))
      return name==="watch.media.chunk" ? window.chatFixture(name,input).then(out=>Array.isArray(out)?new Uint8Array(out):out) : window.chatFixture(name,input);
    if(name==="watch.get-project-thread" && params.get("projects")==="1") return {
      ok:true,snapshotSeq:3,watchBotId:"review-bot",items:[],decisions:[],totalCount:1,hasMore:false,
      projects:[{projectKey:JSON.stringify([host.id,"proj-ws"]),serverId:host.id,workspaceId:"proj-ws",workspaceName:"星图观测工程",lastActivityAt:now,pendingCount:1,openDecisions:0}],
    };
    if(name==="watch.get-state") return {latestSeq:3,unreadCount:2,localHostLabel:host.label,counts,events,botMessages:[],botStatus:status(),activeAgents:[],providers,memories};
    if(name==="watch.get-bot-settings") return {pool:[],persona,providers};
    if(name==="watch.ensure-native-bot") return {ok:true,botAgentId:"review-bot"};
    if(name==="watch.save-bot-persona") {
      if(window.__harness.personaFails) return {ok:false,botStatus:status(),error:"internal fixture failure"};
      persona=input.persona;
      if(typeof input.provider==="string" && input.provider) botProvider=input.provider;
      if(typeof input.model==="string") botModel=input.model;
      if(typeof input.modeId==="string") botModeId=input.modeId||null;
      return {ok:true,botStatus:status()};
    }
    if(name==="watch.get-project-thread") return {ok:true,snapshotSeq:3,items:[],decisions:[],projects:[],totalCount:0,hasMore:false};
    if(name==="watch.save-dispatch-pool") return {pool:input.pool};
    if(name==="watch.upsert-memory") {
      const idx=memories.findIndex(x=>x.key===input.key);
      const item={id:idx>=0?memories[idx].id:"mem-"+(memories.length+1),key:input.key,category:input.category,scope:input.scope,content:input.content,updatedAt:new Date().toISOString()};
      if(idx>=0) memories=memories.map((x,i)=>i===idx?item:x);
      else memories=[item,...memories];
      return {ok:true,created:idx<0,memory:item};
    }
    if(name==="watch.delete-memory") memories=memories.filter(x=>x.id!==input.id);
    if(name==="watch.dismiss-event") {
      events=events.map(x=>x.id===input.eventId?{...x,handled:Boolean(input.handled)}:x);
      return {ok:true,event:events.find(x=>x.id===input.eventId)||null};
    }
    if(name==="watch.clear-handled") events=events.filter(x=>!x.handled);
    return {ok:true};
  }};
  const callbacks=new Set();
  let settings;
  function revise(patch) {
    settings={
      status:"ready",saving:false,revision:String(Number(settings?.revision??0)+1),
      values:{...(settings?.values??WatchSettingsSchema.parse({})),...patch},
      reload:async()=>true,reset:async()=>true,
      save:async(values)=>{calls.push({name:"settings.save",input:values}); revise(values); return true;},
    };
    callbacks.forEach(fn=>fn());
  }
  revise({});
  window.__settings={subscribe:fn=>{callbacks.add(fn);return ()=>callbacks.delete(fn)},get:()=>settings,revise};
  document.body.style.background=theme.colors.surface0;
  document.body.style.color=theme.colors.foreground;
  ensureWatchCardStyles(theme.colors);
  const mount=document.getElementById("root");
  const props={theme,host,layout,navigation:{openAgent(agentId,serverId){calls.push({name:"navigation.openAgent",input:{agentId,serverId}});}},params:{},onOpenSettings(){}};
  const imageData="data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="560" height="340" viewBox="0 0 560 340"><rect width="560" height="340" fill="#334554"/><path d="M0 280L130 130 210 237 351 61 560 300V340H0" fill="#9FAAB8"/><path d="M0 330L175 224 270 296 415 190 560 315V340H0" fill="#566475"/><circle cx="124" cy="80" r="30" fill="#F5D7A3"/></svg>');
  function Motion() {
    const [open,set]=React.useState(false);
    return React.createElement(React.Fragment,null,
      React.createElement("button",{"data-testid":"motion-trigger",onClick:()=>set(!open)},"详细记录"),
      React.createElement(WatchCollapsible,{open},React.createElement("p",{"data-testid":"motion-body",style:{minHeight:70}},"已完成两项检查。")));
  }
  function Timeline({botId=params.get("bot")}={}) {
    const renderers=new Map();
    contributeWatchTimelineCards({
      addTimelineTransformer:()=>()=>{},
      addTimelineRenderer:d=>{renderers.set(d.kind,d.Component);return ()=>{}},
    },()=>host.id,()=>botId || "review-bot");
    if(scene==="recent" || scene==="trim") return React.createElement(renderers.get("watch-context-restored"),{
      ...props, agentId:botId, timestamp:new Date(), item:window.__harness.card ?? {data:{
        reason:"history",turnCount:30,activeDispatchCount:1,recentDispatchCount:0,memoryCount:0,summary:"较早记录已归档",
      }},
    });
    const Receipt=renderers.get("watch-receipt");
    return React.createElement("div",{style:{padding:16}},React.createElement("div",{"data-message-id":"review-receipt"},
      React.createElement(Receipt,{...props,agentId:"review-bot",timestamp:new Date(),item:{data:{
        tool:"watch_dispatch_new_agent",status:"ok",agentTitle:"准备发布说明",message:"发布说明已核对。",hostLabel:host.label,workspaceName:"样例项目"
      }}})));
  }
  function Topbar() {
    React.useEffect(()=>{
      const settled = e => {
        if (["paseo-watch-host-dropdown","paseo-watch-project-dropdown"].includes(e.target.id) && e.animationName==="pwWebMenuEnter") {
          e.target.setAttribute("data-fixture-settled","true");
        }
      };
      document.addEventListener("animationend",settled);
      const tabs=mountWebTopTabs({serverId:host.id,hostLabel:host.label,supportsSplit:false,onSelectBot(){},onSelectQueue(){}});
      tabs.update({botWorkspaceId:"review-ws",knownHosts:hosts,theme:theme.colors,projects:Array.from({length:11},(_,i)=>({
        projectKey:JSON.stringify([host.id,"review-ws-"+i]),serverId:host.id,workspaceId:"review-ws-"+i,workspaceName:"样例项目 "+i,pendingCount:0,openDecisions:0,
      }))});
      return ()=>{document.removeEventListener("animationend",settled);tabs.destroy();};
    },[]);
    return React.createElement("div",{"data-testid":"workspace-pane-main",style:{height:"100%",display:"flex",flexDirection:"column"}},
      React.createElement("header",{"data-testid":"composer-dock-header"},
        React.createElement("div",{style:{display:"flex",alignItems:"center",height:40,background:theme.colors.surface1}},
          React.createElement("button",{"data-testid":"menu-button"},"菜单"),
          React.createElement("span",{"data-testid":"plugin-surface-title"},"观星台"))),
      React.createElement("main",{"data-testid":"agent-chat-scroll",style:{padding:16}},"隔离验收 · 样例会话"));
  }
  function TrimHost() {
    const [agentId,select]=React.useState("review-bot");
    const [screen,show]=React.useState(null);
    const [closed,setClosed]=React.useState(false);
    React.useEffect(()=>{
      window.__harness.closeSettings=()=>setClosed(true);
      const open = id => {
        calls.push({name:"select",id});
        select(id);
      };
      return contribute(new Proxy({
        paseo:{hosts:{list:async()=>({self:{serverId:host.id},hosts:[]})},agents:{ref:()=>({})}},
        rpc:(def,input)=>window.__harness.invokeRpc(def.name,input),
        subscribe:(_def,_input,emit)=>{window.__harness.emit=emit; return ()=>{};},
        addSettingsScreen:def=>{ show(()=>def.Component); return ()=>{}; },
        openScreen:input=>{
          calls.push({name:"openScreen",input});
          if (input?.screenId==="watchtower" && input.params?.agentId) open(input.params.agentId);
        },
        composers:({agentId:id})=>{
          if (!id) return [];
          if (params.has("noFocus") && id !== "review-bot") return [{focus:async()=>{ throw new Error("not ready"); }}];
          return [{focus:async()=>open(id)}];
        },
      },{get:(obj,key)=>key in obj ? obj[key] : ()=>()=>{}}));
    },[]);
    // Paseo's settings host only supplies theme/layout/host, without navigation.
    return agentId==="review-bot"
      ? <><div data-testid="old-timeline">旧对话</div>{screen && !closed && !params.has("auto") && React.createElement(screen,{theme,host,layout})}</>
      : <div data-testid="current-timeline" data-agent={agentId}>
          <Timeline botId={agentId}/>
          <input aria-label="发送消息" onKeyDown={e=>{
            if(e.key==="Enter") window.__harness.invokeRpc("fixture.send",{agentId,text:e.currentTarget.value})
              .then(()=>window.__harness.sent=true);
          }}/>
        </div>;
  }
  function ConversationHost() {
    const shellVersion = params.get("paseo");
    const [ screens, setScreens ] = React.useState({});
    const [ activeSurface, setActiveSurface ] = React.useState(() =>
      location.pathname.endsWith("/watch-queue") ? "watch-queue" : "watchtower");
    const [ activeParams, setActiveParams ] = React.useState({});
    const [ titleMounted, setTitleMounted ] = React.useState(true);
    const [ vw, setVw ] = React.useState(() => innerWidth);
    React.useEffect(()=>{
      if (!shellVersion) return;
      const onResize = () => setVw(innerWidth);
      window.addEventListener("resize", onResize);
      return () => window.removeEventListener("resize", onResize);
    }, [shellVersion]);
    React.useEffect(()=>{
      const h = window.__harness;
      h.observers = new Map();
      h.panelOpens = [];
      h.setTitleMounted = setTitleMounted;
      h.stream = (agentId,type="timeline") => h.observers.get(agentId)?.({agentId,event:{type}});
      const paseo = {
        hosts:{list:async()=>({self:{serverId:host.id,label:host.label},hosts:[]})},
        agents:{ref: agentId => ({timeline:{subscribe(fn){
          h.observers.set(agentId,fn);
          const off = () => { if (h.observers.get(agentId)===fn) h.observers.delete(agentId); };
          off.ready = Promise.resolve();
          return off;
        }}})},
      };
      // Exercise the old component in isolation. Only TrimHost uses the
      // production navigation and must always land in Paseo's own composer.
      const listeners = new Set();
      const watch = fn => { listeners.add(fn); return () => listeners.delete(fn); };
      h.emit = ev => listeners.forEach(fn => fn(ev.botStatus?.botAgentId));
      const open = (screenId,params) => {
        calls.push({name:"openScreen",input:{screenId,params}});
        if (!shellVersion || screenId==="watch-project") return;
        history.pushState({}, "", "/h/" + host.id + "/plugin/paseo-watch/surface/" + screenId + location.search);
        window.dispatchEvent(new Event("paseo-watch-nav"));
        setActiveSurface(screenId);
        setActiveParams(params ?? {});
      };
      const onQueue = () => open("watch-queue"), onWatch = () => open("watchtower");
      const onProject = projectKey => open("watch-project",{projectKey});
      const onSettings = () => open("watch-settings");
      setScreens({
        watchtower: p => React.createElement(WatchBotConversation,{...p,paseo,watch,onQueue,onSettings,onProject}),
        "watch-queue": p => React.createElement(WatchQueuePanel,{...p,onOpenWatch:onWatch,onOpenSettings:onSettings}),
      });
      if (!shellVersion) return;
      const tabs = mountWebTopTabs({serverId:host.id,hostLabel:host.label,supportsSplit:true,continuousBotScreen:true,
        onSelectBot:onWatch,onSelectQueue:onQueue,onOpenSettings:onSettings,onOpenProjectScreen:onProject});
      h.invokeRpc("watch.get-project-thread",{}).then(({projects})=>tabs.update({
        botWorkspaceId:"review-ws",knownHosts:hosts,theme:theme.colors,projects,
      }));
      return ()=>tabs.destroy();
    },[]);
    const Screen = screens[activeSurface];
    if (!shellVersion) return Screen ? React.createElement(Screen,props) : null;
    const compact = vw < 640;
    const body = Screen ? React.createElement(Screen,{...props,layout:{compact,platform:"web"},params:activeParams}) : null;
    const legacy = shellVersion === "0.20";
    const titleText = activeSurface === "watch-queue" ? "待关注" : "观星台";
    return React.createElement("div",{style:{display:"flex",width:"100%",height:"100vh",overflow:"hidden",background:theme.colors.surface0,color:theme.colors.foreground}},
      !compact && React.createElement("aside",legacy ? {"data-testid":"desktop-sidebar",style:{width:240,flexShrink:0,background:theme.colors.surface1,borderRight:"1px solid " + theme.colors.border,display:"flex",flexDirection:"column"}} :
        {id:"agent-list-gesture-host-desktop",style:{width:240,flexShrink:0,background:theme.colors.surface1,borderRight:"1px solid " + theme.colors.border,display:"flex",flexDirection:"column"}},
        !legacy && React.createElement("div",{style:{height:36,padding:"0 12px",borderBottom:"1px solid " + theme.colors.border,display:"flex",alignItems:"center",justifyContent:"space-between"}},
          React.createElement("button",{type:"button","data-testid":"menu-button","aria-label":"侧栏菜单",style:{background:"none",border:0,color:theme.colors.foregroundMuted,padding:4,cursor:"pointer"}},"≡"),
          React.createElement("div",{style:{display:"flex",gap:6}},
            React.createElement("button",{type:"button","data-testid":"sidebar-search","aria-label":"搜索",onClick:()=>calls.push({name:"sidebar-search"}),style:{background:"none",border:0,color:theme.colors.foregroundMuted,padding:4,cursor:"pointer"}},"⌕"),
            React.createElement("button",{type:"button","data-testid":"sidebar-global-new-workspace","aria-label":"新建工作区",onClick:()=>calls.push({name:"sidebar-new"}),style:{background:"none",border:0,color:theme.colors.foregroundMuted,padding:4,cursor:"pointer"}},"+"))),
        React.createElement("div",{"data-testid":"sidebar-nav-scroll",style:{padding:"10px 12px",display:"flex",flexDirection:"column",gap:6}},
          legacy && React.createElement("div",{style:{display:"flex",gap:8}},
            React.createElement("button",{type:"button","data-testid":"sidebar-search",onClick:()=>calls.push({name:"sidebar-search"}),style:{background:"none",border:0,color:theme.colors.foregroundMuted,cursor:"pointer"}},"搜索"),
            React.createElement("button",{type:"button","data-testid":"sidebar-global-new-workspace",onClick:()=>calls.push({name:"sidebar-new"}),style:{background:"none",border:0,color:theme.colors.foregroundMuted,cursor:"pointer"}},"新建工作区")),
          React.createElement("div",{style:{fontSize:12,fontWeight:600,color:theme.colors.accent,padding:"6px 8px",background:theme.colors.surface2}},"观星台"),
          React.createElement("div",{style:{fontSize:12,color:theme.colors.foregroundMuted,padding:"6px 8px"}},"星图观测工程"))),
      React.createElement("main",{"data-testid":"workspace-pane-main",style:{flex:1,minWidth:0,height:"100%",display:"flex",flexDirection:"column"}},
        compact
          ? React.createElement("div",{"data-testid":"floating-header"},
              React.createElement("div",{style:{display:"flex",flexDirection:"row",alignItems:"center",justifyContent:"space-between",minHeight:44,padding:"0 10px",background:theme.colors.surface1,borderBottom:"1px solid " + theme.colors.border}},
                React.createElement("button",{type:"button","data-testid":"menu-button","aria-label":"菜单",style:{background:"none",border:0,color:theme.colors.foregroundMuted,padding:6}},"≡"),
                titleMounted && React.createElement("span",{"data-testid":"plugin-surface-title"},titleText)))
          : React.createElement("header",{"data-testid":"composer-dock-header"},
              React.createElement("div",{style:{display:"flex",flexDirection:"row",alignItems:"center",justifyContent:"space-between",height:36,padding:"0 12px",background:theme.colors.surface1,borderBottom:"1px solid " + theme.colors.border}},
                React.createElement("button",{type:"button","data-testid":"menu-button","aria-label":"菜单",style:{background:"none",border:0,color:theme.colors.foregroundMuted,padding:4}},"≡"),
                titleMounted && React.createElement("span",{"data-testid":"plugin-surface-title"},titleText),
                React.createElement("div",null))),
        React.createElement("div",{style:{flex:1,minHeight:0,display:"flex",flexDirection:"column"}},body)),
      !compact && React.createElement("div",{"data-testid":"desktop-window-controls",style:{position:"fixed",top:0,right:0,width:132,height:35,display:"flex",alignItems:"center",justifyContent:"space-around",color:theme.colors.foregroundMuted,fontSize:12,pointerEvents:"none"}},"−","□","×"));
  }
  const content=scene==="conversation" ? React.createElement(ConversationHost)
    : scene==="trim" ? React.createElement(TrimHost)
    : scene==="topbar" ? React.createElement(Topbar)
    : scene==="timeline"||scene==="recent" ? React.createElement(Timeline)
    : scene==="memory" ? React.createElement("div",{style:{padding:16}},React.createElement(WatchMemoryPanel,{
      theme,memories,collapsible:true,defaultExpanded:false,onSave:async()=>true,onDelete:async()=>{},
    }))
    : scene==="queue"||scene==="dock" ? React.createElement(WatchQueuePanel,{...props,dockMode:scene==="dock"})
    : scene==="lightbox" ? React.createElement("div",{style:{padding:24}},
      React.createElement("button",{"data-testid":"lightbox-opener",onClick:()=>openWatchImageLightbox({url:imageData,title:"样例图片",theme:theme.colors})},"放大查看图片"),
      React.createElement("button",null,"背景按钮"))
    : scene==="motion" ? React.createElement(Motion)
    : React.createElement(WatchSettingsScreen,props);
  createRoot(mount).render(React.createElement(QueryClientProvider,{client:qc},content));
`;

export async function startKflFixture() {
  const root = fileURLToPath(new URL("../", import.meta.url));
  let bundle;
  try {
    const result = await build({
      stdin:{contents:entry,loader:"tsx",resolveDir:root},
      bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",
      define:{"process.env.NODE_ENV":'"production"'},
      plugins:[{name:"isolated-watch-host",setup(b){
        b.onResolve({filter:/^(react-native|@getpaseo\/plugin\/client(?:\/ui)?)$/},args=>({path:args.path,namespace:"watch-shim"}));
        b.onLoad({filter:/.*/,namespace:"watch-shim"},args=>({contents:args.path==="react-native"?RN_SHIM:PASEO,loader:"jsx",resolveDir:root}));
      }}],
    });
    bundle = result.outputFiles[0].text;
  } finally { await stop(); }
  const server=createServer((req,res)=>{
    if(req.url==="/bundle.js"){res.writeHead(200,{"Content-Type":"text/javascript; charset=utf-8"});res.end(bundle);return;}
    res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});
    res.end('<!doctype html><meta charset="utf-8"><style>*,*::before,*::after{box-sizing:border-box}body{margin:0;font:14px system-ui}#root{height:100vh;display:flex;flex-direction:column}textarea,input,select,button{font:inherit}[data-paseo-settings-card="1"]>[data-paseo-settings-row="1"]+[data-paseo-settings-row="1"]{border-top:1px solid var(--pw-ui-border)}</style><main id="root"></main><script src="/bundle.js"></script>');
  });
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const {port} = server.address();
  return {port,url:`http://127.0.0.1:${port}/`,close:()=>new Promise(resolve=>server.close(resolve))};
}
