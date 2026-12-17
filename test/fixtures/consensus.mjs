import {unit} from './native-store.mjs';

export const stageFields=(result,stage)=>unit('consensus.fields',result,stage);
export const mergeIssues=(ledger,issues,provider,turn,verdict)=>
  unit('consensus.merge',ledger,{issues,verdict},provider,turn);
export const acceptIssues=(ledger,provider)=>unit('consensus.accept',ledger,provider);
export const ledgerSummary=ledger=>unit('consensus.summary',ledger);
export const agreedText=({text,version,author,responder,turn,ledger})=>
  unit('consensus.report',ledger,{text,turn:version-1,provider:author},responder,turn);
