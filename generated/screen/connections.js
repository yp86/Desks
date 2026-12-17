import { queryUrl } from '../protocol/api.js';
import { t as tr, getLanguage } from '../language/i18n.js';
import { characters } from '../office/seat-motion.js';
import { escape } from '../notebook/response.js';
import { $ } from './dom.js';
export function bindConnections({ pageState, available }) {
    let weeks, usageVersion = 0, usageChecked = 0;
    function resetLabel(week) {
        const options = { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' };
        // Claude supplies the local wall time and zone name without a year or UTC offset.
        if (week.resetTime) {
            const { month, day, hour, minute, zone } = week.resetTime;
            const date = new Date(Date.UTC(2000, month - 1, day, hour, minute));
            return date.toLocaleString(getLanguage(), { ...options, timeZone: 'UTC' }) + ' (' + zone + ')';
        }
        return week.resetsAt && new Date(week.resetsAt).toLocaleString(getLanguage(), options);
    }
    function renderConnections() {
        $("#providers").innerHTML = characters.map(id => {
            const name = pageState.names[id];
            const connected = available(id), week = weeks?.[id];
            let detail = '';
            if (connected && week) {
                const usedHundredths = Math.round(week.percent * 100);
                const remaining = (10000 - usedHundredths) / 100;
                const reset = resetLabel(week);
                detail = `<div class="weekly-usage"><b>${tr("{percent}% 남음", { percent: remaining })}</b><progress max="100" value="${remaining}" aria-label="${tr("{name} 주간 잔여량", { name: escape(name) })}" aria-valuetext="${tr("{percent}% 남음", { percent: remaining })}"></progress>${reset ? `<span>${tr("{time} 초기화", { time: escape(reset) })}</span>` : ''}</div>`;
            }
            else if (connected) {
                detail = `<div class="weekly-usage muted">${weeks ? tr("주간 사용량 확인 불가") : tr("주간 사용량 확인 중…")}</div>`;
            }
            return `<div class="connection ${escape(id)}"><span class="dot ${connected ? 'ok' : ''}"></span><b>${escape(name)}</b><small>${connected ? tr("CLI 연결됨") : tr("CLI 미연결")}</small>${detail}</div>`;
        }).join("");
    }
    async function refreshUsage(force = false) {
        if (!force && Date.now() - usageChecked < 300000)
            return;
        usageChecked = Date.now();
        const version = ++usageVersion;
        let result;
        try {
            const response = await fetch(queryUrl('weekly-usage'), { cache: 'no-store' });
            if (!response.ok)
                throw new Error();
            result = await response.json();
        }
        catch {
            result = {};
        }
        if (version !== usageVersion)
            return;
        weeks = result;
        renderConnections();
    }
    return { renderConnections, refreshUsage };
}
