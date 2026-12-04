import {notebookSchema} from './notebook-output.mjs';

const text={type:'string'}, flag={type:'boolean'};
const array=items=>({type:'array',items});
const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const strings=array(text);
const criterion=object({id:text,expect:text,required:flag,method:{enum:['command','inspect','userCheck'],type:'string'},argv:strings,inputs:strings,contains:text});
// dependsOn: 1-based numbers of earlier units that must finish first. A unit whose dependency was held is held too.
const unit=object({title:text,scope:text,editPaths:strings,environment:text,prepare:array(strings),artifacts:strings,dependsOn:array({type:'integer'}),criteria:array(criterion)});
// Decisions the seat made instead of asking the user. They are reported when the run ends.
const assumptions=array(object({topic:text,choice:text,reason:text}));
const stage=properties=>object({...properties,assumptions});
const stages={
  plan:stage({units:array(unit),issueChanges:array(object({issue:text,criterion:{type:['string','null']},reason:text}))}),
  checkPlan:stage({agree:flag,reason:text}),
  implement:stage({report:text,merges:array(object({path:text,hash:{type:['string','null']},reason:text}))}),
  review:stage({verdict:{type:'string',enum:['approve','revise']},report:text,checks:array(object({proof:text,observation:text})),closed:strings,
    findings:array(object({id:text,criterion:text,repro:text,actual:text,expected:text,location:text,proof:text,cause:{type:'string',enum:['work','external','criterion','environment']}}))})
};
export function buildOutput(stage){
  return object({...notebookSchema.properties,
    payload:{anyOf:[stages[stage],{type:'null'}]}});
}

