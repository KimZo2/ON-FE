import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import {
    evaluateMeetingClock,
    EXTEND_WINDOW_MS,
    FIVE_MINUTE_WARNING_MS,
    formatRemainingDuration,
    reconcileMeetingState,
    resolveEndedReentryError
} from '../services/connection/friendMeeting.js';
import {
    copyFriendInvite,
    createFriendRoom,
    extendFriendMeeting,
    getGuest,
    previewFriendInvite
} from '../apis/client/guestService.js';
import { StompConnectionManager } from '../services/connection/StompConnectionManager.js';
import {
    connectRoomSession,
    createRoomSessionController,
    normalizeRoomMeta
} from '../services/connection/friendRoom.js';
import {
    clearActiveRoomTransfer,
    consumeActiveRoomTransfer,
    setActiveRoomTransfer
} from '../services/connection/friendRoomMemory.js';

function mockConnection(t, { joinResponse } = {}) {
    const events = [];
    const handlers = new Map();
    const createClient = config => ({
        config,
        connected: false,
        activate() {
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
            if (frame.destination.endsWith('/join') && joinResponse) {
                queueMicrotask(() => handlers.get('/user/queue/join')?.({ body: JSON.stringify(joinResponse) }));
            }
            if (frame.destination.endsWith('/sync')) {
                const roomId = frame.destination.split('/')[3];
                queueMicrotask(() => handlers.get('/user/queue/pos-snapshot')?.({
                    body: JSON.stringify({
                        roomId,
                        positions: [{ userId: 'g1', x: 1448, y: 533, direction: 'down', seq: 1, version: 1 }]
                    })
                }));
            }
            if (frame.destination.endsWith('/study')) {
                const roomId = frame.destination.split('/')[3];
                const body = JSON.parse(frame.body);
                queueMicrotask(() => handlers.get('/user/queue/study')?.({
                    body: JSON.stringify({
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
    });
    const connection = new StompConnectionManager({ guest: true, createClient });
    t.after(() => connection.detach());
    return {
        connection,
        events,
        emitTopic(topic, payload) {
            handlers.get(topic)?.({ body: JSON.stringify(payload) });
        }
    };
}

test('서버 UTC 시각과 단조 시계 기준으로 30분 연장·5분 경고·종료·보관 만료 경계를 정확히 판정한다', () => {
    const endsAtMs = Date.parse('2026-12-31T14:00:00.000Z');
    const retainUntilMs = Date.parse('2027-01-30T14:00:00.000Z');
    const baseMeeting = {
        meetingId: 'm-1',
        meetingState: 'ACTIVE',
        meetingEndsAt: '2026-12-31T14:00:00.000Z',
        retainUntil: null,
        serverNow: '2026-12-31T10:00:00.000Z',
        serverClockReceivedAt: 1000
    };

    // 30분 1ms 전 -> 연장 불가
    const beforeExtend = evaluateMeetingClock(
        baseMeeting,
        1000 + (endsAtMs - Date.parse(baseMeeting.serverNow) - EXTEND_WINDOW_MS - 1)
    );
    assert.equal(beforeExtend.canExtend, false);
    assert.equal(beforeExtend.isFiveMinuteWarning, false);
    assert.equal(beforeExtend.isEnded, false);

    // 정확히 30분 전 -> 연장 가능, 5분 경고 아님
    const atExtend = evaluateMeetingClock(
        baseMeeting,
        1000 + (endsAtMs - Date.parse(baseMeeting.serverNow) - EXTEND_WINDOW_MS)
    );
    assert.equal(atExtend.canExtend, true);
    assert.equal(atExtend.isFiveMinuteWarning, false);
    assert.equal(atExtend.isEnded, false);
    assert.equal(formatRemainingDuration(atExtend.remainingMs), '30:00');

    // 5분 1ms 전 -> 5분 경고 아님
    const beforeWarn = evaluateMeetingClock(
        baseMeeting,
        1000 + (endsAtMs - Date.parse(baseMeeting.serverNow) - FIVE_MINUTE_WARNING_MS - 1)
    );
    assert.equal(beforeWarn.canExtend, true);
    assert.equal(beforeWarn.isFiveMinuteWarning, false);

    // 정확히 5분 전 -> 5분 경고 및 연장 가능
    const atWarn = evaluateMeetingClock(
        baseMeeting,
        1000 + (endsAtMs - Date.parse(baseMeeting.serverNow) - FIVE_MINUTE_WARNING_MS)
    );
    assert.equal(atWarn.canExtend, true);
    assert.equal(atWarn.isFiveMinuteWarning, true);
    assert.equal(formatRemainingDuration(atWarn.remainingMs), '05:00');

    // 종료 1ms 전 -> 연장 가능, 종료 아님, 00:01 표시
    const beforeEnd = evaluateMeetingClock(
        baseMeeting,
        1000 + (endsAtMs - Date.parse(baseMeeting.serverNow) - 1)
    );
    assert.equal(beforeEnd.canExtend, true);
    assert.equal(beforeEnd.isEnded, false);
    assert.equal(formatRemainingDuration(beforeEnd.remainingMs), '00:01');

    // now === meetingEndsAt -> 종료, 연장 불가
    const atEnd = evaluateMeetingClock(
        baseMeeting,
        1000 + (endsAtMs - Date.parse(baseMeeting.serverNow))
    );
    assert.equal(atEnd.isEnded, true);
    assert.equal(atEnd.canExtend, false);
    assert.equal(atEnd.isFiveMinuteWarning, false);
    assert.equal(formatRemainingDuration(atEnd.remainingMs), '00:00');

    // 보관 만료 경계: now === retainUntil - 1ms vs now === retainUntil
    const retained = {
        meetingId: 'm-1',
        meetingState: 'RETAINED',
        meetingEndsAt: null,
        retainUntil: '2027-01-30T14:00:00.000Z',
        serverNow: '2027-01-30T13:59:59.000Z',
        serverClockReceivedAt: 500
    };
    const justBeforeExpire = evaluateMeetingClock(retained, 500 + (retainUntilMs - Date.parse(retained.serverNow) - 1));
    assert.equal(justBeforeExpire.isEnded, true);
    assert.equal(justBeforeExpire.isRetentionExpired, false);

    const atExpire = evaluateMeetingClock(retained, 500 + (retainUntilMs - Date.parse(retained.serverNow)));
    assert.equal(atExpire.isRetentionExpired, true);
});

test('늦게 도착한 이전 모임·이전 종료 시각 이벤트는 최신 상태를 덮어쓰지 않는다', () => {
    const current = {
        roomId: 'fr-1',
        meetingId: 'm-2',
        meetingState: 'ACTIVE',
        meetingEndsAt: '2026-12-31T16:00:00.000Z',
        retainUntil: null,
        serverNow: '2026-12-31T13:40:00.000Z',
        serverClockReceivedAt: 2000
    };

    // 다른 방 이벤트 무시
    assert.equal(reconcileMeetingState(current, {
        type: 'EXTENDED',
        roomId: 'fr-other',
        meetingId: 'm-2',
        meetingEndsAt: '2026-12-31T18:00:00.000Z',
        serverNow: '2026-12-31T13:45:00.000Z'
    }, 3000), current);

    // 이전 모임(meetingId 불일치) EXTENDED / ENDED 무시
    assert.equal(reconcileMeetingState(current, {
        type: 'ENDED',
        roomId: 'fr-1',
        meetingId: 'm-1',
        endedAt: '2026-12-31T12:00:00.000Z',
        retainUntil: '2027-01-30T12:00:00.000Z',
        serverNow: '2026-12-31T13:45:00.000Z'
    }, 3000), current);

    // 이전 종료 시각 EXTENDED 무시
    assert.equal(reconcileMeetingState(current, {
        type: 'EXTENDED',
        roomId: 'fr-1',
        meetingId: 'm-2',
        previousEndsAt: '2026-12-31T12:00:00.000Z',
        meetingEndsAt: '2026-12-31T14:00:00.000Z',
        serverNow: '2026-12-31T13:45:00.000Z'
    }, 3000), current);

    // 이미 연장된 시각보다 이른 지연 ENDED 무시
    assert.equal(reconcileMeetingState(current, {
        type: 'ENDED',
        roomId: 'fr-1',
        meetingId: 'm-2',
        endedAt: '2026-12-31T14:00:00.000Z',
        retainUntil: '2027-01-30T14:00:00.000Z',
        serverNow: '2026-12-31T14:00:01.000Z'
    }, 3000), current);

    // 정상 EXTENDED 반영
    const extended = reconcileMeetingState(current, {
        type: 'EXTENDED',
        roomId: 'fr-1',
        meetingId: 'm-2',
        previousEndsAt: '2026-12-31T16:00:00.000Z',
        meetingEndsAt: '2026-12-31T18:00:00.000Z',
        serverNow: '2026-12-31T15:35:00.000Z'
    }, 4000);
    assert.equal(extended.meetingEndsAt, '2026-12-31T18:00:00.000Z');
    assert.equal(extended.serverClockReceivedAt, 4000);

    // 정상 ENDED 반영
    const ended = reconcileMeetingState(extended, {
        type: 'ENDED',
        roomId: 'fr-1',
        meetingId: 'm-2',
        endedAt: '2026-12-31T18:00:00.000Z',
        retainUntil: '2027-01-30T18:00:00.000Z',
        serverNow: '2026-12-31T18:00:02.000Z'
    }, 5000);
    assert.equal(ended.meetingState, 'RETAINED');
    assert.equal(ended.retainUntil, '2027-01-30T18:00:00.000Z');

    // 이미 ENDED 된 같은 모임에 뒤늦게 도착한 EXTENDED는 무시
    assert.equal(reconcileMeetingState(ended, {
        type: 'EXTENDED',
        roomId: 'fr-1',
        meetingId: 'm-2',
        meetingEndsAt: '2026-12-31T20:00:00.000Z',
        serverNow: '2026-12-31T18:00:05.000Z'
    }, 6000), ended);
});

test('보관 상태 미리보기 후 실제 입장으로 모임이 재시작되면 이전 retainUntil을 지우고 새 ACTIVE 메타를 반영한다', () => {
    const retainedPreview = {
        roomId: 'fr-1',
        name: '스터디방',
        roomKind: 'FRIEND',
        layoutId: 'club-solo-v1-4',
        maxParticipants: 4,
        durationHours: 6,
        meetingId: 'm-old',
        meetingState: 'RETAINED',
        meetingEndsAt: null,
        retainUntil: '2027-01-30T14:00:00.000Z',
        serverNow: '2027-01-02T10:00:00.000Z'
    };
    const restartedJoin = {
        roomId: 'fr-1',
        userId: 'g1',
        message: 'OK',
        name: '스터디방',
        roomKind: 'FRIEND',
        layoutId: 'club-solo-v1-4',
        maxParticipants: 4,
        durationHours: 6,
        meetingId: 'm-new',
        meetingState: 'ACTIVE',
        meetingEndsAt: '2027-01-02T16:00:00.000Z',
        retainUntil: null,
        serverNow: '2027-01-02T10:00:01.000Z'
    };
    const normalized = normalizeRoomMeta(retainedPreview, restartedJoin, 9000);
    assert.equal(normalized.meetingId, 'm-new');
    assert.equal(normalized.meetingState, 'ACTIVE');
    assert.equal(normalized.meetingEndsAt, '2027-01-02T16:00:00.000Z');
    assert.equal(normalized.retainUntil, null);
    assert.equal(normalized.durationHours, 6);
    assert.equal(normalized.serverClockReceivedAt, 9000);
});

test('POST /guest/rooms/{roomId}/meeting/extend 계약과 409/403/401 오류 처리를 검증한다', async t => {
    const signal = new AbortController().signal;
    await assert.rejects(
        extendFriendMeeting(signal, 'fr-1', { meetingId: '', expectedEndsAt: '2026-12-31T14:00:00Z' }),
        { code: 'INVALID_REQUEST' }
    );

    const requests = [];
    let nextResponse = null;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        requests.push({ url, options });
        return nextResponse();
    });

    // 성공 응답
    nextResponse = () => Response.json({
        isSuccess: true,
        data: {
            roomId: 'fr-1',
            meetingId: 'm-1',
            previousEndsAt: '2026-12-31T14:00:00Z',
            meetingEndsAt: '2026-12-31T16:00:00Z',
            extendedByMinutes: 120,
            serverNow: '2026-12-31T13:35:00Z'
        }
    });
    const ok = await extendFriendMeeting(signal, 'fr-1', {
        meetingId: 'm-1',
        expectedEndsAt: '2026-12-31T14:00:00Z'
    });
    assert.equal(ok.meetingEndsAt, '2026-12-31T16:00:00Z');
    assert.equal(ok.extendedByMinutes, 120);
    assert.equal(requests[0].options.method, 'POST');
    assert.equal(requests[0].options.credentials, 'include');
    assert.equal(requests[0].options.cache, 'no-store');
    assert.equal(requests[0].options.headers['X-ON-Guest'], '1');
    assert.deepEqual(JSON.parse(requests[0].options.body), {
        meetingId: 'm-1',
        expectedEndsAt: '2026-12-31T14:00:00Z'
    });

    // 409 MEETING_ALREADY_EXTENDED -> 최신 상태 data를 error.data에 포함해 반환
    nextResponse = () => Response.json({
        isSuccess: false,
        code: 'MEETING_ALREADY_EXTENDED',
        data: {
            roomId: 'fr-1',
            meetingId: 'm-1',
            meetingState: 'ACTIVE',
            meetingEndsAt: '2026-12-31T16:00:00Z',
            serverNow: '2026-12-31T13:35:01Z'
        }
    }, { status: 409 });
    await assert.rejects(
        extendFriendMeeting(signal, 'fr-1', { meetingId: 'm-1', expectedEndsAt: '2026-12-31T14:00:00Z' }),
        err => err.status === 409
            && err.code === 'MEETING_ALREADY_EXTENDED'
            && err.data?.meetingEndsAt === '2026-12-31T16:00:00Z'
            && err.data?.serverNow === '2026-12-31T13:35:01Z'
    );

    // 409 MEETING_EXTEND_TOO_EARLY, 409 MEETING_ENDED, 403 ACCESS_DENIED, 403 SECURITY_001
    for (const [status, body, code, expectedMessage] of [
        [409, { isSuccess: false, code: 'MEETING_EXTEND_TOO_EARLY' }, 'MEETING_EXTEND_TOO_EARLY', '종료 30분 전부터 2시간 연장할 수 있어요.'],
        [409, { isSuccess: false, code: 'MEETING_ENDED' }, 'MEETING_ENDED', '모임 시간이 이미 종료되었어요.'],
        [403, { isSuccess: false, code: 'ACCESS_DENIED' }, 'ACCESS_DENIED', '현재 이 방에 연결된 참가자만 연장할 수 있어요.'],
        [403, { isSuccess: false, error: { code: 'SECURITY_001', message: 'Access Denied' } }, 'SECURITY_001', '현재 이 방에 연결된 참가자만 연장할 수 있어요.']
    ]) {
        nextResponse = () => Response.json(body, { status });
        await assert.rejects(
            extendFriendMeeting(signal, 'fr-1', { meetingId: 'm-1', expectedEndsAt: '2026-12-31T14:00:00Z' }),
            err => err.status === status && err.code === code && err.message === expectedMessage
        );
    }
});

test('BE HTTP INVITE_INVALID는 외부 비구분 만료 안내를 표시하고 연장 외 맥락의 SECURITY_001·ACCESS_DENIED는 연장 문구로 오안내하지 않는다', async t => {
    const signal = new AbortController().signal;
    let nextResponse = null;
    t.mock.method(globalThis, 'fetch', async () => nextResponse());

    // 1. 무효·만료 초대 미리보기(BE HTTP 404 error.code=INVITE_INVALID) -> 외부 비구분 찾기 실패/만료 문구
    nextResponse = () => Response.json({
        isSuccess: false,
        error: { code: 'INVITE_INVALID', message: '초대 링크를 찾을 수 없습니다.' }
    }, { status: 404 });
    await assert.rejects(
        previewFriendInvite(signal, 'expired-secret-token'),
        err => err.status === 404
            && err.code === 'INVITE_INVALID'
            && err.message === '방이나 초대 링크를 찾을 수 없거나 만료되었어요.'
            && !err.message.includes('expired-secret-token')
    );

    // 2. 연장 요청 외의 403 SECURITY_001은 일반 권한 문구를 사용하고 연장 문구로 오안내하지 않는다.
    nextResponse = () => Response.json({
        isSuccess: false,
        error: { code: 'SECURITY_001', message: 'Access Denied' }
    }, { status: 403 });
    for (const call of [
        () => getGuest(signal),
        () => createFriendRoom(signal, { name: '스터디방', maxParticipants: 4, durationHours: 4 }),
        () => copyFriendInvite(signal, 'fr-1'),
        () => previewFriendInvite(signal, 'some-token')
    ]) {
        await assert.rejects(
            call(),
            err => err.status === 403
                && err.code === 'SECURITY_001'
                && err.message === '이 요청을 처리할 권한이 없어요.'
                && !err.message.includes('연장')
        );
    }

    // 3. 연장 요청 외의 403 ACCESS_DENIED 역시 연장 문구로 오안내하지 않는다.
    nextResponse = () => Response.json({ isSuccess: false, code: 'ACCESS_DENIED' }, { status: 403 });
    await assert.rejects(
        copyFriendInvite(signal, 'fr-1'),
        err => err.status === 403
            && err.code === 'ACCESS_DENIED'
            && err.message === '이 요청을 처리할 권한이 없어요.'
            && !err.message.includes('연장')
    );

    // 4. resolveEndedReentryError도 BE HTTP 코드(INVITE_INVALID, SECURITY_001)를 권한/초대 실패로 인식한다.
    assert.equal(resolveEndedReentryError({ code: 'INVITE_INVALID' }, 'host').openInviteForm, true);
    assert.equal(resolveEndedReentryError({ code: 'SECURITY_001' }, 'host').openInviteForm, true);
});

test('친구 방만 /topic/room/{roomId}/meeting을 구독하고 공개방은 기존 expiration 토픽을 유지한다', async t => {
    const publicMock = mockConnection(t, {
        joinResponse: {
            roomId: 'pub-1',
            userId: 'g1',
            message: 'OK',
            name: '열린 자습실',
            roomKind: 'PUBLIC',
            layoutId: 'school-public-v1',
            maxParticipants: 40
        }
    });
    await connectRoomSession({
        roomId: 'pub-1',
        userId: 'g1',
        createConnection: () => publicMock.connection
    });
    const publicTopics = publicMock.events.filter(e => e.type === 'sub').map(e => e.topic);
    assert.equal(publicTopics.includes('/topic/room/pub-1/expiration'), true);
    assert.equal(publicTopics.includes('/topic/room/pub-1/meeting'), false);

    const meetingEvents = [];
    const lifecycle = new AbortController();
    const controller = createRoomSessionController({
        signal: lifecycle.signal,
        onMeetingEvent: event => meetingEvents.push(event)
    });
    const friendMock = mockConnection(t, {
        joinResponse: {
            roomId: 'fr-9',
            userId: 'g1',
            message: 'OK',
            name: '모임 방',
            roomKind: 'FRIEND',
            layoutId: 'club-solo-v1-4',
            maxParticipants: 4,
            durationHours: 4,
            meetingId: 'm-9',
            meetingState: 'ACTIVE',
            meetingEndsAt: '2026-12-31T14:00:00Z',
            serverNow: '2026-12-31T13:40:00Z'
        }
    });
    const session = await connectRoomSession({
        roomId: 'fr-9',
        userId: 'g1',
        createConnection: () => friendMock.connection,
        onMeetingEvent: (event, conn) => controller.handleMeetingEvent(conn, event)
    });
    controller.setSession({ ...session, guest: { guestId: 'g1' } });
    const friendTopics = friendMock.events.filter(e => e.type === 'sub').map(e => e.topic);
    assert.equal(friendTopics.includes('/topic/room/fr-9/meeting'), true);
    assert.equal(friendTopics.includes('/topic/room/fr-9/expiration'), false);

    friendMock.emitTopic('/topic/room/fr-9/meeting', {
        type: 'EXTENDED',
        roomId: 'fr-9',
        meetingId: 'm-9',
        previousEndsAt: '2026-12-31T14:00:00Z',
        meetingEndsAt: '2026-12-31T16:00:00Z',
        serverNow: '2026-12-31T13:41:00Z'
    });
    assert.equal(meetingEvents.length, 1);
    assert.equal(meetingEvents[0].type, 'EXTENDED');
});

test('초대 인계 대기 중 EXTENDED는 최신 시각을 반영하고 ENDED는 연결을 정리하되 RETAINED 메타를 보존한다', async t => {
    t.after(() => clearActiveRoomTransfer());
    const friendMock = mockConnection(t, {
        joinResponse: {
            roomId: 'fr-handoff',
            userId: 'g1',
            message: 'OK',
            name: '인계 방',
            roomKind: 'FRIEND',
            layoutId: 'club-solo-v1-4',
            maxParticipants: 4,
            meetingId: 'm-h1',
            meetingState: 'ACTIVE',
            meetingEndsAt: '2026-12-31T14:00:00Z',
            serverNow: '2026-12-31T13:40:00Z'
        }
    });
    const session = await connectRoomSession({
        roomId: 'fr-handoff',
        userId: 'g1',
        createConnection: () => friendMock.connection
    });
    assert.equal(setActiveRoomTransfer({ guest: { guestId: 'g1' }, ...session }), true);

    friendMock.emitTopic('/topic/room/fr-handoff/meeting', {
        type: 'EXTENDED',
        roomId: 'fr-handoff',
        meetingId: 'm-h1',
        previousEndsAt: '2026-12-31T14:00:00Z',
        meetingEndsAt: '2026-12-31T16:00:00Z',
        serverNow: '2026-12-31T13:45:00Z'
    });

    const consumed = consumeActiveRoomTransfer('fr-handoff');
    assert.ok(consumed);
    assert.equal(consumed.room.meetingEndsAt, '2026-12-31T16:00:00Z');

    // 다시 인계 등록 후 ENDED 도착 시 연결은 즉시 끊고 RETAINED 메타는 1회 인계해 자동 재입장을 막는다.
    assert.equal(setActiveRoomTransfer(consumed), true);
    friendMock.emitTopic('/topic/room/fr-handoff/meeting', {
        type: 'ENDED',
        roomId: 'fr-handoff',
        meetingId: 'm-h1',
        endedAt: '2026-12-31T16:00:00Z',
        retainUntil: '2027-01-30T16:00:00Z',
        serverNow: '2026-12-31T16:00:01Z'
    });
    assert.equal(friendMock.connection.isStompConnected(), false);
    const endedTransfer = consumeActiveRoomTransfer('fr-handoff');
    assert.ok(endedTransfer);
    assert.equal(endedTransfer.room.meetingState, 'RETAINED');
    assert.equal(endedTransfer.room.retainUntil, '2027-01-30T16:00:00Z');
    assert.equal(consumeActiveRoomTransfer('fr-handoff'), null);
});

test('방 전환 중 새 방 동기화 완료 직전 ENDED가 도착하면 활성 세션으로 커밋하지 않고 연결을 정리한다', async t => {
    const roomAMock = mockConnection(t, {
        joinResponse: {
            roomId: 'fr-a',
            userId: 'g1',
            message: 'OK',
            name: '방 A',
            roomKind: 'FRIEND',
            layoutId: 'club-solo-v1-4',
            maxParticipants: 4,
            meetingId: 'm-a',
            meetingState: 'ACTIVE',
            meetingEndsAt: '2026-12-31T14:00:00Z',
            serverNow: '2026-12-31T13:40:00Z'
        }
    });
    const sessionA = await connectRoomSession({
        roomId: 'fr-a',
        userId: 'g1',
        createConnection: () => roomAMock.connection
    });

    const committedList = [];
    const lifecycle = new AbortController();
    const controller = createRoomSessionController({
        signal: lifecycle.signal,
        onCommit: committed => committedList.push(committed)
    });
    controller.setSession({ ...sessionA, guest: { guestId: 'g1' } });

    // 방 B는 positions sync 직전에 /topic/room/fr-b/meeting ENDED 이벤트를 수신하는 경합을 재현한다.
    const handlersB = new Map();
    const createClientB = config => ({
        config,
        connected: false,
        activate() {
            this.connected = true;
            this.onConnect();
        },
        deactivate() {
            this.connected = false;
        },
        subscribe(topic, callback) {
            handlersB.set(topic, callback);
            return { unsubscribe: () => handlersB.delete(topic) };
        },
        publish(frame) {
            if (frame.destination.endsWith('/join')) {
                queueMicrotask(() => handlersB.get('/user/queue/join')?.({
                    body: JSON.stringify({
                        roomId: 'fr-b',
                        userId: 'g1',
                        message: 'OK',
                        name: '방 B',
                        roomKind: 'FRIEND',
                        layoutId: 'club-solo-v1-4',
                        maxParticipants: 4,
                        meetingId: 'm-b',
                        meetingState: 'ACTIVE',
                        meetingEndsAt: '2026-12-31T14:00:00Z',
                        serverNow: '2026-12-31T13:59:59Z'
                    })
                }));
            }
            if (frame.destination.endsWith('/sync')) {
                queueMicrotask(() => {
                    handlersB.get('/topic/room/fr-b/meeting')?.({
                        body: JSON.stringify({
                            type: 'ENDED',
                            roomId: 'fr-b',
                            meetingId: 'm-b',
                            endedAt: '2026-12-31T14:00:00Z',
                            retainUntil: '2027-01-30T14:00:00Z',
                            serverNow: '2026-12-31T14:00:00Z'
                        })
                    });
                    handlersB.get('/user/queue/pos-snapshot')?.({
                        body: JSON.stringify({
                            roomId: 'fr-b',
                            positions: [{ userId: 'g1', x: 1448, y: 533, direction: 'down', seq: 1, version: 1 }]
                        })
                    });
                });
            }
            if (frame.destination.endsWith('/study')) {
                const body = JSON.parse(frame.body);
                queueMicrotask(() => handlersB.get('/user/queue/study')?.({
                    body: JSON.stringify({
                        roomId: 'fr-b',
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
    });
    const connectionB = new StompConnectionManager({ guest: true, createClient: createClientB });
    t.after(() => connectionB.detach());

    const switchedRoom = await controller.switchRoom({
        roomId: 'fr-b',
        inviteToken: 'valid-token',
        createConnection: () => connectionB
    });

    assert.equal(switchedRoom.meetingState, 'RETAINED');
    assert.equal(switchedRoom.retainUntil, '2027-01-30T14:00:00Z');
    assert.equal(committedList.length, 1);
    assert.equal(committedList[0].room.meetingState, 'RETAINED');
    assert.equal(controller.getSession(), null);
    assert.equal(roomAMock.connection.isStompConnected(), false);
    assert.equal(connectionB.isStompConnected(), false);
});

test('종료 화면에서 비방장 재입장 또는 무효 초대 실패 시 종료 맥락과 초대 입력 경로 복구 정보를 반환한다', () => {
    const nonHost = resolveEndedReentryError(
        Object.assign(new Error('방이나 초대 링크를 찾을 수 없거나 만료되었어요.'), { code: 'INVALID_INVITE', status: 404 }),
        'host'
    );
    assert.equal(nonHost.openInviteForm, true);
    assert.match(nonHost.message, /초대 링크/);

    const invalidInvite = resolveEndedReentryError(
        Object.assign(new Error('방이나 초대 링크를 찾을 수 없거나 만료되었어요.'), { code: 'INVALID_INVITE', status: 404 }),
        'invite'
    );
    assert.equal(invalidInvite.openInviteForm, true);
    assert.equal(invalidInvite.message, '방이나 초대 링크를 찾을 수 없거나 만료되었어요.');

    const networkErr = resolveEndedReentryError(new TypeError('Failed to fetch'), 'host');
    assert.equal(networkErr.openInviteForm, false);
    assert.equal(networkErr.message, '서버에 연결할 수 없어요.');
});

test('방 전환 시 이전 방의 진행 중 연장 요청은 abort로 취소되고 지연 응답이 새 방 상태에 반영되지 않는다', async t => {
    const abortController = new AbortController();
    t.mock.method(globalThis, 'fetch', (_url, options) => new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
        }, { once: true });
    }));

    const pendingExtend = extendFriendMeeting(abortController.signal, 'fr-a', {
        meetingId: 'm-a',
        expectedEndsAt: '2026-12-31T14:00:00Z'
    });
    abortController.abort();
    await assert.rejects(pendingExtend, err => err.name === 'AbortError');

    const roomB = {
        roomId: 'fr-b',
        meetingId: 'm-b',
        meetingState: 'ACTIVE',
        meetingEndsAt: '2026-12-31T15:00:00Z',
        serverNow: '2026-12-31T13:40:00Z',
        serverClockReceivedAt: 1000
    };
    const staleRoomAResponse = {
        roomId: 'fr-a',
        meetingId: 'm-a',
        meetingState: 'ACTIVE',
        meetingEndsAt: '2026-12-31T16:00:00Z',
        serverNow: '2026-12-31T13:41:00Z'
    };
    assert.equal(reconcileMeetingState(roomB, staleRoomAResponse, 2000), roomB);
});

function createHookHarness() {
    const slots = [];
    const effects = [];
    let cursor = 0;
    let renderFn = null;
    let latest = null;
    let scheduled = false;

    const depsChanged = (prev, next) => {
        if (!prev || !next || prev.length !== next.length) return true;
        return prev.some((value, index) => !Object.is(value, next[index]));
    };

    const runRender = () => {
        scheduled = false;
        cursor = 0;
        const pendingEffects = [];
        latest = renderFn(pendingEffects);
        for (const item of pendingEffects) {
            item.prevCleanup?.();
            effects[item.index] = { deps: item.deps, cleanup: item.effect() || null };
        }
    };

    const scheduleRender = () => {
        if (scheduled) return;
        scheduled = true;
        queueMicrotask(() => {
            if (scheduled && renderFn) runRender();
        });
    };

    let activePendingEffects = null;
    const reactHooks = {
        useState(initialValue) {
            const index = cursor++;
            if (!(index in slots)) {
                slots[index] = typeof initialValue === 'function' ? initialValue() : initialValue;
            }
            const setState = next => {
                const value = typeof next === 'function' ? next(slots[index]) : next;
                if (Object.is(value, slots[index])) return;
                slots[index] = value;
                scheduleRender();
            };
            return [slots[index], setState];
        },
        useRef(initialValue) {
            const index = cursor++;
            if (!(index in slots)) slots[index] = { current: initialValue };
            return slots[index];
        },
        useCallback(fn, deps) {
            const index = cursor++;
            const prev = slots[index];
            if (!prev || depsChanged(prev.deps, deps)) {
                slots[index] = { fn, deps };
            }
            return slots[index].fn;
        },
        useEffect(effect, deps) {
            const index = cursor++;
            const prev = effects[index];
            if (!prev || depsChanged(prev.deps, deps)) {
                activePendingEffects.push({ index, effect, deps, prevCleanup: prev?.cleanup });
            }
        }
    };

    return {
        reactHooks,
        mount(fn) {
            renderFn = pending => {
                activePendingEffects = pending;
                return fn();
            };
            runRender();
        },
        get current() {
            return latest;
        },
        unmount() {
            scheduled = false;
            renderFn = null;
            for (const item of effects) item?.cleanup?.();
        }
    };
}

async function waitFor(predicate, timeoutMs = 1000) {
    const start = Date.now();
    while (!predicate()) {
        if (Date.now() - start > timeoutMs) {
            throw new Error('조건을 만족하기 전에 시간이 초과되었습니다.');
        }
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}

test('usePublicRoom에서 switchRoom으로 이동한 친구 방이 종료된 뒤 비방장·무효 초대 재입장 실패 시 종료 화면과 초대 입력 경로를 유지한다', async t => {
    const harness = createHookHarness();
    const historyCalls = [];
    const joinOutcomes = new Map();
    const activeHandlersByRoom = new Map();

    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    globalThis.window = {
        history: { replaceState: (...args) => historyCalls.push(args) },
        addEventListener() {},
        removeEventListener() {},
        location: { origin: 'http://localhost:3000' }
    };
    globalThis.document = {
        hidden: false,
        visibilityState: 'visible',
        addEventListener() {},
        removeEventListener() {}
    };
    globalThis.__testReactHooks = harness.reactHooks;
    globalThis.__testStompBase = StompConnectionManager;
    globalThis.__testCreateStompClient = config => {
        const handlers = new Map();
        return {
            config,
            connected: false,
            activate() {
                this.connected = true;
                this.onConnect();
            },
            deactivate() {
                this.connected = false;
            },
            subscribe(topic, callback) {
                handlers.set(topic, callback);
                const match = topic.match(/^\/topic\/room\/([^/]+)\//);
                if (match) {
                    const map = activeHandlersByRoom.get(match[1]) || new Map();
                    map.set(topic, callback);
                    activeHandlersByRoom.set(match[1], map);
                }
                return { unsubscribe: () => handlers.delete(topic) };
            },
            publish(frame) {
                const body = JSON.parse(frame.body);
                if (frame.destination.endsWith('/join')) {
                    const targetRoomId = frame.destination.split('/')[3];
                    const resolver = joinOutcomes.get(targetRoomId);
                    const reply = typeof resolver === 'function' ? resolver(body) : resolver;
                    queueMicrotask(() => handlers.get('/user/queue/join')?.({
                        body: JSON.stringify(reply)
                    }));
                }
                if (frame.destination.endsWith('/sync')) {
                    const targetRoomId = frame.destination.split('/')[3];
                    queueMicrotask(() => handlers.get('/user/queue/pos-snapshot')?.({
                        body: JSON.stringify({
                            roomId: targetRoomId,
                            positions: [{ userId: 'g1', x: 1448, y: 533, direction: 'down', seq: 1, version: 1 }]
                        })
                    }));
                }
                if (frame.destination.endsWith('/study')) {
                    const targetRoomId = frame.destination.split('/')[3];
                    queueMicrotask(() => handlers.get('/user/queue/study')?.({
                        body: JSON.stringify({
                            roomId: targetRoomId,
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
    };

    t.mock.method(globalThis, 'fetch', async url => {
        if (String(url).includes('/guest/session')) {
            return Response.json({ isSuccess: true, data: { guestId: 'g1', nickname: '감자1', avatar: 1 } });
        }
        if (String(url).includes('/room?')) {
            return Response.json({
                isSuccess: true,
                data: {
                    rooms: [{
                        roomId: 'pub-1',
                        roomName: '열린 자습실',
                        roomCurrentPersonCnt: 1,
                        roomMaximumPersonCnt: 40
                    }]
                }
            });
        }
        return Response.json({ isSuccess: false, code: 'NOT_FOUND' }, { status: 404 });
    });

    const rootUrl = new URL('../', import.meta.url);
    const hooks = registerHooks({
        resolve(specifier, context, nextResolve) {
            if (specifier === 'react' && context.parentURL?.includes('usePublicRoom.js')) {
                return { url: 'test-react:hooks', shortCircuit: true };
            }
            if (specifier === '@/services/connection/StompConnectionManager'
                || (specifier === './StompConnectionManager.js' && context.parentURL?.includes('test-usePublicRoom=1'))) {
                return { url: 'test-stomp:manager', shortCircuit: true };
            }
            if (specifier === '@/services/connection/friendRoom' && context.parentURL?.includes('usePublicRoom.js')) {
                const resolved = new URL('services/connection/friendRoom.js?test-usePublicRoom=1', rootUrl).href;
                return { url: resolved, shortCircuit: true };
            }
            if (specifier.startsWith('@/')) {
                const target = specifier.slice(2);
                const withExt = target.endsWith('.js') ? target : `${target}.js`;
                return { url: new URL(withExt, rootUrl).href, shortCircuit: true };
            }
            return nextResolve(specifier, context);
        },
        load(url, context, nextLoad) {
            if (url === 'test-react:hooks') {
                return {
                    format: 'module',
                    shortCircuit: true,
                    source: `
                        export const useState = (...a) => globalThis.__testReactHooks.useState(...a);
                        export const useRef = (...a) => globalThis.__testReactHooks.useRef(...a);
                        export const useCallback = (...a) => globalThis.__testReactHooks.useCallback(...a);
                        export const useEffect = (...a) => globalThis.__testReactHooks.useEffect(...a);
                    `
                };
            }
            if (url === 'test-stomp:manager') {
                return {
                    format: 'module',
                    shortCircuit: true,
                    source: `
                        const Base = globalThis.__testStompBase;
                        export class StompConnectionManager extends Base {
                            constructor(options = {}) {
                                super({ ...options, createClient: options.createClient || (cfg => globalThis.__testCreateStompClient(cfg)) });
                            }
                        }
                    `
                };
            }
            return nextLoad(url, context);
        }
    });

    t.after(() => {
        harness.unmount();
        hooks.deregister();
        delete globalThis.__testReactHooks;
        delete globalThis.__testStompBase;
        delete globalThis.__testCreateStompClient;
        if (prevWindow === undefined) delete globalThis.window;
        else globalThis.window = prevWindow;
        if (prevDocument === undefined) delete globalThis.document;
        else globalThis.document = prevDocument;
    });

    joinOutcomes.set('pub-1', {
        roomId: 'pub-1',
        userId: 'g1',
        message: 'OK',
        name: '열린 자습실',
        roomKind: 'PUBLIC',
        layoutId: 'school-public-v1',
        maxParticipants: 40
    });
    joinOutcomes.set('fr-b', body => {
        if (body.inviteToken === 'valid-invite') {
            return {
                roomId: 'fr-b',
                userId: 'g1',
                message: 'OK',
                name: '친구 방 B',
                roomKind: 'FRIEND',
                layoutId: 'club-solo-v1-4',
                maxParticipants: 4,
                durationHours: 6,
                meetingId: 'm-b',
                meetingState: 'ACTIVE',
                meetingEndsAt: '2026-12-31T16:00:00Z',
                serverNow: '2026-12-31T13:40:00Z'
            };
        }
        return {
            roomId: 'fr-b',
            userId: 'g1',
            message: 'INVALID_INVITE'
        };
    });

    const { usePublicRoom } = await import(new URL('hooks/room/usePublicRoom.js?test-usePublicRoom=1', rootUrl).href);
    harness.mount(() => usePublicRoom('pub-1', false));

    // 1. 공개방(pub-1) 입장 완료 대기
    await waitFor(() => harness.current?.room?.roomId === 'pub-1' && harness.current?.positions);

    // 2. switchRoom으로 친구 방 B(fr-b)로 전환 (prop roomId는 여전히 'pub-1')
    await harness.current.switchRoom({ roomId: 'fr-b', inviteToken: 'valid-invite' });
    await waitFor(() => harness.current?.room?.roomId === 'fr-b' && harness.current?.positions);
    assert.equal(historyCalls.at(-1)?.[2], '/plaza/fr-b');

    // 3. 친구 방 B가 모임 종료(ENDED) 이벤트 수신 -> 종료 화면 진입
    activeHandlersByRoom.get('fr-b')?.get('/topic/room/fr-b/meeting')?.({
        body: JSON.stringify({
            type: 'ENDED',
            roomId: 'fr-b',
            meetingId: 'm-b',
            endedAt: '2026-12-31T16:00:00Z',
            retainUntil: '2027-01-30T16:00:00Z',
            serverNow: '2026-12-31T16:00:01Z'
        })
    });
    await waitFor(() => harness.current?.meetingEnded === true);
    assert.equal(harness.current.room.roomId, 'fr-b');
    assert.equal(harness.current.room.meetingState, 'RETAINED');

    // 4. 비방장 재입장 시도 실패 -> 종료 화면·방 메타·초대 입력 경로 유지
    harness.current.reenterAsHost(harness.current.room);
    await waitFor(() => harness.current?.reentering === false && Boolean(harness.current?.error));
    assert.equal(harness.current.meetingEnded, true);
    assert.equal(harness.current.room?.roomId, 'fr-b');
    assert.equal(harness.current.room?.retainUntil, '2027-01-30T16:00:00Z');
    assert.equal(harness.current.reenterSuggestInvite, true);
    assert.match(harness.current.error, /초대 링크/);

    // 5. 무효 초대 링크 재입장 실패 -> 종료 화면·방 메타·초대 입력 경로 유지
    harness.current.reenterWithInvite('expired-token', harness.current.room);
    await waitFor(() => harness.current?.reentering === false && harness.current?.error === '방이나 초대 링크를 찾을 수 없거나 만료되었어요.');
    assert.equal(harness.current.meetingEnded, true);
    assert.equal(harness.current.room?.roomId, 'fr-b');
    assert.equal(harness.current.reenterSuggestInvite, true);

    // 6. 유지된 초대 입력 경로로 유효 초대 링크 제출 시 새 모임으로 정상 재입장
    harness.current.reenterWithInvite('valid-invite', harness.current.room);
    await waitFor(() => harness.current?.meetingEnded === false && harness.current?.room?.roomId === 'fr-b' && Boolean(harness.current?.positions));
    assert.equal(harness.current.room.meetingState, 'ACTIVE');
    assert.equal(harness.current.error, '');
});
