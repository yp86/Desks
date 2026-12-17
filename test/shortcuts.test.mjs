import test from 'node:test';
import assert from 'node:assert/strict';
import {createShortcuts} from '../generated/shortcuts/shortcuts.js';
import {shortcutCommands,shortcutBindings} from '../generated/shortcuts/shortcut-catalog.js';

test('실제 단축키 등록부의 모든 기본키가 충돌 없이 등록된다', () => {
  const registry = createShortcuts(shortcutCommands, shortcutBindings, {desktop: true});
  assert.equal(registry.entries.length, shortcutBindings.length);
  assert.equal(createShortcuts(shortcutCommands, shortcutBindings).entries.length,
    shortcutBindings.filter(binding => !binding.desktop).length);
});

test('본창 전용 키는 본창에서만 등록되고 일반 화면과 브라우저에서는 계속 막는다', () => {
  const commands = [{id: 'open', label: '열기'}];
  const binding = {command: 'open', scope: 'desk', keys: 'Ctrl+N', desktop: true};
  assert.throws(() => createShortcuts(commands, [{...binding, desktop: false}]), /Ctrl\+N/);
  assert.throws(() => createShortcuts(commands, [{...binding, keys: 'Ctrl+C'}]), /Ctrl\+C/);
  assert.equal(createShortcuts(commands, [binding]).entries.length, 0);
  const {match} = createShortcuts(commands, [binding], {desktop: true});
  for (const key of ['n', 'ㅜ']) assert.equal(match({code: 'KeyN', key, ctrlKey: true}, 'desk').command, 'open');
  assert.equal(match({code: 'KeyN', key: 'c', ctrlKey: true}, 'desk'), undefined);
});

const commands = [{id: 'open', label: '열기'}, {id: 'close', label: '닫기'}];
const bind = (command, scope, keys) => ({command, scope, keys});

test('단축키는 화면, 물리 키, 보조키가 정확히 일치할 때만 찾고 같은 등록값을 표시에 쓴다', () => {
  const registry = createShortcuts(commands, [
    bind('open', 'desk', 'Shift+Alt+q'), bind('close', 'viewer', 'Alt+Shift+Q'),
    {...bind('open', 'settings', 'Ctrl+F2'), scopeLabel: '설정'}
  ]);
  const event = {code: 'KeyQ', key: 'ㅃ', shiftKey: true, altKey: true};
  assert.equal(registry.match(event, 'desk'), registry.entries[0]);
  assert.equal(registry.match(event, 'viewer').command, 'close');
  assert.equal(registry.entries[0].keys, 'Alt+Shift+Q');
  assert.equal(registry.entries[2].ariaKeys, 'Control+F2');
  assert.equal(registry.entries[2].scopeLabel, '설정');
  assert.equal(registry.match(event, 'settings'), undefined);
  assert.equal(registry.match({...event, ctrlKey: true}, 'desk'), undefined);
  assert.equal(registry.match({...event, shiftKey: false}, 'desk'), undefined);
});

test('기본 입력·브라우저·편집 키와 연속 조합은 등록할 수 없고 겹친 조합은 대상 기능과 화면을 알려준다', () => {
  for (const keys of ['A', 'Shift+A', 'Shift+2', 'Tab', 'Ctrl+C', 'Ctrl+V', 'Ctrl+L',
    'Ctrl+7', 'Ctrl+Shift+T', 'Ctrl+Shift+K', 'Alt+F4', 'F5', 'Ctrl+Shift+ArrowLeft',
    'Alt+Backspace', 'Ctrl+=', 'Ctrl+Alt+Delete', 'Shift+Insert', 'Ctrl+Shift+Tab',
    'Ctrl+Shift+Delete', 'Ctrl+0', 'Alt+Space', 'Ctrl+F2 Alt+F2', 'Ctrl+Ctrl+F2']) {
    assert.throws(() => createShortcuts(commands, [bind('open', 'desk', keys)]), /단축키/, keys);
  }
  assert.throws(() => createShortcuts(commands, [
    bind('open', 'desk', 'Alt+Shift+Q'), bind('close', 'desk', 'Shift+Alt+q')
  ]), /desk.*Alt\+Shift\+Q.*열기.*닫기/);
  assert.throws(() => createShortcuts(commands, [
    bind('open', 'desk', 'F2'), bind('open', 'desk', 'F8')
  ]), /desk.*열기.*F2.*F8/);
  assert.throws(() => createShortcuts(commands, [bind('missing', 'desk', 'F2')]), /missing/);
});

test('처리된 키, 반복 입력, 한글 조합·AltGraph와 운영체제 키는 실행 후보에서 제외한다', () => {
  const {match} = createShortcuts(commands, [bind('open', 'desk', 'F2')]);
  const event = {code: 'F2', key: 'F2'};
  assert.equal(match(event, 'desk').command, 'open');
  for (const override of [{defaultPrevented: true}, {repeat: true}, {isComposing: true}, {keyCode: 229},
    {key: 'Process'}, {key: 'Dead'}, {getModifierState: modifier => modifier === 'AltGraph'}, {metaKey: true}]) {
    assert.equal(match({...event, ...override}, 'desk'), undefined);
  }
  const alternateLayout = createShortcuts(commands, [bind('open', 'desk', 'Ctrl+;')]);
  assert.equal(alternateLayout.match({code: 'Semicolon', key: ';', ctrlKey: true}, 'desk').command, 'open');
  assert.equal(alternateLayout.match({code: 'Semicolon', key: 'c', ctrlKey: true}, 'desk'), undefined);
});
