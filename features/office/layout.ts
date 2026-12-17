export const layoutKey='desks.seatLayout.v1';
export const defaultLayout={codex:{x:0,y:.5,size:100},claude:{x:1,y:.5,size:100}};
export const minSeatSize=90,maxSeatSize=110;
export const within=(value:number)=>Math.max(0,Math.min(1,value));

export type SeatLayout = typeof defaultLayout;
type SavedLayout = Partial<Record<keyof SeatLayout,Partial<SeatLayout['codex']>>>;

export function normalizeLayout(saved?: SavedLayout | null): SeatLayout {
  const layout=structuredClone(defaultLayout);
  for(const id of Object.keys(layout) as (keyof SeatLayout)[]){
    const seat=saved?.[id];
    if(!seat)continue;
    for(const axis of ['x','y'] as const){
      const value=seat[axis];
      if(typeof value==='number' && Number.isFinite(value))layout[id][axis]=within(value);
    }
    if(typeof seat.size==='number' && Number.isFinite(seat.size))layout[id].size=Math.max(minSeatSize,Math.min(maxSeatSize,Math.round(seat.size)));
  }
  return layout;
}

export function headroom(layout: SeatLayout) {
  const heights=(Object.keys(defaultLayout) as (keyof SeatLayout)[]).map(id=>{
    const {size,y}=layout[id];
    const scale=size/100*(id==='claude'?1.1:1);
    return (scale-1)*210+18*scale-y*48;
  });
  return Math.ceil(Math.max(0,...heights));
}
