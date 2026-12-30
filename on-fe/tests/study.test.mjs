import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomStudy } from '../services/connection/RoomStudy.js';
import { desks, pathTo, STUDY } from '../services/school/plan.js';
import { duration, nearestSeat, remainingStudyTimer, studyTimes, withinSeat } from '../services/school/study.js';

function setup() {
    const roomId = 'room-a';
    const userId = 'player';
    const handlers = new Map();
    const sent = [];
    const session = new AbortController();
    const queue = '/user/queue/study';
    const topic = '/topic/room/' + roomId + '/study';
    const study = new RoomStudy({
        roomId, session,
        subscribe: (path, receive) => handlers.set(path, receive),
        publish: (path, body) => sent.push({ path, body })
    }, userId);
    study.listen();
    const send = (path, overrides) => handlers.get(path)({
        roomId, version: 1, serverNow: 1000, code: 'OK',
        me: { userId, state: 'FREE', seatId: null, todayMs: 0, roomMs: 0 },
        seats: [], requestId: null, ...overrides
    });
    return { study, sent, session, mine: data => send(queue, data), broadcast: data => send(topic, data) };
}

test('SYNC는 좌석 구독 뒤에 전송하며 요청 ID가 일치해야 완료된다', async () => {
    const { study, sent, mine } = setup();
    const result = study.send('SYNC');
    const [{ path, body }] = sent;
    assert.equal(path, '/app/room/room-a/study');
    assert.match(body.requestId, /^[\da-f-]{36}$/);
    assert.equal(body.action, 'SYNC');
    mine({ requestId: 'other' });
    assert.equal(study.snapshot().pending, 'SYNC');
    mine({ requestId: body.requestId });
    await result;
    assert.equal(study.snapshot().me.state, 'FREE');
    assert.equal(study.snapshot().pending, null);
});

test('중복 착석은 한 번만 보내며 실패 뒤 공개 목록을 갱신한다', async () => {
    const { study, sent, mine } = setup();
    const result = study.send('SIT', { seatId: 16 });
    await assert.rejects(study.send('SIT', { seatId: 16 }));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.seatId, 16);
    mine({ requestId: sent[0].body.requestId, code: 'TAKEN', seats: [{ seatId: 16, userId: 'other' }] });
    await assert.rejects(result, /이미 사용 중/);
    assert.equal(study.snapshot().me.seatId, null);
    assert.equal(study.snapshot().public.seats.length, 1);
});

test('공개와 개인 버전을 따로 비교하고 다른 방·개인의 값은 적용하지 않는다', () => {
    const { study, mine, broadcast } = setup();
    const me = { userId: 'player', state: 'PAUSED', seatId: 8, confirmUntil: 1234 };
    broadcast({ version: 12, seats: [{ seatId: 8, userId: 'player', state: 'PAUSED' }], me });
    assert.equal(study.snapshot().me, null);
    mine({ version: 11, me });
    mine({ version: 12, roomId: 'different', me: { ...me, seatId: 4 } });
    mine({ version: 10, me: { ...me, state: 'FOCUS', confirmUntil: null } });
    mine({ version: 11, serverNow: 999, me: { ...me, state: 'FREE' } });
    mine({ version: 13, me: { ...me, userId: 'someone-else' }, seats: [{ seatId: 8 }] });
    assert.equal(study.snapshot().me.seatId, 8);
    assert.equal(study.snapshot().me.state, 'PAUSED');
    assert.equal(study.snapshot().me.confirmUntil, 1234);
    assert.equal(study.snapshot().public.seats.length, 1);
});

test('응답 유실 시 변경을 멈추고 SYNC로 복원하면 다시 동작한다', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { study, sent, mine } = setup();
    const result = study.send('PAUSE');
    t.mock.timers.tick(10000);
    await assert.rejects(result, /응답이 늦어지고/);
    await assert.rejects(study.send('STAND'));
    assert.equal(sent.length, 1);
    const sync = study.send('SYNC');
    mine({ requestId: sent[1].body.requestId, me: { userId: 'player', state: 'PAUSED' } });
    await sync;
    assert.equal(study.snapshot().needsSync, false);
    assert.equal(study.snapshot().me.state, 'PAUSED');
});

test('단절 중 대기 중인 요청을 취소하고 뒤늦은 응답을 버린다', async () => {
    const { study, sent, mine, session } = setup();
    const result = study.send('KEEP');
    session.abort();
    await assert.rejects(result, { name: 'AbortError' });
    mine({ requestId: sent[0].body.requestId });
    assert.equal(study.snapshot().me, null);
    await assert.rejects(study.send('SYNC'));
    assert.equal(sent.length, 1);
});

test('40개 좌석 ID는 배열과 동일하며 입구에서 각 착석 거리 안까지 걸을 수 있다', () => {
    assert.equal(desks.length, 40);
    for (const [index, seat] of desks.entries()) {
        assert.equal(seat.id, index + 1);
        const route = pathTo(STUDY, seat);
        assert(route.length && withinSeat(route.at(-1), seat), seat.id + '번 자리');
        assert.equal(nearestSeat(seat, 47)?.id, seat.id);
    }
    assert.equal(nearestSeat(STUDY, 47), null);
    assert.equal(withinSeat({ x: 80, y: 0 }, { x: 0, y: 0 }), true);
    assert.equal(withinSeat({ x: 81, y: 0 }, { x: 0, y: 0 }), false);
});

test('공부 시계는 집중 중에만 흐르고 한국 자정에 오늘의 합계만 나눈다', () => {
    const now = Date.parse('2026-12-30T15:00:00Z');
    const me = { state: 'FOCUS', todayMs: 123000, roomMs: 100000, received: 100, serverNow: now - 1000 };
    assert.deepEqual(studyTimes(me, 2100), { serverNow: now + 1000, room: 102000, today: 1000 });
    assert.deepEqual(studyTimes({ ...me, state: 'PAUSED' }, 2100), { serverNow: now + 1000, room: 100000, today: 0 });
    assert.equal(duration(3661000), '1:01:01');
});

test('설정 버전이 오래되면 서버 최신값을 적용하고 같은 변경을 자동 재전송하지 않는다', async () => {
    const { study, sent, mine } = setup();
    const me = { userId: 'player', state: 'FREE', seatId: null, todayMs: 0, roomMs: 0 };
    mine({ me: { ...me, settingsVersion: 3, goal: '이전 목표', showTime: false, showGoal: false } });
    const settings = { settingsVersion: 3, goal: '내 편집', showTime: false, showGoal: true };
    const save = study.send('SETTINGS', settings);
    const { requestId, action, ...payload } = sent[0].body;
    assert.equal(action, 'SETTINGS');
    assert.deepEqual(payload, settings);
    mine({ version: 2, requestId, code: 'STALE',
        me: { ...me, settingsVersion: 4, goal: '다른 탭 목표', showTime: true, showGoal: false } });
    await assert.rejects(save, { code: 'STALE', message: /최신 설정.*다시 저장/ });
    assert.equal(study.snapshot().me.settingsVersion, 4);
    assert.equal(study.snapshot().me.goal, '다른 탭 목표');
    assert.equal(study.snapshot().pending, null);
    assert.equal(sent.length, 1);
});

test('방 누적 시간이 초기화되면 60분부터 시작한 25분 타이머를 보여주지 않는다', () => {
    const timer = { minutes: 25, end: 85 * 60000 };
    assert.equal(remainingStudyTimer(timer, 60 * 60000), 25 * 60000);
    assert.equal(remainingStudyTimer(timer, 70 * 60000), 15 * 60000);
    assert.equal(remainingStudyTimer(timer, 86 * 60000), 0);
    assert.equal(remainingStudyTimer(timer, 0), null);
    assert.equal(remainingStudyTimer(timer, 59 * 60000), null);
});
