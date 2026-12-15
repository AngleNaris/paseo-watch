export let surface;
export function createSurface(){surface={counts:[],updates:[],routes:[]};return surface;}
export const STARGAZE_SVG_ICON="mock-icon";
export const WatchQueuePanel=()=>null, WatchSettingsScreen=()=>null, WatchSidebarItem=()=>null, WatchtowerScreen=()=>null, WatchBotConversation=()=>null, WatchProjectThread=()=>null;
export const contributeWatchTimelineCards=()=>()=>{};
export function mountWebTopTabs(options){surface.options=options;surface.onMount?.();return {update:value=>surface.updates.push(value),destroy:()=>{}};}
export function notifyAndroidWatchCounts(counts,meta){surface.counts.push(counts);return meta.serverId;}
export function notifyAndroidWatchRoute(...args){surface.routes.push(args);}
export function clearAndroidWatchCounts(){}
export function disposeWatchImageLightbox(){}
export function updateWebTopTabsTheme(){}
export function reportWatchNavigationError(title, err){surface.reported=[title,err];}
export function isWebPlatform(){return true;}
export function getWebTimelineConversation(){return surface.conversation ?? null;}
export function setWebQuoteDraft(){}
export function showWebWatchNotice(){}
export function locateWebWatchMessage(){return false;}
export function refreshWebActiveProjectThread(){}

export const registerWatchMediaFence=()=>()=>{};

export const BOT_COMPOSER_DRAFT_EVENT="paseo-watch:bot-composer-draft";
export const BotHandoffDraft=()=>null, clearBotHandoffDraft=()=>{}, appendBotHandoffDraft=async()=>{}, prependBotQuoteDraft=async()=>{}, applyBotComposerDraft=async()=>{}, stageBotHandoffDraft=()=>()=>{}, deliverOrStageBotComposerDraft=()=>({delivered:false,cancel:()=>{}}), isDutyBotComposer=()=>false, getMountedDutyBotComposer=()=>null, stageBotQuoteAttachment=()=>({delivered:false,cancel:()=>{}});
export const attachQuoteToNativeComposer=async()=>({ok:true,method:"attachment",focused:true});
export function getActiveQuoteDraft(){return null;}
export function setActiveQuoteDraft(){}
export function clearActiveQuoteDraft(){}
export function subscribeActiveQuoteDraft(){return ()=>{};}
export function getActiveProjectFilter(){return null;}
export function setActiveProjectFilter(){}
export function subscribeProjectFilter(){return ()=>{};}
export function getCachedProjects(){return [];}
export function setCachedProjects(){}
export function subscribeCachedProjects(){return ()=>{};}
export function resolveProjectDisplayName(key){return key;}
export function subscribeLocateBotMessage(){return ()=>{};}
export function isActiveDecisionStatus(status){return status==="open"||status==="resolving";}
export function getWatchBotAgentId(){return null;}
export function setWatchBotAgentId(hostId,agentId){surface.binding={hostId,agentId};}
export function subscribeWatchBotAgentId(){return ()=>{};}
