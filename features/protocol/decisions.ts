import type {QuestionItem} from './notebook.js';

export function looksLikeLegacyDecision(text:string){
  return /^\s*1[.)]\s/m.test(text) && /(?:^|\n)\s*[-*+]\s+(?:\*\*)?[가-하a-z][.)]\s/i.test(text);
}

export function serializeDecisionAnswers(questions:QuestionItem[],answers:(string|null)[]){
  return questions.map((q,i)=>(i+1)+'. '+q.question+'\n'+answers[i]).join('\n\n');
}
