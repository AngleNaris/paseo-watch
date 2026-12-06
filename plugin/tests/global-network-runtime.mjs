export let surface;
export function createSurface(){surface={counts:[],updates:[],routes:[]};return surface;}
export const STARGAZE_SVG_ICON="mock-icon";
export const WatchQueuePanel=()=>null, WatchSettingsScreen=()=>null, WatchSidebarItem=()=>null, WatchtowerScreen=()=>null;
export const contributeWatchTimelineCards=()=>()=>{};
export function mountWebTopTabs(){return {update:value=>surface.updates.push(value),destroy:()=>{}};}
export function notifyAndroidWatchCounts(counts,meta){surface.counts.push(counts);return meta.serverId;}
export function notifyAndroidWatchRoute(...args){surface.routes.push(args);}
export function clearAndroidWatchCounts(){}
export function disposeWatchImageLightbox(){}
export function updateWebTopTabsTheme(){}
