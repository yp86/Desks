import {consensusReviewFields,responseError,stageFields} from './consensus.mjs';

const text={type:'string'}, options={type:'array',items:text};
export const notebookSchema={
  type:'object',additionalProperties:false,required:['status','text','question','options','questions'],
  properties:{
    status:{type:'string',enum:['completed','decision']},text,question:text,options,
    questions:{type:'array',items:{type:'object',additionalProperties:false,required:['question','options'],properties:{question:text,options}}}
  }
};

export const acceptsTaskGoals=run=>!run.joint && !run.build && !run.independentReview &&
  ['chat','design','implement'].includes(run.purpose);

export const taskGoalOutput={type:'array',items:text};
export const completedGoalOutput={type:'array',items:{type:'object',additionalProperties:false,required:['id','reason'],properties:{id:text,reason:text}}};

export const decisionInstruction='결정이 꼭 필요하면 그 결정에 의존하는 변경을 하기 전에 status=decision으로 종료한다. text에는 진행 상황과 이유를 쓴다. 질문이 하나면 question에 질문을, options에 선택지를 쓰고 questions는 빈 배열로 둔다. 서로 독립인 결정이 여러 개면 questions 배열에 질문마다 {question,options}를 답할 순서대로 담고 최상위 question은 빈 문자열, options는 빈 배열로 둔다. 앞선 답에 따라 달라지는 질문은 그 답을 받은 뒤 묻는다. 각 질문에서 직접 답변할 수 있으며 자유 입력만 필요한 질문의 options는 빈 배열이다. 추천안을 자동 확정하지 않는다. 완료 시 status=completed, text에 결과와 검증 근거를 쓰고 question은 빈 문자열, options와 questions는 빈 배열로 둔다.';

const stringOptions=value=>Array.isArray(value) && value.every(option=>typeof option==='string');

export function notebookResult(result,run,sessionId,errorMessage,raw) {
  const invalid=()=>responseError(errorMessage,result?.text || raw);
  if(!['completed','decision'].includes(result?.status) || typeof result.text!=='string' || !stringOptions(result.options)) throw invalid();
  // Runs from before grouped decisions had only the singular question and options.
  const questions=result.questions===undefined ? [] : result.questions;
  if(!Array.isArray(questions) || questions.some(item=>typeof item?.question!=='string' || !item.question.trim() ||
    !stringOptions(item.options) || item.options.some(option=>!option.trim()))) throw invalid();
  let question;
  if(result.status==='decision') {
    if(questions.length) {
      if(typeof result.question!=='string') throw invalid();
      question={text:result.question.trim() || questions.map((item,i)=>(i+1)+'. '+item.question).join('\n'),options:[],questions};
    } else {
      if(typeof result.question!=='string' || !result.question.trim()) throw invalid();
      question={text:result.question,options:result.options};
    }
  } else if(!result.text.trim() || questions.length) throw invalid();
  return {...consensusReviewFields(result,run.consensusReview,run.reviewTurn),...stageFields(result,run.joint?.stage,run.joint?.mustRevise),...(run.needsConversationTitle?{title:result.title}:{}),
    ...(acceptsTaskGoals(run) && result.status==='completed' && result.addedTaskGoals!==undefined ? {addedTaskGoals:result.addedTaskGoals} : {}),
    ...(acceptsTaskGoals(run) && result.status==='completed' && result.completedTaskGoals!==undefined ? {completedTaskGoals:result.completedTaskGoals} : {}),
    ...(run.build?{payload:result.payload}:{}),text:result.text,sessionId,question};
}
