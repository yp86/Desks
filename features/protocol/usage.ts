import type {ModelKind,Provider} from './notebook.js';
import type {SkillUse} from './consensus.js';

export type Count = number | null;
export interface Tokens {
  inputTokens:Count;
  cachedInputTokens:Count;
  outputTokens:Count;
}
interface ModelUsage extends Tokens {
  provider:Provider;
  model:string;
  effort?:string;
}
export interface UsageCall extends ModelUsage {
  stage:string;
  status:string;
  resumed:boolean;
  modelKind?:ModelKind;
  estimatedCostUsd:Count;
  costReferenceModel?:string;
  cacheWriteTokens?:Count;
  reasoningOutputTokens?:Count;
}
export interface TaskUsage {
  groups:(ModelUsage & {calls:number})[];
  calls:number;
  totalTokens:Count;
  partialTokens:boolean;
  pricedCalls:number;
  estimatedCostUsd:number;
}
export interface SkillReport {
  skills:SkillUse[];
  subagents?:Omit<SkillUse,'kind'>[];
  subagentCoverageLimited?:boolean;
}
export interface OutputEntry {
  seq:number;
  provider:Provider;
  createdAt:string;
  stream?:string;
  text:string;
}
