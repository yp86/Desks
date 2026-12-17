import {unit} from './native-store.mjs';

export const notebookEntries=(run,state)=>unit('notebook.entries',run,state);
export const notebookReferenceInputIds=(run,state)=>unit('notebook.references',run,state);
export const notebookAttachmentIds=(run,state)=>new Set(unit('notebook.attachments',run,state));
export const notebookPrompt=(run,state)=>unit('notebook.prompt',run,state);
export const responseSchema=run=>unit('notebook.schema',run);
export const readOnlyReview=run=>unit('notebook.readOnly',run);
export const workPatternApplication=run=>unit('notebook.pattern',run);
export const notebookResult=(...args)=>unit('notebook.read',...args);

export const notebookMentionsForPrompt=(text,refs,id,lang='ko')=>unit('notebook.mentions',text,refs,id,lang);
export const notebookReferenceMaterial=(refs,lang='ko',seen)=>unit('notebook.material',refs,lang,seen?[...seen]:null);
