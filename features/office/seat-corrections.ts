// Shared with the standalone file:// viewer, where module imports are unavailable.
type SeatCorrections = Record<string, unknown>;
function createSeatCorrections(){
  const seatCorrectionKey='desks.seatCorrections.v1';
  const seatCorrectionSize=384;

  function readSeatCorrections(): SeatCorrections {
    try{
      const saved:unknown=JSON.parse(localStorage.getItem(seatCorrectionKey) ?? "null");
      if(saved && typeof saved==='object' && !Array.isArray(saved))return saved as SeatCorrections;
    }catch{}
    return {};
  }

  function seatCorrectionId(character:string,version:string,pose:string){
    return [character,version,pose].join('/');
  }

  function clampSeatCorrection(value:number){
    const limit=seatCorrectionSize-1;
    return Math.max(-limit,Math.min(limit,value));
  }

  function seatCorrection(corrections:SeatCorrections,id:string):[number,number]{
    const value=corrections[id];
    if(Array.isArray(value) && value.length===2 && value.every(Number.isInteger)){
      return [clampSeatCorrection(value[0]),clampSeatCorrection(value[1])];
    }
    return [0,0];
  }

  function saveSeatCorrection(id:string,[x,y]:[number,number]){
    const corrections=readSeatCorrections();
    if(x || y)corrections[id]=[x,y];
    else delete corrections[id];
    localStorage.setItem(seatCorrectionKey,JSON.stringify(corrections));
    return corrections;
  }

  return Object.freeze({readSeatCorrections,seatCorrection,seatCorrectionId,seatCorrectionKey,
    seatCorrectionSize,saveSeatCorrection,clampSeatCorrection});
}
// Classic scripts and ES modules share this API in the file viewer and app.
declare var desksSeatCorrections: ReturnType<typeof createSeatCorrections>;
globalThis.desksSeatCorrections=createSeatCorrections();
