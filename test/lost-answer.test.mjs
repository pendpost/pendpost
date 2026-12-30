#!/usr/bin/env node
// test/lost-answer.test.mjs - a network takes a post and its answer never arrives: the line drops,
// a gateway answers for it, or the engine dies. The post must not go out a second time, on any
// network, and what went out must be found again or shown to the owner. The real engine CLIs run
// here, against fake networks (fixtures/fake-networks.mjs, fixtures/more-networks.mjs).
import assert from 'node:assert';
import { LANES, asked, finish, going, idOf, lose, net, newPost, ok, postOf, retries, run, say, setNet } from './fixtures/lost-answer-setup.mjs';

const only = process.argv[2] || null;
try {
  const lanes = Object.keys(LANES).filter((l) => !only || only.split(',').includes(l));

  for (const lane of lanes) try {
    // the network answers: the fixture and the lane work
    const a = await newPost(lane);
    await run();
    ok(going(a.tag).length === 1 && idOf(postOf(a.id), lane), `${lane}: goes out once with an answer (${say(postOf(a.id))})`);

    for (const how of ['drop', 'gateway', 'kill', 503, 'EHOSTUNREACH']) {
      const p = await newPost(lane);
      // a proxy says 503 after the server took it; the route breaks while the answer is read
      lose(lane, how === 503 ? 'gateway' : how === 'EHOSTUNREACH' ? 'drop' : how, how === 503 ? { status: 503 } : how === 'EHOSTUNREACH' ? { cause: { code: how, syscall: 'read' } } : {});
      await run();
      assert.ok(!net().lost, `${lane}/${how}: the fixture lost the answer`);
      await retries(p.id);
      const post = postOf(p.id);
      ok(going(p.tag).length === 1, `${lane}/${how}: the post stands there once, not ${going(p.tag).length} times`);
      ok(idOf(post, lane) || asked(post, lane), `${lane}/${how}: found again, or the owner is asked (${say(post)})`);
      if (idOf(post, lane)) console.log(`  -> ${lane}/${how}: found`);
      else console.log(`  -> ${lane}/${how}: ${post.publishHold?.code || post.status}: ${post.publishHold?.message || post.attempts?.at(-1)?.errorMessage}`);
    }

    // the line drops on the way there: it goes out once, or the owner looks
    const b = await newPost(lane);
    lose(lane, 'before');
    await run();
    await retries(b.id);
    const missed = postOf(b.id);
    ok(!net().lost && (idOf(missed, lane) ? going(b.tag).length === 1 : asked(missed, lane) && !going(b.tag).length), `${lane}/before: sent on the next try, or the owner is asked (${say(missed)})`);
    console.log(`  -> ${lane}/before: ${idOf(missed, lane) ? 'sent on the next try' : 'the owner is asked'}`);

    // a clear refusal keeps today's retry
    const r = await newPost(lane);
    setNet((d) => { d.fail = { [`${lane} ${LANES[lane].method}`]: 400 }; });
    await run();
    setNet((d) => { delete d.fail; });
    ok(going(r.tag).length === 0 && !asked(postOf(r.id), lane), `${lane}: a refusal is not a lost answer`);
    await retries(r.id, 2);
    ok(going(r.tag).length === 1 && idOf(postOf(r.id), lane), `${lane}: after a refusal the next try sends it (${say(postOf(r.id))})`);
  } catch (err) { ok(false, `${lane}: ${err.message}`); setNet((d) => { delete d.lost; delete d.fail; }); }
} catch (err) {
  ok(false, `the test itself broke: ${err.stack}`);
}
finish('lost-answer');
