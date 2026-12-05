import { build, stop } from "esbuild";
import { fileURLToPath } from "node:url";

// Render the production React component; substitute only the host platform and
// data boundary. No daemon, real accounts, or persisted watch events are touched.
export async function queuePanelFixture() {
  const shim = `import React,{useSyncExternalStore} from 'react';
export const Platform={OS:'web'},Linking={openURL:async()=>{}};
function flatten(s){return Array.isArray(s)?Object.assign({},...s.filter(Boolean).map(flatten)):s||{}}
function nativeStyle(raw){const s={borderWidth:0,...flatten(raw)};if(typeof s.lineHeight==='number')s.lineHeight+='px';for(const [k,sides] of Object.entries({paddingHorizontal:['paddingLeft','paddingRight'],paddingVertical:['paddingTop','paddingBottom'],marginHorizontal:['marginLeft','marginRight'],marginVertical:['marginTop','marginBottom']})){if(s[k]!==undefined){for(const side of sides)s[side]=s[k];delete s[k]}}if(Object.keys(s).some(k=>/^border.*Width$/.test(k)&&s[k]>0))s.borderStyle='solid';return s}
function node(tag){return React.forwardRef(({children,style,testID,accessibilityLabel,accessibilityRole,onPress,onHoverIn,onHoverOut,onChangeText,numberOfLines,textAlignVertical,placeholderTextColor,pointerEvents,contentContainerStyle,resizeMode,...props},ref)=>React.createElement(tag,{...props,ref,'data-testid':testID,'aria-label':accessibilityLabel,role:accessibilityRole,onClick:onPress,style:{...(tag==='div'?{display:'flex',flexDirection:'column',minWidth:0}:{}),...(numberOfLines===1?{whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}:{}),...nativeStyle(typeof style==='function'?style({pressed:false}):style)}},children))}
export const View=node('div'),Text=node('span'),Pressable=node('button'),ScrollView=node('div'),Image=node('img'),TextInput=node('textarea'),ActivityIndicator=node('span');
export const StyleSheet={create:x=>x,hairlineWidth:1};
export const Icon=({name,color,size})=>React.createElement('span',{style:{color,fontSize:size},'aria-hidden':true},({Bell:'♧',RefreshCw:'↻',Settings:'⚙',SlidersHorizontal:'☷',Inbox:'◇'})[name]||'');
export const Loading=()=>React.createElement('span',null,'加载中');
export const Modal=()=>null;Modal.Content=()=>null;
const toast={show(){},error(){}};export const useToast=()=>toast;
const rpc=async()=>({providers:[]});export const useRpc=()=>rpc;
const composers=[];export const useComposers=()=>composers;
export const getWatchStateRpc={name:'watch.get-state'};
export const EventCard=()=>null,WatchMemoryPanel=()=>null;
const listeners=new Set(),subscribe=fn=>(listeners.add(fn),()=>listeners.delete(fn));
const base={botStatus:{},counts:{hosts:[]},events:[],unreadCount:3};
let snapshot={state:base,isLoading:false,isFetching:false,subscription:{status:'open'},refetch:async()=>{},replyMutation:{},resolvePermissionMutation:{},dismissEventMutation:{},clearHandledMutation:{},ensureNativeBotMutation:{},saveBotPersonaMutation:{},upsertMemoryMutation:{},deleteMemoryMutation:{}};
export const useWatchStore=()=>useSyncExternalStore(subscribe,()=>snapshot);
window.updateQueueFixture=patch=>{snapshot={...snapshot,...patch};for(const fn of listeners)fn()};`;
  const entry = `import React from 'react';import{createRoot}from'react-dom/client';import{WatchQueuePanel}from'./client/WatchQueuePanel';
const theme={colors:{surface0:'#121518',surface1:'#181c20',surface2:'#252b33',border:'#2e353f',foreground:'#edf0f5',foregroundMuted:'#949eae',accent:'#916db0'}};
const root=document.createElement('div');root.style.cssText='display:flex;flex-direction:column;height:100%;min-width:0';document.querySelector('[data-testid=workspace-explorer-sidebar]').replaceChildren(root);
createRoot(root).render(React.createElement(WatchQueuePanel,{theme,host:{id:'local',label:'验收主机'},layout:{compact:false},dockMode:true,onOpenSettings(){}}));`;
  try {
  const result = await build({
    stdin: { contents: entry, loader: "tsx", resolveDir: fileURLToPath(new URL("../", import.meta.url)) },
    bundle: true, write: false, platform: "browser", format: "iife", logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "host-boundary", setup(b) {
      b.onResolve({ filter: /^(react-native|@getpaseo\/plugin\/client(?:\/ui)?)$/ }, () => ({ path: "host", namespace: "fixture" }));
      b.onResolve({ filter: /\/(useWatchStore|EventCard|WatchMemoryPanel|contracts)$/ }, () => ({ path: "host", namespace: "fixture" }));
      b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: shim, loader: "jsx", resolveDir: fileURLToPath(new URL("../", import.meta.url)) }));
    } }],
  });
  return result.outputFiles[0].text;
  } finally {
    await stop();
  }
}
