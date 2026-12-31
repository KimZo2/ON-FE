import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { advance } from '../services/plaza/movement.js';
import { getRoomPlan, listClubLayoutIds, PUBLIC_LAYOUT_ID } from '../services/school/plan.js';
import { nearestSeat, shouldPromptSeatKeep, withinSeat } from '../services/school/study.js';
import { camera, floorPoint } from '../services/school/view.js';
import {
    copyFriendInvite,
    createFriendRoom,
    previewFriendInvite,
    validateFriendRoomInput
} from '../apis/client/guestService.js';
import { StompConnectionManager } from '../services/connection/StompConnectionManager.js';
import {
    buildInviteUrl,
    connectRoomSession,
    createRoomSessionController,
    DEFAULT_SWITCH_TIMEOUT_MS,
    isFriendRoomMeta,
    navigateFromInvite,
    normalizeRoomMeta,
    parseInviteInput,
    switchRoomSession
} from '../services/connection/friendRoom.js';
import { studyTimerKey } from '../services/school/study.js';
import {
    clearActiveRoomTransfer,
    clearLastRoomId,
    consumeActiveRoomTransfer,
    consumePendingEntry,
    getLastRoomId,
    saveLastRoomId,
    setActiveRoomTransfer,
    setPendingEntry
} from '../services/connection/friendRoomMemory.js';

const here = dirname(fileURLToPath(import.meta.url));
const manifestPath = join(here, '..', 'services', 'school', 'club-solo-v1.json');
const PINNED_SHA256 = 'c4fdb21a9db0056df0c1acfef08eb0797ebc83fb16f3322cdbc41fee3400af2a';

function walkPlan(plan, from, to) {
    const p = { ...from };
    const route = plan.pathTo(p, to);
    assert.ok(route.length > 0, `no route from ${JSON.stringify(from)} to ${JSON.stringify(to)}`);
    const keys = new Set();
    while (route.length) {
        advance(p, keys, route, 3.91, plan.walkable);
        assert.ok(plan.walkable(p.x, p.y), JSON.stringify({ layoutId: plan.layoutId, from, to, p }));
    }
    assert.deepEqual(p, to);
}

test('club-solo-v1 매니페스트 SHA-256과 2~12 전 정원 좌석·스폰·경로·접근 거리가 일치한다', () => {
    const raw = fs.readFileSync(manifestPath);
    const actualHash = crypto.createHash('sha256').update(raw).digest('hex');
    assert.equal(actualHash, PINNED_SHA256);

    const ids = listClubLayoutIds();
    assert.equal(ids.length, 11);
    for (let cap = 2; cap <= 12; cap++) {
        const layoutId = `club-solo-v1-${cap}`;
        assert.ok(ids.includes(layoutId));
        const plan = getRoomPlan(layoutId);
        assert.equal(plan.kind, 'club');
        assert.equal(plan.capacity, cap);
        assert.equal(plan.desks.length, cap);
        assert.ok(plan.walkable(plan.studySpawn.x, plan.studySpawn.y));
        assert.ok(plan.walkable(plan.loungeSpawn.x, plan.loungeSpawn.y));
        walkPlan(plan, plan.studySpawn, plan.loungeSpawn);
        for (const [idx, seat] of plan.desks.entries()) {
            assert.equal(seat.id, idx + 1);
            assert.equal(plan.walkable(seat.deskX, seat.deskY), false);
            assert.equal(plan.walkable(seat.x, seat.y), true);
            assert.equal(withinSeat({ x: seat.deskX, y: seat.deskY }, seat, plan.sitRange), true);
            assert.equal(nearestSeat(seat, 47, () => true, plan.desks)?.id, seat.id);
            walkPlan(plan, plan.studySpawn, { x: seat.x, y: seat.y });
            walkPlan(plan, plan.loungeSpawn, { x: seat.x, y: seat.y });
        }
    }

    assert.equal(PUBLIC_LAYOUT_ID, 'school-public-v1');
    const publicPlan = getRoomPlan('school-public-v1');
    assert.equal(publicPlan.layoutId, 'school-public-v1');
    assert.equal(publicPlan.kind, 'public');
    assert.equal(publicPlan.capacity, 40);
    assert.equal(publicPlan.desks.length, 40);
    assert.equal(getRoomPlan(undefined), publicPlan);
    assert.equal(getRoomPlan(null), publicPlan);
    assert.throws(() => getRoomPlan('public-hall-40-v1'), /지원하지 않는 방 배치/);
    assert.throws(() => getRoomPlan('unknown-layout-v99'), /지원하지 않는 방 배치/);
});

test('공개방 BE 계약 layoutId(school-public-v1)로 입장·정규화·배치 로드가 회귀 없이 동작한다', async t => {
    const publicJoin = {
        roomId: 'pub-1',
        userId: 'g1',
        message: 'OK',
        name: '열린 자습실',
        roomKind: 'PUBLIC',
        layoutId: 'school-public-v1',
        maxParticipants: 40
    };
    const normalized = normalizeRoomMeta({ roomId: 'pub-1', roomName: '열린 자습실', roomMaximumPersonCnt: 40 }, publicJoin);
    assert.equal(normalized.layoutId, 'school-public-v1');
    assert.equal(normalized.roomKind, 'PUBLIC');
    assert.equal(isFriendRoomMeta(normalized), false);
    assert.equal(getRoomPlan(normalized.layoutId).desks.length, 40);

    const publicConn = mockConnection(t, { joinResponse: publicJoin });
    const session = await connectRoomSession({
        roomId: 'pub-1',
        userId: 'g1',
        baseRoom: { roomId: 'pub-1', roomName: '열린 자습실', roomMaximumPersonCnt: 40 },
        createConnection: () => publicConn.connection
    });
    assert.equal(session.room.layoutId, 'school-public-v1');
    assert.equal(session.room.roomKind, 'PUBLIC');
    assert.equal(isFriendRoomMeta(session.room), false);
    assert.equal(getRoomPlan(session.room.layoutId).kind, 'public');
    assert.equal(getRoomPlan(session.room.layoutId).desks.length, 40);
});

test('친구 방 2석·12석 모바일·가로·데스크톱 화면에서 좌표 변환이 정확하다', () => {
    for (const layoutId of ['club-solo-v1-2', 'club-solo-v1-12']) {
        const plan = getRoomPlan(layoutId);
        for (const [width, height] of [[390, 844], [844, 390], [1366, 840]]) {
            for (const point of [plan.loungeSpawn, plan.studySpawn, plan.desks[0], plan.desks.at(-1)]) {
                const view = camera(point, width, height, 1.5, false, plan);
                const sx = view.left + point.x * view.scale;
                const sy = view.top + point.y * view.scale;
                const tap = floorPoint(view, sx, sy);
                assert.ok(Math.hypot(point.x - tap.x, point.y - tap.y) < 0.001);
            }
        }
    }
});

test('친구 방 생성·미리보기·초대 재복사 HTTP 계약과 검증 규칙을 지킨다', async t => {
    assert.throws(() => validateFriendRoomInput({ name: '   ', maxParticipants: 4, durationHours: 4 }), /1~40자/);
    assert.throws(() => validateFriendRoomInput({ name: 'a'.repeat(41), maxParticipants: 4, durationHours: 4 }), /1~40자/);
    assert.throws(() => validateFriendRoomInput({ name: '스터디', maxParticipants: 1, durationHours: 4 }), /2명에서 12명/);
    assert.throws(() => validateFriendRoomInput({ name: '스터디', maxParticipants: 13, durationHours: 4 }), /2명에서 12명/);
    assert.throws(() => validateFriendRoomInput({ name: '스터디', maxParticipants: 4, durationHours: 5 }), /4, 6, 8시간/);
    assert.deepEqual(validateFriendRoomInput({ name: '  중간고사 방  ', maxParticipants: 6 }), {
        name: '중간고사 방',
        maxParticipants: 6,
        durationHours: 4
    });

    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        requests.push({ url, options });
        if (url.endsWith('/guest/rooms')) {
            return Response.json({
                isSuccess: true,
                data: {
                    roomId: 'fr-1',
                    name: '중간고사 방',
                    maxParticipants: 6,
                    layoutId: 'club-solo-v1-6',
                    durationHours: 6,
                    meetingEndsAt: '2026-12-30T20:00:00Z',
                    inviteToken: 'secret-token-value'
                }
            });
        }
        if (url.endsWith('/guest/rooms/invite/preview')) {
            const body = JSON.parse(options.body);
            if (body.inviteToken === 'bad-token') {
                return Response.json({ isSuccess: false, code: 'INVALID_INVITE' }, { status: 404 });
            }
            return Response.json({
                isSuccess: true,
                data: { roomId: 'fr-1', name: '중간고사 방', maxParticipants: 6, layoutId: 'club-solo-v1-6' }
            });
        }
        if (url.endsWith('/guest/rooms/fr-1/invite/copy')) {
            return Response.json({ isSuccess: true, data: { inviteToken: 'secret-token-value' } });
        }
        return new Response(null, { status: 404 });
    });

    const signal = new AbortController().signal;
    const created = await createFriendRoom(signal, { name: '중간고사 방', maxParticipants: 6, durationHours: 6 }, {
        idempotencyKey: 'idem-123'
    });
    assert.equal(created.roomId, 'fr-1');
    assert.equal(requests[0].options.method, 'POST');
    assert.equal(requests[0].options.credentials, 'include');
    assert.equal(requests[0].options.cache, 'no-store');
    assert.equal(requests[0].options.headers['X-ON-Guest'], '1');
    assert.equal(requests[0].options.headers['Idempotency-Key'], 'idem-123');

    const preview = await previewFriendInvite(signal, 'secret-token-value');
    assert.equal(preview.roomId, 'fr-1');
    assert.equal(requests[1].options.method, 'POST');
    assert.equal(requests[1].options.credentials, 'omit');
    assert.equal(requests[1].options.cache, 'no-store');
    assert.equal(requests[1].url.includes('secret-token-value'), false);

    await assert.rejects(previewFriendInvite(signal, 'bad-token'), err => {
        assert.equal(err.code, 'INVALID_INVITE');
        assert.equal(err.message.includes('bad-token'), false);
        return true;
    });

    const copied = await copyFriendInvite(signal, 'fr-1');
    assert.equal(copied.inviteToken, 'secret-token-value');
    assert.equal(requests[3].options.headers['X-ON-Guest'], '1');
    assert.equal(requests[3].options.credentials, 'include');
});

test('초대 링크는 해시 프래그먼트만 사용하고 복구 코드를 포함하지 않는다', () => {
    const url = buildInviteUrl('https://on.local/', 'abc+123/xyz=');
    assert.equal(url, 'https://on.local/invite#t=abc%2B123%2Fxyz%3D');
    assert.equal(url.includes('?'), false);
    assert.equal(url.includes('recovery'), false);
    assert.equal(parseInviteInput(url), 'abc+123/xyz=');
    assert.equal(parseInviteInput('#t=hello-world'), 'hello-world');
    assert.equal(parseInviteInput('https://on.local/invite?t=query-only'), '');
    assert.equal(parseInviteInput(''), '');
});

function mockConnection(t, {
    joinResponse,
    failConnect = false,
    omitJoinResponse = false,
    failPosSync = false,
    failStudySync = false,
    onJoinPublished = null,
    deferPosSync = false
} = {}) {
    const events = [];
    const handlers = new Map();
    let clientRef = null;
    let releasePosSync = null;
    const createClient = config => {
        clientRef = {
            config,
            connected: false,
            activate() {
                if (failConnect) {
                    this.onWebSocketError();
                    return;
                }
                this.connected = true;
                this.onConnect();
            },
            deactivate() {
                this.connected = false;
                events.push('close');
            },
            subscribe(topic, callback) {
                events.push({ type: 'sub', topic });
                handlers.set(topic, callback);
                return { unsubscribe: () => handlers.delete(topic) };
            },
            publish(frame) {
                events.push({ type: 'pub', destination: frame.destination, body: JSON.parse(frame.body) });
                if (frame.destination.endsWith('/join')) {
                    onJoinPublished?.();
                    if (joinResponse && !omitJoinResponse) {
                        queueMicrotask(() => handlers.get('/user/queue/join')?.({ body: JSON.stringify(joinResponse) }));
                    }
                }
                if (frame.destination.endsWith('/sync')) {
                    const roomId = frame.destination.split('/')[3];
                    const sendSnapshot = () => {
                        if (failPosSync) {
                            handlers.get('/user/queue/pos-snapshot')?.({
                                body: JSON.stringify({ roomId, positions: [] })
                            });
                            return;
                        }
                        handlers.get('/user/queue/pos-snapshot')?.({
                            body: JSON.stringify({
                                roomId,
                                positions: [{ userId: 'g1', x: 1448, y: 533, direction: 'down', seq: 1, version: 1 }]
                            })
                        });
                    };
                    if (deferPosSync) releasePosSync = sendSnapshot;
                    else queueMicrotask(sendSnapshot);
                }
                if (frame.destination.endsWith('/study')) {
                    const roomId = frame.destination.split('/')[3];
                    const body = JSON.parse(frame.body);
                    queueMicrotask(() => handlers.get('/user/queue/study')?.({
                        body: JSON.stringify(failStudySync ? {
                            roomId,
                            version: 1,
                            serverNow: 1000,
                            code: 'NOT_MEMBER',
                            requestId: body.requestId
                        } : {
                            roomId,
                            version: 1,
                            serverNow: 1000,
                            code: 'OK',
                            requestId: body.requestId,
                            me: { userId: 'g1', state: 'FREE', seatId: null, todayMs: 0, roomMs: 0 },
                            seats: []
                        })
                    }));
                }
            }
        };
        return clientRef;
    };
    const connection = new StompConnectionManager({ guest: true, createClient });
    t.after(() => connection.detach());
    return {
        connection,
        events,
        handlers,
        emitTopic(topic, payload) {
            handlers.get(topic)?.({ body: JSON.stringify(payload) });
        },
        dropSocket() {
            clientRef?.onWebSocketClose?.();
        },
        releaseSync() {
            releasePosSync?.();
            releasePosSync = null;
        }
    };
}

test('친구 방 STOMP JOIN은 inviteToken을 전달하고 INVALID_INVITE 거절 시 구독·퇴장을 보내지 않는다', async t => {
    const okMeta = {
        roomId: 'fr-2',
        userId: 'g1',
        message: 'OK',
        name: '우리 방',
        roomKind: 'FRIEND',
        layoutId: 'club-solo-v1-4',
        maxParticipants: 4,
        meetingEndsAt: '2026-12-30T22:00:00Z'
    };
    const { connection, events } = mockConnection(t, { joinResponse: okMeta });
    await connection.connect();
    const res = await connection.joinRoom('fr-2', 'g1', { inviteToken: 'tok-999' });
    assert.equal(res.layoutId, 'club-solo-v1-4');
    assert.deepEqual(events.find(e => e.type === 'pub').body, { inviteToken: 'tok-999' });
    const normalized = normalizeRoomMeta({}, res);
    assert.equal(isFriendRoomMeta(normalized), true);
    assert.equal(normalized.roomMaximumPersonCnt, 4);

    const rejected = mockConnection(t, {
        joinResponse: { roomId: 'fr-3', userId: 'g1', message: 'INVALID_INVITE' }
    });
    await rejected.connection.connect();
    await assert.rejects(rejected.connection.joinRoom('fr-3', 'g1', { inviteToken: 'expired' }), { code: 'INVALID_INVITE' });
    assert.equal(rejected.connection.roomId, null);
    assert.equal(rejected.events.some(e => e.destination?.endsWith('/leave')), false);
});

test('방 전환 최종 입장이 실패해도 기존 방 연결·좌석·구독은 파괴되지 않고 성공 시에만 이전 연결을 분리한다', async t => {
    const current = mockConnection(t, {
        joinResponse: { roomId: 'room-a', userId: 'g1', message: 'OK' }
    });
    await current.connection.connect();
    await current.connection.joinRoom('room-a', 'g1');
    assert.equal(current.connection.isStompConnected(), true);
    assert.equal(current.connection.roomId, 'room-a');

    // 실패 케이스: FULL, INVALID_INVITE, 연결 장애 모두 기존 방 유지
    for (const opts of [
        { joinResponse: { roomId: 'room-b', userId: 'g1', message: 'FULL' } },
        { joinResponse: { roomId: 'room-b', userId: 'g1', message: 'INVALID_INVITE' } },
        { failConnect: true }
    ]) {
        const candidate = mockConnection(t, opts);
        await assert.rejects(switchRoomSession({
            current: { connection: current.connection },
            roomId: 'room-b',
            userId: 'g1',
            inviteToken: 'tok-b',
            createConnection: () => candidate.connection
        }));
        assert.equal(current.connection.isStompConnected(), true);
        assert.equal(current.connection.roomId, 'room-a');
        assert.equal(current.events.some(e => e.destination?.endsWith('/leave')), false);
    }

    // 성공 케이스: 새 방 JOIN + SYNC 완료 후에만 이전 연결을 LEAVE 없이 detach
    const winner = mockConnection(t, {
        joinResponse: {
            roomId: 'room-b',
            userId: 'g1',
            message: 'OK',
            name: '새 친구 방',
            roomKind: 'FRIEND',
            layoutId: 'club-solo-v1-2',
            maxParticipants: 2
        }
    });
    const switched = await switchRoomSession({
        current: { connection: current.connection },
        roomId: 'room-b',
        userId: 'g1',
        inviteToken: 'tok-b',
        createConnection: () => winner.connection
    });
    assert.equal(switched.room.roomId, 'room-b');
    assert.equal(switched.room.layoutId, 'club-solo-v1-2');
    assert.equal(current.connection.isStompConnected(), false);
    assert.equal(current.events.some(e => e.destination?.endsWith('/leave')), false);
    assert.equal(winner.connection.isStompConnected(), true);
});

test('방 전환 경계 오류(CLOSED_OR_NOT_FOUND·ERROR·JOIN 타임아웃·SYNC 실패·AbortSignal)에도 기존 방을 보존하고 LEAVE를 보내지 않는다', async t => {
    const current = mockConnection(t, {
        joinResponse: { roomId: 'room-a', userId: 'g1', message: 'OK' }
    });
    await current.connection.connect();
    await current.connection.joinRoom('room-a', 'g1');

    // CLOSED_OR_NOT_FOUND, ERROR(DB/Redis 장애), positions.sync 실패, study.send('SYNC') 실패
    for (const opts of [
        { joinResponse: { roomId: 'room-b', userId: 'g1', message: 'CLOSED_OR_NOT_FOUND' } },
        { joinResponse: { roomId: 'room-b', userId: 'g1', message: 'ERROR' } },
        { joinResponse: { roomId: 'room-b', userId: 'g1', message: 'OK' }, failPosSync: true },
        { joinResponse: { roomId: 'room-b', userId: 'g1', message: 'OK' }, failStudySync: true }
    ]) {
        const candidate = mockConnection(t, opts);
        await assert.rejects(switchRoomSession({
            current: { connection: current.connection },
            roomId: 'room-b',
            userId: 'g1',
            inviteToken: 'tok-b',
            createConnection: () => candidate.connection
        }));
        assert.equal(current.connection.isStompConnected(), true);
        assert.equal(current.connection.roomId, 'room-a');
        assert.equal(current.events.some(e => e.destination?.endsWith('/leave')), false);
        assert.equal(candidate.connection.isStompConnected(), false);
        assert.equal(candidate.events.some(e => e.destination?.endsWith('/leave')), false);
    }

    // AbortSignal 취소 시 펜딩 소켓을 LEAVE 없이 정리하고 기존 방 유지
    const abortCtrl = new AbortController();
    const abortedCandidate = mockConnection(t, {
        joinResponse: { roomId: 'room-b', userId: 'g1', message: 'OK' },
        deferPosSync: true,
        onJoinPublished: () => queueMicrotask(() => abortCtrl.abort())
    });
    await assert.rejects(switchRoomSession({
        current: { connection: current.connection },
        roomId: 'room-b',
        userId: 'g1',
        inviteToken: 'tok-b',
        signal: abortCtrl.signal,
        createConnection: () => abortedCandidate.connection
    }));
    assert.equal(current.connection.isStompConnected(), true);
    assert.equal(current.events.some(e => e.destination?.endsWith('/leave')), false);
    assert.equal(abortedCandidate.connection.isStompConnected(), false);
    assert.equal(abortedCandidate.events.some(e => e.destination?.endsWith('/leave')), false);

    // JOIN 응답 유실·타임아웃 시 기존 방 유지
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const timedOut = mockConnection(t, {
        omitJoinResponse: true,
        onJoinPublished: () => queueMicrotask(() => t.mock.timers.tick(10000))
    });
    await assert.rejects(switchRoomSession({
        current: { connection: current.connection },
        roomId: 'room-b',
        userId: 'g1',
        inviteToken: 'tok-b',
        createConnection: () => timedOut.connection
    }), /입장 응답이 늦어지고 있어요/);
    t.mock.timers.reset();
    assert.equal(current.connection.isStompConnected(), true);
    assert.equal(current.events.some(e => e.destination?.endsWith('/leave')), false);
    assert.equal(timedOut.connection.isStompConnected(), false);
});

test('방 전환 중 구연결 TOPIC_LEAVE·onClose가 와도 신연결을 보존하고, 전환 취소·이탈 시 상태·URL을 바꾸지 않는다', async t => {
    const commits = [];
    const errors = [];
    const lifecycle = new AbortController();
    const controller = createRoomSessionController({
        signal: lifecycle.signal,
        onCommit: committed => commits.push(committed.room.roomId),
        onError: err => errors.push(err)
    });

    const roomA = mockConnection(t, {
        joinResponse: { roomId: 'room-a', userId: 'g1', message: 'OK', name: '방 A', layoutId: 'club-solo-v1-2', maxParticipants: 2 }
    });
    const sessionA = await connectRoomSession({
        roomId: 'room-a',
        userId: 'g1',
        createConnection: () => roomA.connection,
        onClose: (err, conn) => controller.handleConnectionError(conn, err),
        onExpired: (err, conn) => controller.handleConnectionError(conn, err)
    });
    controller.setSession({ ...sessionA, guest: { guestId: 'g1' } });

    // (1) roomB JOIN 승인 직후 roomB SYNC 완료 전에 roomA가 TOPIC_LEAVE + 소켓 종료를 받아도 roomB가 정상 커밋된다.
    const roomB = mockConnection(t, {
        joinResponse: { roomId: 'room-b', userId: 'g1', message: 'OK', name: '방 B', layoutId: 'club-solo-v1-4', maxParticipants: 4 },
        deferPosSync: true
    });
    const switchPromise = controller.switchRoom({
        roomId: 'room-b',
        inviteToken: 'tok-b',
        createConnection: () => roomB.connection
    });
    // roomB가 SYNC 대기 중일 때 구연결(roomA)에 TOPIC_LEAVE 및 소켓 단절 발생
    await new Promise(resolve => setTimeout(resolve, 0));
    roomA.emitTopic('/topic/room/room-a/leave', { roomId: 'room-a', userId: 'g1', version: 2 });
    roomA.dropSocket();
    roomB.releaseSync();

    const switchedRoom = await switchPromise;
    assert.equal(switchedRoom.roomId, 'room-b');
    assert.deepEqual(commits, ['room-b']);
    assert.equal(errors.length, 0);
    assert.equal(controller.getSession().room.roomId, 'room-b');
    assert.equal(roomB.connection.isStompConnected(), true);
    assert.equal(roomA.connection.isStompConnected(), false);

    // (2) 전환 중 다이얼로그 닫기(callerSignal abort) 시 펜딩 소켓은 LEAVE 없이 종료되고 상태·URL(onCommit)을 바꾸지 않는다.
    const dialogAbort = new AbortController();
    const roomC = mockConnection(t, {
        joinResponse: { roomId: 'room-c', userId: 'g1', message: 'OK', name: '방 C', layoutId: 'club-solo-v1-6', maxParticipants: 6 },
        deferPosSync: true
    });
    const cancelledSwitch = controller.switchRoom({
        roomId: 'room-c',
        inviteToken: 'tok-c',
        signal: dialogAbort.signal,
        createConnection: () => roomC.connection
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    dialogAbort.abort();
    await assert.rejects(cancelledSwitch);
    assert.deepEqual(commits, ['room-b']);
    assert.equal(errors.length, 0);
    assert.equal(controller.getSession().room.roomId, 'room-b');
    assert.equal(roomB.connection.isStompConnected(), true);
    assert.equal(roomC.connection.isStompConnected(), false);
    assert.equal(roomC.events.some(e => e.destination?.endsWith('/leave')), false);

    // (3) 전환 중 구연결이 끊기고 신연결 SYNC까지 실패하면 죽은 방에 고착되지 않고 오류를 전달한다.
    const roomD = mockConnection(t, {
        joinResponse: { roomId: 'room-d', userId: 'g1', message: 'OK', name: '방 D', layoutId: 'club-solo-v1-2', maxParticipants: 2 },
        failPosSync: true,
        deferPosSync: true
    });
    const dualFail = controller.switchRoom({
        roomId: 'room-d',
        inviteToken: 'tok-d',
        createConnection: () => roomD.connection
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    roomB.dropSocket();
    roomD.releaseSync();
    await assert.rejects(dualFail);
    assert.equal(errors.length, 1);
    assert.equal(controller.getSession(), null);
    assert.equal(roomD.connection.isStompConnected(), false);
});

test('인계 세션 단절 거부·미소비 정리·초대 경로 해시 제거 전환 및 sessionStorage 토큰 미저장을 검증한다', async t => {
    t.after(() => clearActiveRoomTransfer());

    // (1) InviteEntry -> /plaza/[roomId] 전환 시 /invite로 해시 먼저 제거 후 router.replace 호출
    const calls = [];
    navigateFromInvite(
        { replace: path => calls.push(['router.replace', path]) },
        '/plaza/fr-1',
        { replaceState: (_s, _t, url) => calls.push(['history.replaceState', url]) }
    );
    assert.deepEqual(calls, [
        ['history.replaceState', '/invite'],
        ['router.replace', '/plaza/fr-1']
    ]);

    // (2) 이미 단절된 세션은 activeTransfer 등록을 거부하고 정리한다.
    const dead = mockConnection(t, { joinResponse: { roomId: 'fr-dead', userId: 'g1', message: 'OK' } });
    assert.equal(setActiveRoomTransfer({ room: { roomId: 'fr-dead' }, connection: dead.connection }), false);
    assert.equal(consumeActiveRoomTransfer('fr-dead'), null);

    // (3) 인계 대기 중 소켓이 끊어지면 consumeActiveRoomTransfer가 null을 반환해 죽은 연결 마운트를 막는다.
    const dropped = mockConnection(t, { joinResponse: { roomId: 'fr-drop', userId: 'g1', message: 'OK' } });
    const sessionDrop = await connectRoomSession({
        roomId: 'fr-drop',
        userId: 'g1',
        createConnection: () => dropped.connection
    });
    assert.equal(setActiveRoomTransfer({ guest: { guestId: 'g1' }, ...sessionDrop }), true);
    dropped.dropSocket();
    assert.equal(consumeActiveRoomTransfer('fr-drop'), null);
    assert.equal(dropped.connection.isStompConnected(), false);

    // (4) 미소비 activeTransfer는 TTL 만료 시 LEAVE 없이 자동 정리된다.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const unused = mockConnection(t, { joinResponse: { roomId: 'fr-ttl', userId: 'g1', message: 'OK' } });
    const sessionTtl = await connectRoomSession({
        roomId: 'fr-ttl',
        userId: 'g1',
        createConnection: () => unused.connection
    });
    assert.equal(setActiveRoomTransfer({ guest: { guestId: 'g1' }, ...sessionTtl }, { ttlMs: 100 }), true);
    t.mock.timers.tick(100);
    t.mock.timers.reset();
    assert.equal(unused.connection.isStompConnected(), false);
    assert.equal(unused.events.some(e => e.destination?.endsWith('/leave')), false);
    assert.equal(consumeActiveRoomTransfer('fr-ttl'), null);

    // (5) friendRoomMemory는 초대 토큰을 sessionStorage에 절대 저장하지 않는다.
    const storage = new Map();
    const prevStorage = globalThis.sessionStorage;
    globalThis.sessionStorage = {
        getItem: key => storage.has(key) ? storage.get(key) : null,
        setItem: (key, val) => storage.set(key, String(val)),
        removeItem: key => storage.delete(key)
    };
    t.after(() => {
        if (prevStorage === undefined) delete globalThis.sessionStorage;
        else globalThis.sessionStorage = prevStorage;
    });

    setPendingEntry('fr-mem', { inviteToken: 'super-secret-invite-token', room: { roomId: 'fr-mem' } });
    saveLastRoomId('fr-mem');
    assert.equal(getLastRoomId(), 'fr-mem');
    assert.equal([...storage.values()].some(v => v.includes('super-secret-invite-token')), false);
    assert.equal([...storage.keys()].every(k => k === 'on-last-room-id'), true);
    assert.equal(consumePendingEntry('fr-mem').inviteToken, 'super-secret-invite-token');
    assert.equal(consumePendingEntry('fr-mem'), null);
    clearLastRoomId();
    assert.equal(getLastRoomId(), '');
});

test('createFriendRoom·copyFriendInvite는 403 FORBIDDEN·FEATURE_DISABLED·5xx·401 오류를 안전하게 처리하고 친구 방 KEEP 프롬프트를 차단한다', async t => {
    const scenarios = [
        { status: 403, body: { isSuccess: false, code: 'FORBIDDEN' }, expectedStatus: 403, expectedCode: 'FORBIDDEN', match: /권한/ },
        { status: 403, body: { isSuccess: false, code: 'FEATURE_DISABLED' }, expectedStatus: 403, expectedCode: 'FEATURE_DISABLED', match: /사용할 수 없는 환경/ },
        { status: 503, body: { isSuccess: false, code: 'DB_ERROR' }, expectedStatus: 503, expectedCode: 'DB_ERROR', match: /서버에 연결할 수 없어요/ },
        { status: 401, body: { isSuccess: false }, expectedStatus: 401, expectedCode: undefined, match: /이용 시간이 끝났어요/ }
    ];

    let index = 0;
    t.mock.method(globalThis, 'fetch', async () => {
        const current = scenarios[index];
        return Response.json(current.body, { status: current.status });
    });

    const signal = new AbortController().signal;
    for (index = 0; index < scenarios.length; index++) {
        const s = scenarios[index];
        await assert.rejects(
            createFriendRoom(signal, { name: '테스트 방', maxParticipants: 4, durationHours: 4 }),
            err => err.status === s.expectedStatus && err.code === s.expectedCode && s.match.test(err.message)
        );
        await assert.rejects(
            copyFriendInvite(signal, 'fr-1'),
            err => err.status === s.expectedStatus && err.code === s.expectedCode && s.match.test(err.message)
        );
    }

    // 친구 방 StudyPanel은 공용방 전용 만석 KEEP 확인 프롬프트를 표시하지 않는다.
    const meWithConfirm = { userId: 'g1', state: 'PAUSED', confirmUntil: 123456 };
    assert.equal(shouldPromptSeatKeep(meWithConfirm, false), true);
    assert.equal(shouldPromptSeatKeep(meWithConfirm, true), false);
    assert.equal(shouldPromptSeatKeep({ userId: 'g1', state: 'PAUSED', confirmUntil: null }, false), false);
});

test('방 전환 타임아웃·지연 JOIN 응답·서버 TIMEOUT/CANCELLED 시 기존 방·좌석·시계를 보존한다', async t => {
    assert.equal(DEFAULT_SWITCH_TIMEOUT_MS, 12000);
    const storage = new Map();
    const prevStorage = globalThis.sessionStorage;
    globalThis.sessionStorage = {
        getItem: key => storage.has(key) ? storage.get(key) : null,
        setItem: (key, val) => storage.set(key, String(val)),
        removeItem: key => storage.delete(key)
    };
    t.after(() => {
        if (prevStorage === undefined) delete globalThis.sessionStorage;
        else globalThis.sessionStorage = prevStorage;
    });

    const commits = [];
    const errors = [];
    const lifecycle = new AbortController();
    const controller = createRoomSessionController({
        signal: lifecycle.signal,
        onCommit: committed => commits.push(committed.room.roomId),
        onError: err => errors.push(err)
    });

    const roomA = mockConnection(t, {
        joinResponse: { roomId: 'room-a', userId: 'g1', message: 'OK', name: '방 A', layoutId: 'club-solo-v1-4', maxParticipants: 4 }
    });
    const sessionA = await connectRoomSession({
        roomId: 'room-a',
        userId: 'g1',
        createConnection: () => roomA.connection,
        onClose: (err, conn) => controller.handleConnectionError(conn, err),
        onExpired: (err, conn) => controller.handleConnectionError(conn, err)
    });
    // 기존 방 착석 상태와 로컬 공부 타이머 설정
    roomA.emitTopic('/topic/room/room-a/study', {
        roomId: 'room-a',
        version: 2,
        serverNow: 2000,
        seats: [{ seatId: 3, userId: 'g1', state: 'FOCUS' }]
    });
    roomA.emitTopic('/user/queue/study', {
        roomId: 'room-a',
        version: 2,
        serverNow: 2000,
        code: 'OK',
        me: { userId: 'g1', state: 'FOCUS', seatId: 3, todayMs: 60000, roomMs: 60000 },
        seats: [{ seatId: 3, userId: 'g1', state: 'FOCUS' }]
    });
    const timerAKey = studyTimerKey('room-a', 'g1');
    const timerBKey = studyTimerKey('room-b', 'g1');
    globalThis.sessionStorage.setItem(timerAKey, JSON.stringify({ minutes: 25, end: 1560000 }));
    globalThis.sessionStorage.setItem(timerBKey, JSON.stringify({ minutes: 25, end: 1500000 }));
    controller.setSession({ ...sessionA, guest: { guestId: 'g1' } });

    // (1) Redis 지연으로 전체 전환 기한(timeoutMs) 초과 후 늦게 도착한 QUEUE_JOIN OK는 무시되고 기존 방·좌석·시계가 유지된다.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const delayed = mockConnection(t, { omitJoinResponse: true });
    let lateJoinCallback = null;
    const origSubscribe = delayed.connection.subscribe.bind(delayed.connection);
    delayed.connection.subscribe = (topic, handler) => {
        if (topic === '/user/queue/join') lateJoinCallback = handler;
        return origSubscribe(topic, handler);
    };
    const pendingSwitch = controller.switchRoom({
        roomId: 'room-b',
        inviteToken: 'tok-b',
        timeoutMs: 3000,
        createConnection: () => delayed.connection
    });
    await Promise.resolve();
    await Promise.resolve();
    t.mock.timers.tick(3000);
    await assert.rejects(pendingSwitch, err => err.code === 'TIMEOUT' && /현재 방과 자리·시계는 유지/.test(err.message));
    t.mock.timers.reset();

    // 타임아웃 직후 BE에서 지연된 JOIN OK가 도착해도 무시되어야 한다.
    lateJoinCallback?.({ roomId: 'room-b', userId: 'g1', message: 'OK', name: '방 B', layoutId: 'club-solo-v1-2', maxParticipants: 2 });
    assert.equal(commits.length, 0);
    assert.equal(errors.length, 0);
    assert.equal(controller.getSession().room.roomId, 'room-a');
    assert.equal(roomA.connection.isStompConnected(), true);
    assert.equal(roomA.events.some(e => e.destination?.endsWith('/leave')), false);
    assert.equal(delayed.connection.isStompConnected(), false);
    assert.equal(delayed.events.some(e => e.destination?.endsWith('/leave')), false);
    assert.equal(sessionA.study.snapshot().me.state, 'FOCUS');
    assert.equal(sessionA.study.snapshot().me.seatId, 3);
    assert.equal(sessionA.study.snapshot().me.roomMs, 60000);
    assert.ok(globalThis.sessionStorage.getItem(timerAKey));
    assert.ok(globalThis.sessionStorage.getItem(timerBKey));

    // (2) 서버가 TIMEOUT·CANCELLED 코드를 반환해도 기존 방·좌석·시계는 유지된다.
    for (const code of ['TIMEOUT', 'CANCELLED']) {
        const rejected = mockConnection(t, {
            joinResponse: { roomId: 'room-b', userId: 'g1', message: code }
        });
        await assert.rejects(
            controller.switchRoom({
                roomId: 'room-b',
                inviteToken: 'tok-b',
                createConnection: () => rejected.connection
            }),
            err => err.code === code
        );
        assert.equal(roomA.connection.isStompConnected(), true);
        assert.equal(rejected.connection.isStompConnected(), false);
        assert.equal(rejected.events.some(e => e.destination?.endsWith('/leave')), false);
        assert.equal(sessionA.study.snapshot().me.seatId, 3);
        assert.ok(globalThis.sessionStorage.getItem(timerAKey));
    }

    // (3) 전환 도중 SYNC 지연 상태에서 외부 취소 후에도 기존 방에서 정상적으로 공부 상태 동기화가 계속된다.
    const cancelCtrl = new AbortController();
    const slowSync = mockConnection(t, {
        joinResponse: { roomId: 'room-b', userId: 'g1', message: 'OK', name: '방 B', layoutId: 'club-solo-v1-2', maxParticipants: 2 },
        deferPosSync: true
    });
    const switchPromise = controller.switchRoom({
        roomId: 'room-b',
        inviteToken: 'tok-b',
        signal: cancelCtrl.signal,
        createConnection: () => slowSync.connection
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    cancelCtrl.abort();
    await assert.rejects(switchPromise);
    slowSync.releaseSync();
    assert.equal(roomA.connection.isStompConnected(), true);
    assert.equal(slowSync.connection.isStompConnected(), false);
    assert.ok(globalThis.sessionStorage.getItem(timerAKey));
    assert.ok(globalThis.sessionStorage.getItem(timerBKey));
    assert.equal(errors.length, 0);
});
