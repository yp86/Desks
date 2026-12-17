"use strict";
// Loaded directly from docs/seated-preview.html, including over file: URLs.
(() => {
    const english = new URLSearchParams(location.search).get('lang') === 'en';
    if (english) {
        document.documentElement.lang = 'en';
        document.title = 'Seat motion preview · Desks';
        document.querySelector('h1').textContent = 'Seat motion preview';
        const language = document.querySelector('#language');
        language.href = '?lang=ko';
        language.lang = 'ko';
        language.textContent = '한국어';
        document.querySelector('#compare').textContent = 'Compare the librarian’s animations';
    }
    const labels = english
        ? { idle: 'Idle', ready: 'Waiting for instructions', queued: 'Queued', chat: 'Chat', design: 'Design', review: 'Notebook review', projectReview: 'Project review', implement: 'Implementation', question: 'Decision needed', stopped: 'Stopped', error: 'Error', done: 'Complete' }
        : { idle: '쉬는 중', ready: '지시 대기', queued: '실행 차례 대기', chat: '대화', design: '설계', review: '공책 리뷰', projectReview: '프로젝트 리뷰', implement: '구현', question: '결정 필요', stopped: '중단', error: '오류 확인', done: '완료' };
    const seats = [['codex', english ? 'Knot Librarian · Codex' : '매듭 사서 · Codex', 'implement'], ['claude', english ? 'Sunshine Editor · Claude' : '햇살 편집자 · Claude', 'idle']];
    for (const [id, name, initial] of seats) {
        const seat = document.querySelector('template').content.cloneNode(true);
        const actor = seat.querySelector('i'), select = seat.querySelector('select');
        seat.querySelector('span').textContent = name;
        for (const [value, title] of Object.entries(labels))
            select.add(new Option(title, value));
        select.value = initial;
        function play() {
            const motion = select.value;
            actor.className = 'worker ' + id + ' ' + motion;
            void actor.querySelector('desk-actor').play(id, motion);
        }
        select.addEventListener('change', play);
        document.querySelector('.studio').append(seat);
        play();
    }
})();
