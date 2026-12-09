// Minimal hook boundary for deterministic cache/mutation races; production hook code runs unchanged.
export let runtime;
export function createRuntime() {
  const state={slots:[],cursor:0,effects:[],mutations:[],queries:[],invalidated:[],data:new Map(),status:"live",rpc:new Map(),subscription:null};
  const key=value=>JSON.stringify(value);
  state.queryClient={getQueryData:k=>state.data.get(key(k)),setQueryData:(k,update)=>{const before=state.data.get(key(k));const after=typeof update==="function"?update(before):update;if(after!==undefined)state.data.set(key(k),after);},
    invalidateQueries:({queryKey})=>{state.invalidated.push(queryKey);return Promise.resolve();}};
  state.render=fn=>{runtime=state;state.lastRender=fn??state.lastRender;state.cursor=0;state.queries=[];state.mutations=[];state.result=state.lastRender();for(const effect of state.effects.splice(0))effect();return state.result;};
  state.dispose=()=>{for(const slot of state.slots)slot?.cleanup?.();};
  return state;
}
function slot(create) { const index=runtime.cursor++; return runtime.slots[index]??=create(); }
export function useRef(value){return slot(()=>({current:value}));}
const same=(a,b)=>a&&b&&a.length===b.length&&a.every((value,i)=>value===b[i]);
export function useMemo(fn,deps){const value=slot(()=>({}));if(!same(value.deps,deps)){value.current=fn();value.deps=deps;}return value.current;}
export const useCallback=useMemoCallback;
function useMemoCallback(fn,deps){return useMemo(()=>fn,deps);}
export function useState(value){const owner=runtime;const cell=slot(()=>({value}));return [cell.value,next=>{cell.value=typeof next==="function"?next(cell.value):next;owner.render();}];}
export function useEffect(fn,deps){const cell=slot(()=>({}));if(!same(cell.deps,deps)){cell.deps=deps;runtime.effects.push(()=>{cell.cleanup?.();cell.cleanup=fn();});}}
export function useQueryClient(){return runtime.queryClient;}
export function useQuery(options){const owner=runtime;owner.queries.push(options);return {data:owner.queryClient.getQueryData(options.queryKey),isLoading:false,isFetching:false,refetch:options.queryFn};}
export function useMutation(options){const owner=runtime;const cell=slot(()=>({options}));cell.options=options;owner.mutations.push(cell);return {
  mutateAsync:async input=>{const source=cell.options.onMutate?.(input), fn=cell.options.mutationFn;const result=await fn(input);await cell.options.onSuccess?.(result,input,source);return result;},
};}
export function useRpc(contract){const owner=runtime;return useMemo(()=>input=>{const handler=owner.rpc.get(contract.name);if(!handler)throw Error(`unmocked RPC ${contract.name}`);return handler(input);},[contract.name]);}
export function useSubscription(contract,input,onEvent){runtime.subscription={contract,input,onEvent};return {status:runtime.status};}

export const Platform={OS:"web"}, StyleSheet={create:x=>x};
export const View="div", Text="span", Pressable="button", Loading="loading", Icon="icon";
