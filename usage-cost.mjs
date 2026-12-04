// USD per million tokens at standard, short-context rates. The CLI reports a
// process total, so an individual request's context tier and write TTL are unknown.
// https://developers.openai.com/api/docs/pricing (2026-11-25)
// Earlier Codex variants list their rates at /api/docs/models/<model>.
// https://platform.claude.com/docs/en/about-claude/pricing
// Columns: ordinary input, cached input, output, short-lived cache write.
const codexRates = {
  'gpt-6.2-astra': [8, .4, 40, 10],
  'gpt-6.2-sol': [2, .1, 10, 2.5],
  'gpt-6.1-sol': [2, .1, 10, 2.5],
  'gpt-6.1-terra': [1, .05, 5, 1.25],
  'gpt-6-astra': [10, 1, 50, 12.5],
  'gpt-6-sol': [2, .2, 10, 2.5],
  'gpt-6-luna': [.1, .01, .5, .125],
  'gpt-5.6-sol': [4, .4, 20, 5],
  'gpt-5.6-terra': [2, .2, 12, 2.5],
  'gpt-5.6-luna': [.2, .02, 1.2, .25],
  'gpt-5.5': [5, .5, 30],
  'gpt-5.4': [2.5, .25, 15],
  'gpt-5.4-mini': [.75, .075, 4.5],
  'gpt-5.3-codex': [1.75, .175, 14],
  'gpt-5.2-codex': [1.75, .175, 14],
  'gpt-5.1-codex-max': [1.25, .125, 10],
  'gpt-5.1-codex': [1.25, .125, 10],
  'gpt-5-codex': [1.25, .125, 10],
  'gpt-5.2': [1.75, .175, 14],
  'gpt-5.1': [1.25, .125, 10],
  'gpt-5': [1.25, .125, 10],
};
const claudeRates = {
  'claude-fable-5-2': [8, .2, 40, 10],
  'claude-mythos-5-2': [8, .2, 40, 10],
  'claude-opus-5-5': [4, .2, 20, 5],
  'claude-sonnet-5-5': [2, .1, 10, 2.5],
  'claude-haiku-5-5': [.1, .01, .5, .125],
  'claude-opus-5': [5, .5, 25, 6.25],
  'claude-opus-4-8': [5, .5, 25, 6.25],
  'claude-opus-4-7': [5, .5, 25, 6.25],
  'claude-opus-4-6': [5, .5, 25, 6.25],
  'claude-opus-4-5': [5, .5, 25, 6.25],
  'claude-sonnet-5': [2, .2, 10, 2.5],
  'claude-sonnet-4-6': [3, .3, 15, 3.75],
  'claude-sonnet-4-5': [3, .3, 15, 3.75],
  'claude-haiku-4-5': [1, .1, 5, 1.25],
};

export function estimateUsageCost(row) {
  const unavailable = {estimatedCostUsd:null,costReferenceModel:null};
  if (row.provider === 'claude' && Number.isFinite(row.reportedCostUsd) && row.reportedCostUsd >= 0)
    return {estimatedCostUsd:row.reportedCostUsd,costReferenceModel:null};
  const isClaude = row.provider === 'claude';
  const rates = isClaude ? claudeRates : codexRates;
  const model = (row.model ?? '').replace(/-(?:\d{4}-\d{2}-\d{2}|\d{8})$/, '');
  if ((!isClaude && row.provider !== 'codex') || !Object.hasOwn(rates,model)) return unavailable;
  const [inputRate,readRate,outputRate,writeRate=inputRate] = rates[model];
  const {inputTokens,cachedInputTokens,outputTokens} = row;
  // Older Codex telemetry has no write counter. Price its non-read input at
  // the base rate. Claude's normalized input already requires a write counter.
  const writes = isClaude ? row.cacheWriteTokens : (row.cacheWriteTokens ?? 0);
  if (![inputTokens,cachedInputTokens,outputTokens,writes].every(n=>Number.isSafeInteger(n) && n>=0))
    return unavailable;
  const ordinary = inputTokens - cachedInputTokens - writes;
  if (ordinary < 0) return unavailable;
  const estimatedCostUsd = (ordinary*inputRate + cachedInputTokens*readRate + writes*writeRate + outputTokens*outputRate)/1_000_000;
  // Older Claude rows may aggregate several models under the initial model.
  return {estimatedCostUsd,costReferenceModel:isClaude ? model : null};
}
