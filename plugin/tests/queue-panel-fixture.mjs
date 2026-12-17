import { build, stop } from "esbuild";
import { fileURLToPath } from "node:url";

// Render the production React component; substitute only the host platform and
// data boundary. No daemon, real accounts, or persisted watch events are touched.
export async function queuePanelFixture({ watchtower = false, standalone = false } = {}) {
  const shim = `import React,{useSyncExternalStore} from 'react';
export const Platform={OS:'web'},Linking={openURL:async()=>{}},Alert={alert(){}};
function flatten(s){return Array.isArray(s)?Object.assign({},...s.filter(Boolean).map(flatten)):s||{}}
function nativeStyle(raw){const s={borderWidth:0,...flatten(raw)};if(typeof s.lineHeight==='number')s.lineHeight+='px';for(const [k,sides] of Object.entries({paddingHorizontal:['paddingLeft','paddingRight'],paddingVertical:['paddingTop','paddingBottom'],marginHorizontal:['marginLeft','marginRight'],marginVertical:['marginTop','marginBottom']})){if(s[k]!==undefined){for(const side of sides)s[side]=s[k];delete s[k]}}if(Object.keys(s).some(k=>/^border.*Width$/.test(k)&&s[k]>0))s.borderStyle='solid';return s}
function node(tag){return React.forwardRef(({children,style,testID,accessibilityLabel,accessibilityRole,accessibilityLiveRegion,onPress,onHoverIn,onHoverOut,onChangeText,numberOfLines,textAlignVertical,placeholderTextColor,pointerEvents,contentContainerStyle,resizeMode,...props},ref)=>React.createElement(tag,{...props,ref,type:tag==='button'?'button':undefined,'data-testid':testID,'aria-label':accessibilityLabel,'aria-live':accessibilityLiveRegion,role:accessibilityRole,onClick:onPress,onMouseEnter:onHoverIn,onMouseLeave:onHoverOut,style:{...(tag==='div'?{display:'flex',flexDirection:'column',minWidth:0}:{}),...(numberOfLines===1?{whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}:{}),...nativeStyle(typeof style==='function'?style({pressed:false}):style)}},children))}
export const View=node('div'),Text=node('span'),Pressable=node('button'),ScrollView=node('div'),Image=node('img'),TextInput=node('textarea'),ActivityIndicator=node('span');
export const StyleSheet={create:x=>x,hairlineWidth:1};
const ICON_PATHS={
  Bell:'<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
  SlidersHorizontal:'<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
  Settings:'<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  CheckCheck:'<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>',
  RefreshCw:'<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  ChevronDown:'<path d="m6 9 6 6 6-6"/>',
  ChevronUp:'<path d="m18 15-6-6-6 6"/>',
  Inbox:'<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  Bot:'<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
  Paperclip:'<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  Check:'<path d="M20 6 9 17l-5-5"/>',
  X:'<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  Folder:'<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  Quote:'<path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/><path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/>',
  CornerUpLeft:'<polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>',
  CornerDownLeft:'<polyline points="9 10 4 15 9 20"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/>',
  Send:'<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
  ArrowLeft:'<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  AlertTriangle:'<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
};
export const Icon=({name,color,size=14})=>React.createElement('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:color||'currentColor',strokeWidth:2,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true,'data-icon':name,dangerouslySetInnerHTML:{__html:ICON_PATHS[name]||'<circle cx="12" cy="12" r="8"/>'}});
export const Loading=()=>React.createElement('span',null,'加载中');
export const Modal=()=>null;Modal.Content=()=>null;
export const SettingsCard=({children})=>children;
export const SettingsSelect=()=>null;
const toast={show(){},error(message){window.queueFixtureError=message}};export const useToast=()=>toast;
const rpc=async()=>({providers:[]});export const useRpc=()=>window.ensureFixture||rpc;
export const useQueryClient=()=>({setQueryData(){}});
export const watchStateQueryKey=(...args)=>args;
export const ensureNativeBotRpc={name:'watch.ensure-native-bot'};
const composers=[];export const useComposer=()=>{throw new Error('no composer context');};export const useComposers=selector=>window.queueFixtureComposers?.[selector.agentId]??composers;
export const getWatchStateRpc={name:'watch.get-state'};
export const EventCard=({event,onFocusBot})=>React.createElement('button',{onClick:()=>onFocusBot(event)},'转交观星 Bot'),WatchMemoryPanel=()=>null;
const listeners=new Set(),subscribe=fn=>(listeners.add(fn),()=>listeners.delete(fn));
const base={botStatus:{},counts:{hosts:[]},events:[],unreadCount:3};
let snapshot={state:base,decisions:[],projects:[],isLoading:false,isFetching:false,subscription:{status:'open'},refetch:async()=>{},replyMutation:{},resolvePermissionMutation:{},dismissEventMutation:{},clearHandledMutation:{},ensureNativeBotMutation:{},saveBotPersonaMutation:{},upsertMemoryMutation:{},deleteMemoryMutation:{},answerDecisionMutation:{},dismissDecisionMutation:{},sendBotReplyMutation:{}};
export const useWatchStore=()=>useSyncExternalStore(subscribe,()=>snapshot);
window.updateQueueFixture=patch=>{snapshot={...snapshot,...patch};for(const fn of listeners)fn()};`;
  const entry = watchtower ? `import React from "react";import{createRoot}from"react-dom/client";import{WatchtowerScreen}from"./client/WatchtowerScreen";
const root=document.createElement("div");root.style.cssText="position:fixed;inset:0;display:flex;z-index:100000;font:14px Arial,sans-serif";document.body.append(root);
let calls=0;window.openedAgents=[];window.ensureFixture=()=>++calls===1?new Promise(()=>{}):Promise.resolve({ok:true,botAgentId:"bot"});
const theme={colors:{surface0:"#121518",foreground:"#edf0f5",foregroundMuted:"#949eae",accent:"#916db0",accentForeground:"#fff",statusDanger:"#f87171"}};
createRoot(root).render(React.createElement(WatchtowerScreen,{theme,host:{id:"local",label:"验收主机"},params:{},navigation:{openAgent({agentId}){window.openedAgents.push(agentId);root.remove();}}}));` : `import React from 'react';import{createRoot}from'react-dom/client';import{WatchQueuePanel}from'./client/WatchQueuePanel';import{BotHandoffDraft}from'./client/BotHandoffDraft';
let currentTheme={colors:{surface0:'#121518',surface1:'#181c20',surface2:'#252b33',border:'#2e353f',foreground:'#edf0f5',foregroundMuted:'#949eae',accent:'#916db0'}};
const root=document.createElement('div');root.style.cssText='display:flex;flex-direction:column;height:100%;min-width:0';document.querySelector('[data-testid=workspace-explorer-sidebar]').replaceChildren(root);
let source=createRoot(root);
let sourceMode=true;
let currentHostId='local';
const host={id:'local',label:'验收主机'};
window.queueFixtureOpened=[];
const render=(dockMode,hostId=currentHostId)=>{sourceMode=dockMode;currentHostId=hostId;source.render(React.createElement(WatchQueuePanel,{theme:currentTheme,host:{...host,id:hostId},layout:{compact:false},dockMode,onOpenSettings(){},navigation:{openAgent(target){
  window.queueFixtureOpened.push(target);
  if(!dockMode)queueMicrotask(()=>{source.unmount();window.queueFixtureSourceUnmounted=true;});
}}}));};
window.queueFixtureSwitchHost=id=>render(sourceMode,id);
window.queueFixtureSetTheme=next=>{currentTheme=next;render(sourceMode,currentHostId);};
window.queueFixtureUnmount=()=>{source.unmount();window.queueFixtureSourceUnmounted=true;};
window.queueFixtureStandalone=()=>{
  source.unmount();
  const standalone=document.body.appendChild(document.createElement('div'));
  standalone.style.cssText='position:fixed;inset:0;display:flex;z-index:99999';
  source=createRoot(standalone);render(false);
};
window.queueFixtureMountTarget=(register=true)=>{
  const target=document.body.appendChild(document.createElement('div'));
  const input=target.appendChild(document.createElement('textarea'));
  input.setAttribute('aria-label','目标 Bot 输入框');
  input.value='已有草稿';
  input.select();
  window.queueFixturePromptUpdates=0;
  window.queueFixtureSelectionReplacements=0;
  window.queueFixtureComposers.confirmed=[{
    get prompt(){return input.value;},
    setPrompt(text){window.queueFixturePromptUpdates++;input.value=text;},
    insertText(text){window.queueFixtureSelectionReplacements++;input.setRangeText(text,input.selectionStart,input.selectionEnd,'end');},
    focus:async({selection}={})=>{input.focus();if(selection)input.setSelectionRange(selection.start,selection.end);}
  }];
  if(register)createRoot(target.appendChild(document.createElement('div'))).render(React.createElement(BotHandoffDraft,{host}));
};
${standalone ? "window.queueFixtureStandalone();" : "render(true);"}`;
  try {
  const result = await build({
    stdin: { contents: entry, loader: "tsx", resolveDir: fileURLToPath(new URL("../", import.meta.url)) },
    bundle: true, write: false, platform: "browser", format: "iife", logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "host-boundary", setup(b) {
      b.onResolve({ filter: /^(react-native|@tanstack\/react-query|@getpaseo\/plugin\/client(?:\/ui)?)$/ }, () => ({ path: "host", namespace: "fixture" }));
      b.onResolve({ filter: /\/(useWatchStore|EventCard|WatchMemoryPanel|contracts)$/ }, () => ({ path: "host", namespace: "fixture" }));
      b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: shim, loader: "jsx", resolveDir: fileURLToPath(new URL("../", import.meta.url)) }));
    } }],
  });
  return result.outputFiles[0].text;
  } finally {
    await stop();
  }
}
