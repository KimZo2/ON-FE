import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomPositions } from '../services/connection/RoomPositions.js';
import { StompConnectionManager } from '../services/connection/StompConnectionManager.js';
import { enterPublicRoom } from '../apis/client/guestService.js';

const me = {
    userId: 'me', nickname: '나', avatar: 1, x: 2200, y: 536, direction: 'left',
    seq: 62, isMoving: false, jumping: false, version: 74
};
const other = { ...me, userId: 'other', seq: 1, avatar: 2 };
const snapshot = '/user/queue/pos-snapshot';
const ack = '/user/queue/move-ack';
const pos = '/topic/room/A/pos';
const left = '/topic/room/A/leave';

async function setup(t, guest = true, studyOptions) {
    const handlers = new Map(), sends = [], errors = [], events = [];
    const connection = new StompConnectionManager({
        guest,
        createClient: () => ({
            connected: false,
            activate() { this.connected = true; this.onConnect(); },
            deactivate() { this.connected = false; },
            subscribe(topic, handler) {
                handlers.set(topic, handler);
                return { unsubscribe: () => handlers.delete(topic) };
            },
            publish(frame) {
                sends.push({ to: frame.destination, body: JSON.parse(frame.body) });
            }
        })
    });
    if (!guest) t.mock.method(connection, 'authHeaders', () => ({}));
    t.after(() => connection.detach());
    const send = (topic, data) => handlers.get(topic)({ body: JSON.stringify(data) });
    const fail = error => {
        errors.push(error);
        connection.detach();
    };
    await connection.connect(fail);
    const joining = connection.joinRoom('A', 'me');
    send('/user/queue/join', { roomId: 'A', userId: 'me', message: 'ALREADY' });
    await joining;
    const positions = new RoomPositions(connection, 'me', fail, studyOptions);
    const ready = positions.sync({
        update: values => events.push(...values),
        message: value => events.push(value),
        leave: value => events.push(value)
    });
    return { connection, positions, ready, send, handlers, sends, events, errors };
}

test('회원 새 탭은 현재 방의 위치와 62를 복원하기 전까지 움직이지 않고 63부터 이동한다', async t => {
    const { positions, ready, handlers, sends, send } = await setup(t, false);
    assert.deepEqual([...handlers.keys()], [pos, '/topic/room/A/msg', left, ack, snapshot]);
    assert.deepEqual(sends.map(e => e.to), ['/app/room/A/join', '/app/room/A/sync']);
    send(snapshot, { roomId: 'B', positions: [me] });
    positions.move(me, 0);
    assert.equal(sends.length, 2);
    send(snapshot, { roomId: 'A', positions: [me] });
    await ready;
    assert.deepEqual(positions.players.get('me'), me);
    assert.equal(handlers.has(snapshot), false);
    const moving = { ...me, x: 2196, isMoving: true };
    positions.move(moving, 10);
    positions.move(moving, 80);
    positions.move(moving, 110);
    positions.move({ ...moving, isMoving: false }, 112);
    positions.move({ ...moving, isMoving: false }, 115);
    assert.deepEqual(sends.slice(2).map(e => e.body.seq), [63, 64, 65]);
    assert.deepEqual(sends[2].body, { x: 2196, y: 536, seq: 63, direction: 'left', isMoving: true, jumping: false });
    assert.equal(sends.at(-1).body.isMoving, false);
});

test('조회 중 도착한 위치와 퇴장은 오래된 스냅샷보다 우선하고 재입장은 새 버전만 반영한다', async t => {
    const { positions, ready, send, events } = await setup(t);
    send(pos, { roomId: 'A', updates: [{ ...me, seq: 63, version: 75 }] });
    send(left, { userId: 'other', reason: 'LEFT', version: 76 });
    send(snapshot, { roomId: 'A', positions: [me, other] });
    await ready;
    assert.equal(positions.seq, 63);
    assert.equal(positions.players.size, 1);
    send(pos, { roomId: 'B', updates: [{ ...other, version: 90 }] });
    send(pos, { roomId: 'A', updates: [other, { ...other, version: 76 }] });
    assert.equal(positions.players.size, 1);
    const back = { ...other, seq: 0, version: 77 };
    send(pos, { roomId: 'A', updates: [back, back] });
    send(left, { userId: 'other', version: 76 });
    assert.deepEqual(events, [{ userId: 'other', reason: 'LEFT', version: 76 }, back]);
    assert.deepEqual(positions.players.get('other'), back);
});

test('정지 점프와 이동 중 착지를 즉시 전송하고 기존 성공 순번으로 온 거절도 처리한다', async t => {
    const { positions, ready, send, sends, errors } = await setup(t);
    send(snapshot, { roomId: 'A', positions: [me] });
    await ready;
    positions.move({ ...me, jumping: true }, 0);
    send(ack, { ok: true, appliedSeq: 63 });
    positions.move({ ...me, jumping: true, isMoving: true }, 18);
    positions.move({ ...me, isMoving: true }, 48);
    assert.deepEqual(sends.slice(2).map(e => e.body.jumping), [true, true, false]);
    send(ack, { ok: false, code: 'STALE', appliedSeq: 63 });
    positions.move(me, 90);
    assert.equal(errors.length, 1);
    assert.equal(sends.length, 5);
});

test('새로고침은 퇴장을 보내지 않고 이전 이동·구독·지연 응답을 차단한다', async t => {
    const { positions, ready, connection, handlers, send, sends, errors } = await setup(t);
    send(snapshot, { roomId: 'A', positions: [me] });
    await ready;
    const delayed = handlers.get(pos);
    connection.detach();
    assert.equal(handlers.size, 0);
    await connection.connect();
    delayed({ body: JSON.stringify({ roomId: 'A', updates: [other] }) });
    positions.move(me);
    assert.equal(positions.players.size, 1);
    assert.equal(sends.length, 2);
    assert.equal(errors.length, 0);
});

test('게스트 위치 누락은 실패하고 최초 위치가 없는 회원만 시작 좌표를 전송한다', async t => {
    const guest = await setup(t);
    guest.send(snapshot, { roomId: 'A', positions: [other] });
    await assert.rejects(guest.ready, /내 위치/);
    const member = await setup(t, false);
    member.send(snapshot, { roomId: 'A', positions: [] });
    await member.ready;
    member.positions.move({ ...me, x: 400, y: 480 });
    assert.equal(member.sends.at(-1).body.seq, 1);
});

test('전체 위치 응답이 유실되면 입력을 막고 재연결을 안내한다', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { positions, ready, sends } = await setup(t);
    t.mock.timers.tick(10000);
    await assert.rejects(ready, /다시 연결/);
    positions.move(me);
    assert.equal(sends.length, 2);
});

test('자동 입장만 FULL 뒤 목록을 다시 읽고 다른 빈 방에 한 번 더 요청한다', async t => {
    let calls = 0;
    const attempts = [];
    const signal = new AbortController().signal;
    const rooms = ['A', 'B', 'C'].map(roomId => ({ roomId, roomCurrentPersonCnt: 39, roomMaximumPersonCnt: 40 }));
    t.mock.method(globalThis, 'fetch', async () => {
        calls++;
        return Response.json({ isSuccess: true, data: { rooms } });
    });
    const join = async room => {
        attempts.push(room.roomId);
        if (room.roomId !== 'B') throw Object.assign(new Error('만석'), { code: 'FULL' });
    };
    const next = await enterPublicRoom(signal, 'A', true, join);
    assert.equal(next.roomId, 'B');
    assert.equal(calls, 2);
    await assert.rejects(enterPublicRoom(signal, 'C', false, join), /만석/);
    assert.equal(calls, 3);
    rooms[1].roomCurrentPersonCnt = 40;
    await assert.rejects(enterPublicRoom(signal, 'A', true, join), /만석/);
    assert.equal(calls, 5);
    assert.deepEqual(attempts, ['A', 'B', 'C', 'A', 'C']);
    await assert.rejects(enterPublicRoom(signal, 'A', true, async () => { throw new Error('연결 실패'); }), /연결 실패/);
    assert.equal(calls, 6);
});

test('RATE_LIMIT 한 건은 연결을 유지하고 기다리는 중의 마지막 정지만 새 순번으로 재시도한다', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { positions, ready, send, sends, errors } = await setup(t);
    send(snapshot, { roomId: 'A', positions: [me] });
    await ready;
    positions.move({ ...me, isMoving: true }, 0);
    const limit = { ok: false, appliedSeq: 62, code: 'RATE_LIMIT' };
    send(ack, limit);
    send(ack, limit);
    positions.move({ ...me, x: 2220, isMoving: true, jumping: true }, 110);
    positions.move({ ...me, x: 2223 }, 132);
    t.mock.timers.tick(160);
    assert.equal(sends.length, 4);
    assert.deepEqual(sends.at(-1).body, { x: 2223, y: 536, isMoving: false, jumping: false, direction: 'left', seq: 64 });
    send(ack, { ok: true, appliedSeq: 64 });
    t.mock.timers.tick(5000);
    assert.equal(sends.length, 4);
    assert.equal(errors.length, 0);
    assert.ok(positions.ready);
});

test('RATE_LIMIT이 반복돼도 재시도는 세 번뿐이고 교체한 연결의 타이머는 이동을 보내지 않는다', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const limit = { ok: false, code: 'RATE_LIMIT', appliedSeq: 62 };
    for (const close of [true, false]) {
        const { positions, ready, connection, send, sends, errors } = await setup(t);
        send(snapshot, { roomId: 'A', positions: [me] });
        await ready;
        positions.move(me);
        send(ack, limit);
        if (close) {
            connection.detach();
            await connection.connect();
        } else {
            for (const delay of [160, 400, 800]) {
                t.mock.timers.tick(delay);
                send(ack, limit);
            }
        }
        t.mock.timers.tick(60000);
        assert.equal(errors.length, close ? 0 : 1);
        assert.equal(sends.length, close ? 3 : 6);
    }
});

test('착석 직후 늦은 SEATED는 재전송만 정리하고 일어난 뒤 높은 순번으로 다시 걷는다', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let notices = 0;
    const { positions, ready, send, sends, errors } = await setup(t, true, {
        onSeated: () => { notices++; }
    });
    send(snapshot, { roomId: 'A', positions: [me] });
    await ready;
    positions.move({ ...me, isMoving: true }, 0);
    send(ack, { ok: false, code: 'RATE_LIMIT', appliedSeq: 62 });
    positions.move({ ...me, x: 2220 }, 140);
    send(ack, { ok: false, code: 'SEATED', appliedSeq: 62 });
    send(ack, { ok: false, code: 'RATE_LIMIT', appliedSeq: 62 });
    t.mock.timers.tick(2000);
    assert.equal(sends.length, 3);
    assert.equal(notices, 1);
    assert.equal(errors.length, 0);
    assert.equal(positions.ready, true);
    positions.move({ ...me, x: 2220 }, 2100);
    assert.equal(sends.at(-1).body.seq, 64);
    send(ack, { ok: false, code: 'STALE', appliedSeq: 62 });
    assert.equal(errors.length, 1);
});

test('착석 요청 대기와 새 탭에서 복원한 좌석은 이전 이동 재시도를 중단한다', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let studyState = 'FREE';
    const { positions, ready, send, sends, errors } = await setup(t, true, {
        canRetryMove: () => studyState === 'FREE'
    });
    send(snapshot, { roomId: 'A', positions: [me] });
    await ready;
    positions.move({ ...me, isMoving: true }, 0);
    send(ack, { ok: false, code: 'RATE_LIMIT', appliedSeq: 62 });
    studyState = 'SIT';
    t.mock.timers.tick(160);
    assert.equal(sends.length, 3);
    studyState = 'FOCUS';
    send(ack, { ok: false, code: 'SEATED', appliedSeq: 62 });
    send(ack, { ok: false, code: 'RATE_LIMIT', appliedSeq: 62 });
    t.mock.timers.tick(2000);
    assert.equal(sends.length, 3);
    assert.equal(errors.length, 0);
    assert.equal(positions.ready, true);
});

test('COLLISION 응답은 비치명 처리하고 서버 권위 좌표로 보정하며 오래된 충돌 응답은 무시한다', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const collisions = [];
    const { positions, ready, send, sends, errors } = await setup(t);
    const unsub = positions.onCollision(event => collisions.push(event));
    send(snapshot, { roomId: 'A', positions: [me, other] });
    await ready;

    // 63 이동이 충돌 거절되고 권위 좌표(2180, 536)를 받는다.
    positions.move({ ...me, x: 2196, isMoving: true }, 0);
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 62, requestedSeq: 63, x: 2180, y: 536, version: 75, serverTs: 1000 });
    assert.equal(errors.length, 0);
    assert.equal(positions.ready, true);
    assert.equal(collisions.length, 1);
    assert.equal(collisions[0].x, 2180);
    assert.equal(collisions[0].y, 536);
    assert.equal(collisions[0].requestedSeq, 63);
    assert.equal(positions.players.get('me').x, 2180);
    assert.equal(positions.players.get('me').isMoving, false);

    // 정지 상태에서 같은 권위 좌표로 move를 호출해도 불필요한 재이동 패킷을 보내지 않는다.
    const countAfterCollision = sends.length;
    positions.move({ ...me, x: 2180, y: 536, isMoving: false, jumping: false }, 20);
    assert.equal(sends.length, countAfterCollision);

    // 중복 requestedSeq=63 충돌 응답은 무시한다.
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 62, requestedSeq: 63, x: 2170, y: 536, version: 75, serverTs: 1001 });
    assert.equal(collisions.length, 1);

    // 오래된 version(74 < 75) 충돌 응답은 최신 위치를 덮지 않는다.
    positions.move({ ...me, x: 2172, isMoving: true }, 120);
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 62, requestedSeq: 64, x: 2165, y: 536, version: 74, serverTs: 1002 });
    assert.equal(collisions.length, 1);

    // 65 이동을 보내고 66 이동까지 전송 중(미승인)인 상태에서 65 COLLISION은 즉시 보정한다.
    positions.move({ ...me, x: 2160, isMoving: true }, 240);
    positions.move({ ...me, x: 2150, isMoving: false }, 360);
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 62, requestedSeq: 65, x: 2175, y: 536, version: 76, serverTs: 1003 });
    assert.equal(collisions.length, 2);
    assert.equal(collisions[1].x, 2175);
    assert.equal(collisions[1].requestedSeq, 65);

    // 66이 이미 ok: true로 승인된 뒤 늦은 오래된 COLLISION은 최신 위치를 덮지 않는다.
    send(ack, { ok: true, appliedSeq: 66 });
    const countAfterApprove = collisions.length;
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 62, requestedSeq: 66, x: 2170, y: 536, version: 76, serverTs: 1004 });
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 62, requestedSeq: 65, x: 2170, y: 536, version: 76, serverTs: 1005 });
    assert.equal(collisions.length, countAfterApprove);

    unsub();
});

test('RTT 100ms 초과의 연속 이동 중 지연·반복 COLLISION ACK가 즉시 보정되고 오래된 메시지·타 방·종료 후 메시지는 무시된다', async t => {
    const collisions = [];
    const { positions, ready, connection, send, errors } = await setup(t);
    positions.onCollision(event => collisions.push(event));
    send(snapshot, { roomId: 'A', positions: [{ ...me, version: 0 }, other] });
    await ready;

    // RTT 150ms 시뮬레이션: 100ms마다 연속 MOVE(63..66) 전송 중 150ms 지연된 COLLISION이 도착한다.
    positions.move({ ...me, x: 2196, isMoving: true }, 0); // seq 63
    positions.move({ ...me, x: 2192, isMoving: true }, 100); // seq 64
    // t=150: seq 63 COLLISION 도착 (this.seq=64, version=0 허용)
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 62, requestedSeq: 63, x: 2180, y: 536, version: 0 });
    assert.equal(collisions.length, 1);
    assert.equal(collisions[0].requestedSeq, 63);
    assert.equal(collisions[0].x, 2180);

    positions.move({ ...me, x: 2188, isMoving: true }, 200); // seq 65
    // t=250: seq 64 COLLISION 도착 (this.seq=65)
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 62, requestedSeq: 64, x: 2180, y: 536, version: 1 });
    assert.equal(collisions.length, 2);
    assert.equal(collisions[1].requestedSeq, 64);

    // 중복(64) 및 오래된 version(0 < 1), 타 방(B) COLLISION은 무시한다.
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 62, requestedSeq: 64, x: 2170, y: 536, version: 1 });
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 62, requestedSeq: 65, x: 2170, y: 536, version: 0 });
    send(ack, { roomId: 'B', ok: false, code: 'COLLISION', appliedSeq: 62, requestedSeq: 65, x: 2170, y: 536, version: 2 });
    assert.equal(collisions.length, 2);

    // 최신 seq 65 COLLISION은 반영되고 연결은 유지된다.
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 62, requestedSeq: 65, x: 2182, y: 536, version: 2 });
    assert.equal(collisions.length, 3);
    assert.equal(collisions[2].x, 2182);
    assert.equal(positions.ready, true);
    assert.equal(errors.length, 0);

    // 방 전환/연결 종료 후 도착한 지연 COLLISION은 무시한다.
    connection.detach();
    assert.equal(positions.ready, false);
    assert.equal(collisions.length, 3);
});

test('COLLISION 롤백 직전 인플라이트 후속 이동이 서버에서 승인되면 최종 승인 좌표로 정합을 맞춘다', async t => {
    const events = [];
    const { positions, ready, send, errors } = await setup(t);
    positions.onCollision(event => events.push(event));
    send(snapshot, { roomId: 'A', positions: [me, other] });
    await ready;

    // 케이스 1: 63 충돌 후 이미 전송된 64(방향 전환 정지)가 서버에서 승인되고 이후 새 이동이 없는 경우
    positions.move({ ...me, x: 2196, y: 536, isMoving: true }, 0); // seq 63
    positions.move({ ...me, x: 2196, y: 510, isMoving: false }, 100); // seq 64
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 62, requestedSeq: 63, x: 2180, y: 536, version: 75 });
    assert.equal(events.length, 1);
    assert.equal(events[0].x, 2180);
    assert.equal(positions.players.get('me').y, 536);

    // 64가 서버에서 승인되면 롤백됐던 hero를 64의 승인 좌표(2196, 510)로 맞춘다.
    send(ack, { ok: true, appliedSeq: 64 });
    assert.equal(events.length, 2);
    assert.equal(events[1].appliedSeq, 64);
    assert.equal(events[1].requestedSeq, null);
    assert.equal(events[1].x, 2196);
    assert.equal(events[1].y, 510);
    assert.equal(positions.players.get('me').y, 510);

    // 케이스 2: 65 충돌 후 66이 인플라이트였으나, 그 사이 클라이언트가 67을 새로 보냈다면 66 승인으로 되돌리지 않는다.
    positions.move({ ...me, x: 2190, y: 510, isMoving: true }, 200); // seq 65
    positions.move({ ...me, x: 2185, y: 490, isMoving: true }, 300); // seq 66
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 64, requestedSeq: 65, x: 2196, y: 510, version: 76 });
    assert.equal(events.length, 3);
    positions.move({ ...me, x: 2210, y: 510, isMoving: false }, 400); // seq 67 (새 이동)
    send(ack, { ok: true, appliedSeq: 66 });
    assert.equal(events.length, 3);
    send(ack, { ok: true, appliedSeq: 67 });
    assert.equal(events.length, 3);
    assert.equal(errors.length, 0);
    assert.equal(positions.ready, true);
});

test('COLLISION 도착 시 대기 중인 RATE_LIMIT 재시도를 취소하고 유예 상태 갱신을 유지한다', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { positions, ready, send, sends, errors } = await setup(t, false);
    send(snapshot, { roomId: 'A', positions: [me, { ...other, grace: true, version: 74 }] });
    await ready;
    assert.equal(positions.players.get('other').grace, true);

    // 유예 해제 브로드캐스트 반영
    send(pos, { roomId: 'A', updates: [{ ...other, grace: false, version: 75 }] });
    assert.equal(positions.players.get('other').grace, false);

    // RATE_LIMIT 재시도 대기 중 COLLISION이 오면 이전 충돌 목표를 재전송하지 않는다.
    positions.move({ ...me, x: 2190, isMoving: true }, 0);
    send(ack, { ok: false, code: 'RATE_LIMIT', appliedSeq: 62 });
    const before = sends.length;
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 62, requestedSeq: 63, x: 2200, y: 536, version: 75, serverTs: 1005 });
    t.mock.timers.tick(2000);
    assert.equal(sends.length, before);
    assert.equal(errors.length, 0);
    assert.equal(positions.ready, true);
});

test('이동 중 승인된 뒤 COLLISION이 오면 정지 패킷을 즉시 전송하고 연속 충돌에서 중복 정지를 보내지 않는다', async t => {
    const { positions, ready, send, sends, errors } = await setup(t);
    positions.onCollision(event => {
        positions.move({
            x: event.x,
            y: event.y,
            direction: event.direction,
            isMoving: false,
            jumping: false
        }, 250);
    });
    send(snapshot, { roomId: 'A', positions: [me, other] });
    await ready;

    // seq 63 이동이 서버에서 승인(isMoving: true)되고, 고지연으로 seq 64·65가 연달아 전송된다.
    positions.move({ ...me, x: 2180, isMoving: true }, 0); // seq 63
    send(ack, { ok: true, appliedSeq: 63 });
    positions.move({ ...me, x: 2160, isMoving: true }, 110); // seq 64
    positions.move({ ...me, x: 2140, isMoving: true }, 220); // seq 65

    const beforeCollision = sends.length;
    // seq 64 COLLISION 도착: 서버 최신 적용본(63)은 isMoving: true이므로 정지 패킷(seq 66)을 즉시 1회 전송한다.
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 63, requestedSeq: 64, x: 2180, y: 536, version: 75 });
    assert.equal(sends.length, beforeCollision + 1);
    assert.deepEqual(sends.at(-1).body, {
        x: 2180, y: 536, direction: 'left', isMoving: false, jumping: false, seq: 66
    });

    // seq 66 정지가 인플라이트인 상태에서 seq 65 COLLISION이 연이어 도착해도 중복 정지를 보내지 않는다.
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 63, requestedSeq: 65, x: 2180, y: 536, version: 75 });
    assert.equal(sends.length, beforeCollision + 1);

    // 정지(seq 66) 승인 후 같은 좌표 정지는 중복 전송되지 않고, 이동 재개는 100ms 스로틀 없이 즉시 전송된다.
    send(ack, { ok: true, appliedSeq: 66 });
    positions.move({ ...me, x: 2180, y: 536, isMoving: false }, 260);
    assert.equal(sends.length, beforeCollision + 1);
    positions.move({ ...me, x: 2190, y: 536, direction: 'right', isMoving: true }, 270);
    assert.equal(sends.length, beforeCollision + 2);
    assert.equal(sends.at(-1).body.seq, 67);
    assert.equal(sends.at(-1).body.isMoving, true);

    // ok: true보다 COLLISION(appliedSeq=67)이 먼저 와도 inFlight에서 67의 isMoving=true를 판별해 정지를 전송한다.
    positions.move({ ...me, x: 2205, y: 536, direction: 'right', isMoving: true }, 380); // seq 68
    const beforeEarly = sends.length;
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 67, requestedSeq: 68, x: 2190, y: 536, version: 76 });
    assert.equal(sends.length, beforeEarly + 1);
    assert.equal(sends.at(-1).body.isMoving, false);
    assert.equal(sends.at(-1).body.x, 2190);
    assert.equal(errors.length, 0);
});

test('이동 중 RATE_LIMIT 뒤 COLLISION이 오면 이전 이동 재시도를 취소하고 정지 패킷만 전송·재시도한다', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { positions, ready, send, sends, errors } = await setup(t);
    positions.onCollision(event => {
        positions.move({
            x: event.x,
            y: event.y,
            direction: event.direction,
            isMoving: false,
            jumping: false
        }, 250);
    });
    send(snapshot, { roomId: 'A', positions: [me, other] });
    await ready;

    positions.move({ ...me, x: 2180, isMoving: true }, 0); // seq 63
    send(ack, { ok: true, appliedSeq: 63 });
    positions.move({ ...me, x: 2160, isMoving: true }, 120); // seq 64
    send(ack, { ok: false, code: 'RATE_LIMIT', appliedSeq: 63 });

    // RATE_LIMIT 대기 중 COLLISION 도착: 이전 충돌 이동 재시도를 취소하고 정지(seq 65)를 즉시 보낸다.
    const before = sends.length;
    send(ack, { ok: false, code: 'COLLISION', appliedSeq: 63, requestedSeq: 64, x: 2180, y: 536, version: 75 });
    assert.equal(sends.length, before + 1);
    assert.equal(sends.at(-1).body.seq, 65);
    assert.equal(sends.at(-1).body.isMoving, false);

    // 정지 패킷 자체가 RATE_LIMIT을 받아도 충돌 좌표가 아닌 정지 패킷을 재시도한다.
    send(ack, { ok: false, code: 'RATE_LIMIT', appliedSeq: 63 });
    t.mock.timers.tick(160);
    assert.equal(sends.length, before + 2);
    assert.equal(sends.at(-1).body.seq, 66);
    assert.equal(sends.at(-1).body.isMoving, false);
    assert.equal(sends.at(-1).body.x, 2180);
    send(ack, { ok: true, appliedSeq: 66 });
    t.mock.timers.tick(2000);
    assert.equal(sends.length, before + 2);
    assert.equal(errors.length, 0);
});
