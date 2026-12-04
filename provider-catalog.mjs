import {serverText} from './locales/system-text.js';

// The CLI connector supplies runtime model availability for each registered seat.
export const PROVIDERS = {
  codex: {
    id: 'codex', label: 'Codex',
    npmEntry: ['@openai', 'codex', 'bin', 'codex.js'],
    models: [], efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  },
  claude: {
    id: 'claude', label: 'Claude',
    npmEntry: ['@anthropic-ai', 'claude-code', 'cli.js'],
    models: ['sonnet', 'opus', 'haiku'], efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
  },
};

const workLabels={chat:'대화',design:'설계',review:'리뷰',implement:'구현'};
export function requireFast(provider,{provider:providerId,model,modelKind,fast,useCliModelDefault},language,collaboration) {
  if (!fast) return;
  const selected=model || (useCliModelDefault ? '' : provider?.defaultModel);
  if (provider?.available && provider.fastModels?.includes(selected)) return;
  const t=(message,params)=>serverText(language,message,params);
  if (!modelKind) throw new Error(t('이 모델에서 Fast 지원을 확인할 수 없어요. AI 좌석에서 모델이나 속도를 변경해 주세요.'));
  const target=[PROVIDERS[providerId]?.label,workLabels[modelKind] && t(workLabels[modelKind]),selected || t('도구 기본값')].filter(Boolean).join(' · ');
  const advice=collaboration==='running' ? '협업에 저장된 설정이에요. 모델이나 속도를 바꾸려면 새 협업을 시작해 주세요.' :
    collaboration==='start' ? 'AI 좌석의 모델이나 속도를 변경한 뒤 진행해 주세요.' : 'AI 좌석에서 모델이나 속도를 변경해 주세요.';
  throw new Error(t('Fast 지원을 확인할 수 없어요 · {target}',{target})+' '+t(advice));
}
