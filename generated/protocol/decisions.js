export function looksLikeLegacyDecision(text) {
    return /^\s*1[.)]\s/m.test(text) && /(?:^|\n)\s*[-*+]\s+(?:\*\*)?[가-하a-z][.)]\s/i.test(text);
}
export function serializeDecisionAnswers(questions, answers) {
    return questions.map((q, i) => (i + 1) + '. ' + q.question + '\n' + answers[i]).join('\n\n');
}
