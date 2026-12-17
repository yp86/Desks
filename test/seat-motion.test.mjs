import test from 'node:test';
import assert from 'node:assert/strict';
import {characters,motions,workMotions,seatMotion} from '../generated/office/seat-motion.js';
import {stat} from 'node:fs/promises';

test('각 작업과 상태에서 담당 좌석만 움직임을 바꾼다', async () => {
  for (const provider of characters) {
    const other=characters.find(id=>id!==provider);
    const desk={owner:provider};
    const run={provider,status:'running',purpose:'implement'};
    for(const purpose of workMotions) {
      assert.equal(seatMotion(provider,desk,{...run,purpose}),purpose);
      assert.equal(seatMotion(other,desk,{...run,purpose}),'idle');
    }
    assert.equal(seatMotion(provider,desk,null),'ready');
    assert.equal(seatMotion(other,{owner:other},{...run,status:'completed'}),'ready');
    assert.equal(seatMotion(provider,desk,{...run,stopping:true}),'stopped');
    for(const [status,pose] of Object.entries({queued:'queued',completed:'done',uncertain:'error',failed:'error',cancelled:'stopped'}))
      assert.equal(seatMotion(provider,desk,{...run,status}),pose);
    assert.equal(seatMotion(provider,desk,run,{provider}),'question');
    assert.equal(seatMotion(other,desk,run,{provider}),'idle');
    for(const pose of motions) assert.ok((await stat(new URL(`../public/sprites/seated/${provider}-${pose}.webp`,import.meta.url))).size>1000);
  }
});
