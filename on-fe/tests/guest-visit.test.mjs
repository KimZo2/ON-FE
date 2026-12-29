import test from 'node:test';
import assert from 'node:assert/strict';
import { guestForDocument } from '../services/connection/guestVisit.js';

const visit = '/guest/session?visit=1';
const ordinary = '/guest/session';
const tick = () => new Promise(resolve => setImmediate(resolve));
const page = (visibilityState = 'visible') => Object.assign(new EventTarget(), { visibilityState });
const open = (doc, controller = new AbortController()) => guestForDocument(controller.signal, { page: doc });
const retry = doc => guestForDocument(new AbortController().signal, { manual: true, page: doc });

function visibility(doc, state) {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event('visibilitychange'));
}

function response(id) {
    return Response.json({ isSuccess: true, data: { guestId: id, nickname: '감자1234', avatar: 2 } });
}

function mockServer(t, handle = () => response('player')) {
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (path, options) => {
        calls.push(path);
        assert.equal(options.method, 'POST');
        assert.deepEqual(options.headers, { 'X-ON-Guest': '1' });
        assert.equal(options.credentials, 'include');
        assert.equal(options.body, undefined);
        return handle(calls.length);
    });
    return calls;
}

test('보이는 문서마다 방문은 한 번이고 광장·실내 전환과 연결 재시도는 일반 호출이다', async t => {
    const calls = mockServer(t);
    const doc = page();
    const guest = await open(doc);
    assert.deepEqual(guest, { guestId: 'player', nickname: '감자1234', avatar: 2 });
    assert.deepEqual(await open(doc), guest);
    assert.deepEqual(await open(doc), guest);
    assert.deepEqual(await open(page()), guest);
    assert.deepEqual(calls, [visit, ordinary, ordinary, visit]);
});

test('숨긴 최초 문서는 표시할 때까지 대기하고 표시 전 정리한 요청은 발급하지 않는다', async t => {
    const calls = mockServer(t);
    const doc = page('hidden');
    const aborted = new AbortController();
    const first = open(doc, aborted);
    aborted.abort();
    await assert.rejects(first, { name: 'AbortError' });
    const next = open(doc);
    await tick();
    assert.equal(calls.length, 0);
    visibility(doc, 'visible');
    visibility(doc, 'visible');
    await next;
    assert.deepEqual(calls, [visit]);
});

test('StrictMode처럼 즉시 정리하고 재실행해도 방문 요청을 중복 전송하지 않는다', async t => {
    const calls = mockServer(t);
    const doc = page();
    const discarded = new AbortController();
    const first = open(doc, discarded);
    discarded.abort();
    const second = open(doc);
    await assert.rejects(first, { name: 'AbortError' });
    await second;
    assert.deepEqual(calls, [visit]);
});

test('두 탭의 첫 요청은 앞선 쿠키 설정을 기다려 한 감자만 발급한다', async t => {
    let cookie;
    let issued = 0;
    const calls = mockServer(t, async () => {
        const id = cookie ?? ++issued;
        await tick();
        cookie = id;
        return response(String(id));
    });
    const [first, second] = await Promise.all([open(page()), open(page())]);
    assert.equal(issued, 1);
    assert.deepEqual(first, second);
    assert.deepEqual(calls, [visit, visit]);
});

test('잠금을 기다리던 문서가 숨겨지면 다른 탭을 막지 않고 표시 후 방문한다', async t => {
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const calls = mockServer(t, async n => {
        if (n === 1) {
            started.resolve();
            await release.promise;
        }
        return response('player');
    });
    const first = open(page());
    await started.promise;
    const doc = page();
    const waiting = open(doc);
    await tick();
    visibility(doc, 'hidden');
    release.resolve();
    await first;
    await open(page());
    assert.equal(calls.length, 2);
    visibility(doc, 'visible');
    await waiting;
    assert.equal(calls.length, 3);
});

test('진행 중에 나간 화면의 결과를 버리고 뒤따른 요청은 새 응답만 받는다', async t => {
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const calls = mockServer(t, async n => {
        if (n !== 1) return response('current');
        started.resolve();
        await release.promise;
        return response('previous');
    });
    const doc = page();
    const controller = new AbortController();
    const first = open(doc, controller);
    await started.promise;
    controller.abort();
    const second = open(doc);
    await tick();
    assert.equal(calls.length, 1);
    release.resolve();
    await assert.rejects(first, { name: 'AbortError' });
    assert.equal((await second).guestId, 'current');
    assert.deepEqual(calls, [visit, ordinary]);
});

test('실패한 최초 방문은 자동 복구에서 갱신하지 않고 보이는 문서의 직접 재시도에서만 갱신한다', async t => {
    const calls = mockServer(t, n => {
        if (n === 1) throw new TypeError('offline');
        if (n === 2) return new Response(null, { status: 503 });
        return response('player');
    });
    const doc = page();
    await assert.rejects(open(doc), /offline/);
    await assert.rejects(open(doc), /서버에 연결/);
    visibility(doc, 'hidden');
    const manual = retry(doc);
    await tick();
    assert.deepEqual(calls, [visit, ordinary]);
    visibility(doc, 'visible');
    assert.equal((await manual).guestId, 'player');
    await open(doc);
    assert.deepEqual(calls, [visit, ordinary, visit, ordinary]);
});

test('최초 요청이 실패한 뒤 직접 재시도로 성공하면 이후 만료·재시도는 일반 호출로 새 감자를 받는다', async t => {
    const calls = mockServer(t, n => {
        if (n === 1) return new Response(null, { status: 503 });
        if (n === 3) return new Response(null, { status: 401 });
        return response(n === 2 ? 'old' : 'new');
    });
    const doc = page();
    await assert.rejects(open(doc), /서버에 연결/);
    assert.equal((await retry(doc)).guestId, 'old');
    await assert.rejects(open(doc), /게스트 이용 시간이/);
    assert.equal((await retry(doc)).guestId, 'new');
    assert.deepEqual(calls, [visit, visit, ordinary, ordinary]);
});

test('잠금 대기를 취소한 문서는 순서가 돌아와도 발급하지 않는다', async t => {
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const calls = mockServer(t, async () => {
        started.resolve();
        await release.promise;
        return response('player');
    });
    const first = open(page());
    await started.promise;
    const controller = new AbortController();
    const pending = open(page(), controller);
    await tick();
    controller.abort();
    release.resolve();
    await assert.rejects(pending, { name: 'AbortError' });
    await first;
    assert.deepEqual(calls, [visit]);
});

test('정상 상태 코드여도 감자 정보가 잘못되면 직접 재시도에서 방문을 다시 요청한다', async t => {
    const calls = mockServer(t, n => response(n === 1 ? '' : 'player'));
    const doc = page();
    await assert.rejects(open(doc), /게스트 정보를 확인/);
    assert.equal((await retry(doc)).guestId, 'player');
    await retry(doc);
    assert.deepEqual(calls, [visit, visit, ordinary]);
});
