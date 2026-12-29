import test from 'node:test';
import assert from 'node:assert/strict';
import { StompConnectionManager } from '../services/connection/StompConnectionManager.js';
import { SubscriptionManager } from '../services/connection/SubscriptionManager.js';
import { getGuest, getPublicRoom } from '../apis/client/guestService.js';

const guest = { guestId: 'g', nickname: '감자1234', avatar: 1 };
const room = { roomId: 'A', roomName: '열린 자습실', roomCurrentPersonCnt: 0, roomMaximumPersonCnt: 4 };
const accepted = { roomId: 'A', userId: 'g', message: 'OK', count: 1 };
const inbox = '/user/queue/join';

function setup(t, { member = false, activate = true } = {}) {
    const events = [];
    const handlers = new Map();
    const createClient = config => ({
        config,
        connected: false,
        activate() {
            if (activate) {
                this.connected = true;
                this.onConnect();
            }
        },
        deactivate() {
            this.connected = false;
            events.push('close');
        },
        subscribe(topic, callback, headers) {
            events.push({ topic, headers });
            handlers.set(topic, callback);
            return { unsubscribe: () => handlers.delete(topic) };
        },
        publish(frame) {
            events.push(frame);
            this.reply?.();
        }
    });
    const connection = new StompConnectionManager({ guest: !member, createClient });
    t.after(() => connection.disconnect());
    const respond = data => handlers.get(inbox)({ body: JSON.stringify(data) });
    return { connection, handlers, events, respond };
}

test('게스트 세션과 목록은 쿠키로만 요청하고 지정된 공개방만 선택한다', async t => {
    const signal = new AbortController().signal;
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        requests.push({ url, options });
        const data = url.endsWith('/guest/session') ? guest : { rooms: [room] };
        return Response.json({ isSuccess: true, data });
    });
    assert.deepEqual(await getGuest(signal), guest);
    assert.deepEqual(await getPublicRoom(signal), room);
    assert.deepEqual(await getPublicRoom(signal, 'A'), room);
    await assert.rejects(getPublicRoom(signal, 'B'), /열려 있는 자습실/);
    assert.equal(requests[0].options.method, 'POST');
    assert.deepEqual(requests[0].options.headers, { 'X-ON-Guest': '1' });
    assert.equal(requests[0].options.body, undefined);
    assert.ok(requests[1].url.endsWith('/room?page=1&size=6'));
    for (const { options } of requests) {
        assert.equal(options.credentials, 'include');
        assert.equal(options.headers?.Authorization, undefined);
    }
});

test('401 만료 후 회원 로그인 없이 게스트 세션을 새로 발급받을 수 있다', async t => {
    const signal = new AbortController().signal;
    t.mock.method(globalThis, 'fetch', async url => url.endsWith('/guest/session')
        ? Response.json({ isSuccess: true, data: guest })
        : new Response(null, { status: 401 }));
    await assert.rejects(getPublicRoom(signal), /게스트 이용 시간/);
    assert.deepEqual(await getGuest(signal), guest);
});

for (const message of ['OK', 'ALREADY']) {
    test(message + ' 즉시 응답과 중복 응답을 한 번만 반영하고 퇴장 시 핑과 구독을 정리한다', async t => {
        t.mock.timers.enable({ apis: ['setInterval'] });
        const { connection, handlers, events, respond } = setup(t);
        const client = await connection.connect();
        assert.deepEqual(client.config.connectHeaders, {});
        client.reply = () => {
            client.reply = null;
            assert.deepEqual([...handlers.keys()], [inbox]);
            respond({ ...accepted, message });
            respond({ ...accepted, message: 'FULL' });
        };
        const data = await connection.joinRoom('A', 'g', { nickname: '무시' });
        assert.equal(data.message, message);
        assert.deepEqual(events[0], { topic: inbox, headers: {} });
        assert.equal(events[1].destination, '/app/room/A/join');
        assert.equal(events[1].body, '{}');
        assert.equal(events[1].headers.Authorization, undefined);
        assert.equal(handlers.size, 0);
        connection.subscribe('/topic/room/A/msg', () => {});
        t.mock.timers.tick(30000);
        assert.equal(events.at(-1).destination, '/app/room/A/ping');
        connection.disconnect();
        assert.equal(events.at(-2).destination, '/app/room/A/leave');
        assert.equal(handlers.size, 0);
        const after = events.length;
        t.mock.timers.tick(60000);
        assert.equal(events.length, after);
    });
}

test('회원 연결은 기존 인증과 입장 본문을 유지한다', async t => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => 'mock-member' } });
    t.after(() => {
        if (original) Object.defineProperty(globalThis, 'localStorage', original);
        else delete globalThis.localStorage;
    });
    const { connection, events, respond } = setup(t, { member: true });
    const client = await connection.connect();
    const payload = { nickname: '회원', password: null };
    const entry = connection.joinRoom('A', 'member', payload);
    respond({ ...accepted, userId: 'member' });
    await entry;
    assert.equal(client.config.connectHeaders.Authorization, 'Bearer mock-member');
    assert.equal(events[0].headers.Authorization, 'Bearer mock-member');
    assert.equal(events[1].headers.Authorization, 'Bearer mock-member');
    assert.deepEqual(JSON.parse(events[1].body), payload);
    connection.disconnect();
});

test('다른 방·신원 및 이전 연결의 승인·종료 이벤트는 새 요청을 바꾸지 않는다', async t => {
    const { connection, handlers, respond } = setup(t);
    const old = await connection.connect();
    const previous = connection.joinRoom('A', 'g');
    const late = handlers.get(inbox);
    connection.disconnect();
    await assert.rejects(previous, /취소/);
    const client = await connection.connect();
    const pending = connection.joinRoom('A', 'g');
    assert.throws(() => connection.subscribe('/topic/room/A/msg', () => {}), /승인된 방/);
    late({ body: JSON.stringify(accepted) });
    old.onWebSocketClose();
    respond({ ...accepted, roomId: 'B', message: 'FULL' });
    respond({ ...accepted, userId: 'other' });
    await Promise.resolve();
    assert.equal(connection.roomId, null);
    assert.equal(connection.getClient(), client);
    assert.deepEqual([...handlers.keys()], [inbox]);
    respond(accepted);
    assert.deepEqual(await pending, accepted);
    assert.throws(() => connection.subscribe('/topic/room/B/msg', () => {}), /승인된 방/);
});

for (const message of ['FULL', 'CLOSED_OR_NOT_FOUND', 'ERROR', 'unknown']) {
    test(message + ' 거절 후 방 구독과 퇴장 전송이 없다', async t => {
        const { connection, events, handlers, respond } = setup(t);
        await connection.connect();
        const pending = connection.joinRoom('A', 'g');
        respond({ ...accepted, message });
        await assert.rejects(pending, { code: message });
        assert.equal(connection.roomId, null);
        assert.equal(handlers.size, 0);
        assert.deepEqual(events.map(e => e.topic || e.destination || e), [inbox, '/app/room/A/join', 'close']);
    });
}

test('연결 응답과 입장 응답이 각각 유실되면 제한 시간에 대기를 끝낸다', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { connection: idle } = setup(t, { activate: false });
    const connecting = idle.connect();
    t.mock.timers.tick(10000);
    await assert.rejects(connecting, /연결이 지연/);
    const { connection, handlers } = setup(t);
    await connection.connect();
    const entry = connection.joinRoom('A', 'g');
    t.mock.timers.tick(10000);
    await assert.rejects(entry, /입장 응답/);
    assert.equal(handlers.size, 0);
    assert.equal(connection.isStompConnected(), false);
});

test('입장 중 연결 오류와 승인 후 단절을 각각 한 번만 알린다', async t => {
    const { connection, respond } = setup(t);
    const failed = t.mock.fn();
    const first = await connection.connect(failed);
    const entry = connection.joinRoom('A', 'g');
    first.onStompError();
    await assert.rejects(entry, /접속 정보/);
    first.onWebSocketClose();
    assert.equal(failed.mock.callCount(), 0);
    const second = await connection.connect(failed);
    const retry = connection.joinRoom('A', 'g');
    respond(accepted);
    await retry;
    second.onWebSocketError();
    second.onWebSocketClose();
    assert.equal(failed.mock.callCount(), 1);
    assert.equal(connection.roomId, null);
});

test('정상 JSON 처리 중 발생한 예외로 같은 콜백을 다시 호출하지 않는다', t => {
    const { connection, handlers } = setup(t);
    const handler = t.mock.fn(() => { throw new Error('처리 오류'); });
    return connection.connect().then(client => {
        const subscriptions = new SubscriptionManager();
        subscriptions.subscribe(inbox, handler, client);
        assert.throws(() => handlers.get(inbox)({ body: JSON.stringify(accepted) }), /처리 오류/);
        assert.equal(handler.mock.callCount(), 1);
        subscriptions.unsubscribeAll();
    });
});
