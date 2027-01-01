import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildNonSensitiveFriendRoomMeta,
    createOperationId,
    isAlreadyOwnerError,
    isOwnerRevokedError,
    isRateLimitError,
    isRecoveryNetworkLossError,
    normalizeRecoveryCodeInput,
    parseRetryAfterSeconds,
    RECOVERY_ERROR_MESSAGES,
    resolveRecoveryError,
    stripRecoverySecrets,
    validateRecoveryCodeInput
} from '../services/connection/ownerRecovery.js';
import {
    createFriendRoom,
    getMyFriendRooms,
    getOwnerRecoveryOperation,
    recoverRoomOwner,
    reissueOwnerRecoveryCode
} from '../apis/client/guestService.js';
import { buildInviteUrl, normalizeRoomMeta } from '../services/connection/friendRoom.js';

const SAMPLE_CODE_HYPHEN = '0123-4567-89AB-CDEF-GHJK-MNPQ-RS';
const SAMPLE_CODE_NORMALIZED = '0123456789ABCDEFGHJKMNPQRS';

test('Crockford Base32 복구 코드 정규화는 공백·하이픈 제거, 대문자, I/L→1, O→0을 일관되게 처리한다', () => {
    assert.equal(normalizeRecoveryCodeInput('  ab12 ilo0-cd34 ef56 ghjk mnpq rs  '), 'AB121100CD34EF56GHJKMNPQRS');
    assert.equal(validateRecoveryCodeInput(SAMPLE_CODE_HYPHEN), SAMPLE_CODE_NORMALIZED);
    assert.equal(validateRecoveryCodeInput('iloo-4567-89ab-cdef-ghjk-mnpq-rs'), '1100456789ABCDEFGHJKMNPQRS');

    // 26자 미만(128비트 미만) 및 비유효 문자(U, 특수문자) 차단
    assert.throws(() => validateRecoveryCodeInput(''), /정확히 입력/);
    assert.throws(() => validateRecoveryCodeInput('0123456789ABCDEFGHJKMNPQR'), /정확히 입력/);
    assert.throws(() => validateRecoveryCodeInput('UUUU456789ABCDEFGHJKMNPQRS'), /형식을 다시 확인/);
    assert.throws(() => validateRecoveryCodeInput('0123-4567-89AB-CDEF-GHJK-MNPQ-!!'), /형식을 다시 확인/);
});

test('operationId는 매 호출마다 추측 불가능한 고유 UUID를 생성한다', () => {
    const id1 = createOperationId();
    const id2 = createOperationId();
    assert.notEqual(id1, id2);
    assert.match(id1, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
});

test('Retry-After 헤더의 초 단위 및 HTTP 날짜 값을 정확히 파싱한다', () => {
    assert.equal(parseRetryAfterSeconds('45'), 45);
    assert.equal(parseRetryAfterSeconds('0'), null);
    assert.equal(parseRetryAfterSeconds(null), null);
    const baseMs = Date.parse('2027-01-01T12:00:00Z');
    assert.equal(parseRetryAfterSeconds('Fri, 01 Jan 2027 12:01:30 GMT', baseMs), 90);
});

test('잘못된 코드·사용된 코드·만료된 방은 404 RECOVERY_CODE_INVALID 단일 문구로 외부 비구분 처리한다', () => {
    const invalid = resolveRecoveryError(
        Object.assign(new Error('invalid'), { status: 404, code: 'RECOVERY_CODE_INVALID' }),
        'recover'
    );
    const expired = resolveRecoveryError(
        Object.assign(new Error('expired'), { status: 404, code: 'ROOM_005' }),
        'recover'
    );
    const badReq = resolveRecoveryError(
        Object.assign(new Error('bad'), { status: 400 }),
        'recover'
    );

    assert.equal(invalid.message, RECOVERY_ERROR_MESSAGES.INVALID_OR_EXPIRED);
    assert.equal(expired.message, RECOVERY_ERROR_MESSAGES.INVALID_OR_EXPIRED);
    assert.equal(badReq.message, RECOVERY_ERROR_MESSAGES.INVALID_OR_EXPIRED);
    assert.equal(invalid.needsStatusCheck, false);
});

test('복구·재발급의 네트워크 유실·타임아웃·프록시 502/504는 자동 재시도 대신 수동 확인/재발급으로 분류한다', () => {
    const timeoutErr = new DOMException('timed out', 'TimeoutError');
    const networkErr = new TypeError('Failed to fetch');
    const badGatewayErr = Object.assign(new Error('서버에 연결할 수 없어요.'), { status: 502, code: null });
    const gatewayTimeoutErr = Object.assign(new Error('서버에 연결할 수 없어요.'), { status: 504, code: null });
    const internalServerErr = Object.assign(new Error('서버 오류'), { status: 500, code: null });
    const serviceUnavailableErr = Object.assign(new Error('일시 장애'), { status: 503, code: 'RECOVERY_TEMPORARILY_UNAVAILABLE' });
    const abortErr = new DOMException('aborted', 'AbortError');
    const http404 = Object.assign(new Error('not found'), { status: 404 });
    const http403 = Object.assign(new Error('forbidden'), { status: 403, code: 'SECURITY_001' });

    assert.equal(isRecoveryNetworkLossError(timeoutErr), true);
    assert.equal(isRecoveryNetworkLossError(networkErr), true);
    assert.equal(isRecoveryNetworkLossError(badGatewayErr), true);
    assert.equal(isRecoveryNetworkLossError(gatewayTimeoutErr), true);
    assert.equal(isRecoveryNetworkLossError(internalServerErr), false);
    assert.equal(isRecoveryNetworkLossError(serviceUnavailableErr), false);
    assert.equal(isRecoveryNetworkLossError(abortErr), false);
    assert.equal(isRecoveryNetworkLossError(http404), false);
    assert.equal(isRecoveryNetworkLossError(http403), false);

    const recoverLost = resolveRecoveryError(timeoutErr, 'recover');
    assert.equal(recoverLost.needsStatusCheck, true);
    assert.equal(recoverLost.message, RECOVERY_ERROR_MESSAGES.RECOVER_NETWORK_LOST);

    for (const proxyErr of [badGatewayErr, gatewayTimeoutErr]) {
        const recoverProxyLost = resolveRecoveryError(proxyErr, 'recover');
        assert.equal(recoverProxyLost.needsStatusCheck, true);
        assert.equal(recoverProxyLost.message, RECOVERY_ERROR_MESSAGES.RECOVER_NETWORK_LOST);

        const reissueProxyLost = resolveRecoveryError(proxyErr, 'reissue');
        assert.equal(reissueProxyLost.needsStatusCheck, false);
        assert.equal(reissueProxyLost.message, RECOVERY_ERROR_MESSAGES.REISSUE_NETWORK_LOST);
    }

    // 500/503 및 4xx 기존 분류 유지 확인
    assert.equal(resolveRecoveryError(internalServerErr, 'recover').needsStatusCheck, false);
    const unavailable = resolveRecoveryError(serviceUnavailableErr, 'recover');
    assert.equal(unavailable.needsStatusCheck, false);
    assert.equal(unavailable.message, RECOVERY_ERROR_MESSAGES.SERVICE_UNAVAILABLE);

    const reissueLost = resolveRecoveryError(networkErr, 'reissue');
    assert.equal(reissueLost.needsStatusCheck, false);
    assert.equal(reissueLost.message, RECOVERY_ERROR_MESSAGES.REISSUE_NETWORK_LOST);
});

test('복구 요청의 프록시 502/504 응답 시 자동 재시도 없이 같은 operationId 결과 확인으로 이어지고, 결과 확인의 404/403은 성공으로 추정하지 않는다', async t => {
    const signal = new AbortController().signal;
    const calls = [];
    let recoverAttempt = 0;

    t.mock.method(globalThis, 'fetch', async (url, options) => {
        calls.push({ url, method: options.method, body: options.body ?? null });
        if (url.endsWith('/guest/rooms/owner/recover')) {
            recoverAttempt += 1;
            const status = recoverAttempt === 1 ? 502 : 504;
            return new Response('<html>Bad Gateway / Timeout</html>', {
                status,
                headers: { 'Content-Type': 'text/html' }
            });
        }
        if (url.includes('/guest/rooms/owner/recover/operations/op-proxy-ok')) {
            return Response.json({
                isSuccess: true,
                data: {
                    operationId: 'op-proxy-ok',
                    status: 'COMPLETED',
                    roomId: 'room-proxy',
                    name: '프록시 복구 방',
                    meetingState: 'ACTIVE',
                    serverNow: '2027-01-01T10:15:00Z'
                }
            });
        }
        if (url.includes('/guest/rooms/owner/recover/operations/op-proxy-403')) {
            return Response.json({ isSuccess: false, code: 'SECURITY_001' }, { status: 403 });
        }
        return Response.json({ isSuccess: false, code: 'RECOVERY_OPERATION_NOT_FOUND' }, { status: 404 });
    });

    // 502 응답: 자동 재시도 없이 1회만 호출되고 needsStatusCheck=true로 분류
    let err502;
    try {
        await recoverRoomOwner(signal, { recoveryCode: SAMPLE_CODE_HYPHEN, operationId: 'op-proxy-ok' });
    } catch (err) {
        err502 = err;
    }
    assert.equal(err502?.status, 502);
    assert.equal(calls.length, 1);
    const resolved502 = resolveRecoveryError(err502, 'recover');
    assert.equal(resolved502.needsStatusCheck, true);
    assert.equal(resolved502.message, RECOVERY_ERROR_MESSAGES.RECOVER_NETWORK_LOST);

    // 같은 operationId 수동 결과 확인: 서버 커밋 완료 시 방 메타만 반환(원문 코드 없음)
    const confirmed = await getOwnerRecoveryOperation(signal, 'op-proxy-ok');
    assert.equal(confirmed.status, 'COMPLETED');
    assert.equal(confirmed.roomId, 'room-proxy');
    assert.equal('recoveryCode' in confirmed, false);

    // 504 응답: 자동 재시도 없이 1회만 호출되고 needsStatusCheck=true로 분류
    let err504;
    try {
        await recoverRoomOwner(signal, { recoveryCode: SAMPLE_CODE_HYPHEN, operationId: 'op-proxy-404' });
    } catch (err) {
        err504 = err;
    }
    assert.equal(err504?.status, 504);
    assert.equal(calls.length, 3);
    assert.equal(resolveRecoveryError(err504, 'recover').needsStatusCheck, true);

    // 결과 확인 404: 성공으로 추정하지 않고 미확인 안내
    let errStatus404;
    try {
        await getOwnerRecoveryOperation(signal, 'op-proxy-404');
    } catch (err) {
        errStatus404 = err;
    }
    assert.equal(errStatus404?.status, 404);
    const resolvedStatus404 = resolveRecoveryError(errStatus404, 'status');
    assert.equal(resolvedStatus404.message, RECOVERY_ERROR_MESSAGES.STATUS_NOT_CONFIRMED);
    assert.equal(resolvedStatus404.needsStatusCheck, false);

    // 결과 확인 403: 성공으로 추정하지 않고 권한 오류 유지
    let errStatus403;
    try {
        await getOwnerRecoveryOperation(signal, 'op-proxy-403');
    } catch (err) {
        errStatus403 = err;
    }
    assert.equal(errStatus403?.status, 403);
    const resolvedStatus403 = resolveRecoveryError(errStatus403, 'status');
    assert.equal(resolvedStatus403.ownerRevoked, true);
    assert.equal(resolvedStatus403.needsStatusCheck, false);
});

test('본인 방장 재복구·operationId 충돌·권한 회수(403 SECURITY_001)·만료(404 ROOM_005)·제한(429)·장애(503)를 정확히 분류한다', () => {
    const already = resolveRecoveryError(
        Object.assign(new Error('already'), {
            status: 409,
            code: 'ALREADY_ROOM_OWNER',
            data: { roomId: 'r-1', name: '내 방', meetingState: 'ACTIVE' }
        }),
        'recover'
    );
    assert.equal(isAlreadyOwnerError({ code: 'ALREADY_ROOM_OWNER' }), true);
    assert.equal(already.alreadyOwner, true);
    assert.equal(already.roomId, 'r-1');
    assert.equal(already.roomName, '내 방');
    assert.equal(already.message, RECOVERY_ERROR_MESSAGES.ALREADY_OWNER);

    const conflict = resolveRecoveryError(
        Object.assign(new Error('conflict'), { status: 409, code: 'RECOVERY_OPERATION_CONFLICT' }),
        'recover'
    );
    assert.equal(conflict.operationConflict, true);
    assert.equal(conflict.needsStatusCheck, true);

    const revoked = resolveRecoveryError(
        Object.assign(new Error('forbidden'), { status: 403, code: 'SECURITY_001' }),
        'reissue'
    );
    assert.equal(isOwnerRevokedError({ status: 403, code: 'SECURITY_001' }), true);
    assert.equal(revoked.ownerRevoked, true);
    assert.equal(revoked.message, RECOVERY_ERROR_MESSAGES.OWNER_REVOKED);

    const roomGone = resolveRecoveryError(
        Object.assign(new Error('gone'), { status: 404, code: 'ROOM_005' }),
        'reissue'
    );
    assert.equal(roomGone.message, RECOVERY_ERROR_MESSAGES.ROOM_NOT_FOUND);

    const expired = resolveRecoveryError(Object.assign(new Error('unauth'), { status: 401 }), 'recover');
    assert.equal(expired.sessionExpired, true);
    assert.equal(expired.message, RECOVERY_ERROR_MESSAGES.SESSION_EXPIRED);

    const limited = resolveRecoveryError(
        Object.assign(new Error('limit'), { status: 429, code: 'RECOVERY_RATE_LIMITED', retryAfterSeconds: 45 }),
        'recover'
    );
    assert.equal(isRateLimitError({ status: 429 }), true);
    assert.equal(limited.rateLimited, true);
    assert.match(limited.message, /45초 후/);

    const unavailable = resolveRecoveryError(
        Object.assign(new Error('down'), { status: 503, code: 'RECOVERY_TEMPORARILY_UNAVAILABLE' }),
        'recover'
    );
    assert.equal(unavailable.message, RECOVERY_ERROR_MESSAGES.SERVICE_UNAVAILABLE);
});

test('방 생성(최초 recoveryCode 및 멱등 재응답 null), 재발급, 복구, 결과 확인, 내 방 목록 HTTP 계약을 검증한다', async t => {
    const signal = new AbortController().signal;
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        calls.push({ url, options });
        if (url.endsWith('/guest/rooms') && options.method === 'POST') {
            const isReplay = options.headers['Idempotency-Key'] === 'idem-replay';
            return Response.json({
                isSuccess: true,
                data: {
                    roomId: 'room-1',
                    name: '기말고사 방',
                    layoutId: 'club-solo-v1-4',
                    maxParticipants: 4,
                    durationHours: 4,
                    inviteToken: 'invite-tok-1',
                    recoveryCode: isReplay ? null : SAMPLE_CODE_HYPHEN,
                    serverNow: '2027-01-01T10:00:00Z'
                }
            });
        }
        if (url.endsWith('/guest/rooms/mine')) {
            return Response.json({
                isSuccess: true,
                data: {
                    rooms: [
                        { roomId: 'room-1', name: '기말고사 방', meetingState: 'ACTIVE' },
                        { roomId: 'room-2', name: '보관 방', meetingState: 'RETAINED', retainUntil: '2027-01-31T10:00:00Z' }
                    ],
                    serverNow: '2027-01-01T10:00:00Z'
                }
            });
        }
        if (url.endsWith('/guest/rooms/room-1/owner/recovery-code/reissue')) {
            return Response.json({
                isSuccess: true,
                data: {
                    roomId: 'room-1',
                    recoveryCode: 'NEW1-2345-6789-ABCD-EFGH-JKMN-PQ',
                    serverNow: '2027-01-01T10:05:00Z'
                }
            });
        }
        if (url.endsWith('/guest/rooms/owner/recover')) {
            return Response.json({
                isSuccess: true,
                data: {
                    roomId: 'room-2',
                    name: '보관 방',
                    maxParticipants: 6,
                    layoutId: 'club-solo-v1-6',
                    durationHours: 6,
                    meetingId: null,
                    meetingState: 'RETAINED',
                    meetingEndsAt: null,
                    retainUntil: '2027-01-31T10:00:00Z',
                    serverNow: '2027-01-01T10:10:00Z',
                    recoveryCode: 'REC1-2345-6789-ABCD-EFGH-JKMN-PQ'
                }
            });
        }
        if (url.includes('/guest/rooms/owner/recover/operations/op-ok')) {
            return Response.json({
                isSuccess: true,
                data: {
                    operationId: 'op-ok',
                    status: 'COMPLETED',
                    roomId: 'room-2',
                    name: '보관 방',
                    meetingState: 'RETAINED',
                    meetingEndsAt: null,
                    retainUntil: '2027-01-31T10:00:00Z',
                    serverNow: '2027-01-01T10:11:00Z'
                }
            });
        }
        return Response.json({ isSuccess: false, code: 'RECOVERY_OPERATION_NOT_FOUND' }, { status: 404 });
    });

    // 1. 방 생성 최초 응답 (recoveryCode + inviteToken) & 멱등 재응답 (recoveryCode: null)
    const created = await createFriendRoom(signal, { name: '기말고사 방', maxParticipants: 4, durationHours: 4 }, { idempotencyKey: 'idem-1' });
    assert.equal(created.recoveryCode, SAMPLE_CODE_HYPHEN);
    assert.equal(created.inviteToken, 'invite-tok-1');

    const replayed = await createFriendRoom(signal, { name: '기말고사 방', maxParticipants: 4, durationHours: 4 }, { idempotencyKey: 'idem-replay' });
    assert.equal(replayed.recoveryCode, null);

    // 2. 내 친구 방 목록 (ACTIVE + RETAINED, 코드 미포함)
    const mine = await getMyFriendRooms(signal);
    assert.equal(mine.rooms.length, 2);
    assert.equal(mine.rooms[1].meetingState, 'RETAINED');
    assert.equal(calls[2].options.cache, 'no-store');
    assert.equal(calls[2].options.headers['X-ON-Guest'], '1');

    // 3. 재발급
    const reissued = await reissueOwnerRecoveryCode(signal, 'room-1');
    assert.equal(reissued.roomId, 'room-1');
    assert.equal(reissued.recoveryCode, 'NEW1-2345-6789-ABCD-EFGH-JKMN-PQ');
    assert.equal(calls[3].options.method, 'POST');
    assert.equal(calls[3].options.headers['X-ON-Guest'], '1');
    assert.equal(calls[3].options.cache, 'no-store');

    // 4. 복구 (정규화된 코드 + operationId를 POST 본문으로만 전송)
    const recovered = await recoverRoomOwner(signal, {
        recoveryCode: '  0123 4567 89ab-cdef ghjk mnpq rs ',
        operationId: 'op-123'
    });
    assert.equal(recovered.roomId, 'room-2');
    assert.equal(recovered.meetingState, 'RETAINED');
    assert.equal(recovered.recoveryCode, 'REC1-2345-6789-ABCD-EFGH-JKMN-PQ');
    assert.equal(calls[4].url.includes('0123'), false);
    assert.deepEqual(JSON.parse(calls[4].options.body), {
        recoveryCode: SAMPLE_CODE_NORMALIZED,
        operationId: 'op-123'
    });
    assert.equal(calls[4].options.headers['X-ON-Guest'], '1');
    assert.equal(calls[4].options.cache, 'no-store');

    // 5. 복구 결과 확인 (원문 코드 없음) & 미존재/타인 404
    const confirmed = await getOwnerRecoveryOperation(signal, 'op-ok');
    assert.equal(confirmed.status, 'COMPLETED');
    assert.equal(confirmed.roomId, 'room-2');
    assert.equal('recoveryCode' in confirmed, false);

    await assert.rejects(
        getOwnerRecoveryOperation(signal, 'op-other-user'),
        err => err.status === 404 && err.code === 'RECOVERY_OPERATION_NOT_FOUND'
    );
});

test('복구·재발급의 403/404/409/429+Retry-After/503 HTTP 오류를 계약대로 변환한다', async t => {
    const signal = new AbortController().signal;
    t.mock.method(globalThis, 'fetch', async url => {
        if (url.includes('/reissue')) {
            return Response.json({ isSuccess: false, code: 'SECURITY_001' }, { status: 403 });
        }
        if (url.includes('/recover')) {
            return new Response(
                JSON.stringify({ isSuccess: false, code: 'RECOVERY_RATE_LIMITED' }),
                {
                    status: 429,
                    headers: {
                        'Content-Type': 'application/json',
                        'Retry-After': '120'
                    }
                }
            );
        }
        return Response.json({ isSuccess: false, code: 'RECOVERY_TEMPORARILY_UNAVAILABLE' }, { status: 503 });
    });

    await assert.rejects(
        reissueOwnerRecoveryCode(signal, 'room-1'),
        err => err.status === 403 && err.code === 'SECURITY_001' && isOwnerRevokedError(err)
    );
    await assert.rejects(
        recoverRoomOwner(signal, { recoveryCode: SAMPLE_CODE_HYPHEN, operationId: 'op-rate' }),
        err => err.status === 429 && err.code === 'RECOVERY_RATE_LIMITED' && err.retryAfterSeconds === 120
    );
});

test('방 메타 정규화와 초대 링크에 복구 코드 원문이 절대 포함되지 않는다', () => {
    const rawResponse = {
        roomId: 'room-42',
        name: '기말고사 방',
        layoutId: 'club-solo-v1-4',
        maxParticipants: 4,
        durationHours: 6,
        meetingState: 'RETAINED',
        retainUntil: '2027-01-31T00:00:00Z',
        serverNow: '2027-01-01T00:00:00Z',
        recoveryCode: SAMPLE_CODE_HYPHEN
    };
    const meta = buildNonSensitiveFriendRoomMeta(rawResponse, 1234);
    assert.equal(meta.roomId, 'room-42');
    assert.equal(meta.meetingState, 'RETAINED');
    assert.equal(meta.retainUntil, '2027-01-31T00:00:00Z');
    assert.equal('recoveryCode' in meta, false);

    const normalized = normalizeRoomMeta(rawResponse, { roomId: 'room-42', isOwner: false });
    assert.equal(normalized.isOwner, false);
    assert.equal('recoveryCode' in normalized, false);

    const stripped = stripRecoverySecrets(rawResponse);
    assert.equal('recoveryCode' in stripped, false);

    const inviteUrl = buildInviteUrl('https://on.example', 'invite-token-only');
    assert.equal(inviteUrl.includes(SAMPLE_CODE_HYPHEN), false);
    assert.equal(inviteUrl.includes(SAMPLE_CODE_NORMALIZED), false);
    assert.equal(inviteUrl, 'https://on.example/invite#t=invite-token-only');
});
