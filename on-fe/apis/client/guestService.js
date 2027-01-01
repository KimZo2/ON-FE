import {
    parseRetryAfterSeconds,
    RECOVERY_ERROR_MESSAGES,
    validateRecoveryCodeInput
} from '../../services/connection/ownerRecovery.js';

const SERVER = process.env.NEXT_PUBLIC_BE_SERVER_URL || '';

const FRIEND_ERRORS = {
    INVALID_INVITE: '방이나 초대 링크를 찾을 수 없거나 만료되었어요.',
    INVITE_INVALID: '방이나 초대 링크를 찾을 수 없거나 만료되었어요.',
    CLOSED_OR_NOT_FOUND: '방을 찾을 수 없거나 만료되었어요.',
    ROOM_005: '방을 찾을 수 없거나 만료되었어요.',
    FULL: '지금은 방이 가득 찼어요.',
    FORBIDDEN: '이 방의 초대를 확인할 권한이 없어요.',
    FEATURE_DISABLED: '친구 방 기능을 사용할 수 없는 환경이에요.',
    INVALID_REQUEST: '입력한 방 정보를 다시 확인해 주세요.',
    MEETING_ALREADY_EXTENDED: '다른 참가자가 이미 모임을 연장했어요. 최신 종료 시각을 반영했어요.',
    MEETING_EXTEND_TOO_EARLY: '종료 30분 전부터 2시간 연장할 수 있어요.',
    MEETING_ENDED: '모임 시간이 이미 종료되었어요.',
    RECOVERY_CODE_INVALID: RECOVERY_ERROR_MESSAGES.INVALID_OR_EXPIRED,
    ALREADY_ROOM_OWNER: RECOVERY_ERROR_MESSAGES.ALREADY_OWNER,
    RECOVERY_OPERATION_CONFLICT: RECOVERY_ERROR_MESSAGES.OPERATION_CONFLICT,
    RECOVERY_OPERATION_NOT_FOUND: RECOVERY_ERROR_MESSAGES.STATUS_NOT_CONFIRMED,
    RECOVERY_RATE_LIMITED: RECOVERY_ERROR_MESSAGES.RATE_LIMITED,
    RECOVERY_TEMPORARILY_UNAVAILABLE: RECOVERY_ERROR_MESSAGES.SERVICE_UNAVAILABLE
};

const EXTEND_MEETING_ERRORS = {
    ACCESS_DENIED: '현재 이 방에 연결된 참가자만 연장할 수 있어요.',
    SECURITY_001: '현재 이 방에 연결된 참가자만 연장할 수 있어요.'
};

const OWNER_REISSUE_ERRORS = {
    SECURITY_001: RECOVERY_ERROR_MESSAGES.OWNER_REVOKED,
    ACCESS_DENIED: RECOVERY_ERROR_MESSAGES.OWNER_REVOKED,
    FORBIDDEN: RECOVERY_ERROR_MESSAGES.OWNER_REVOKED,
    ROOM_005: RECOVERY_ERROR_MESSAGES.ROOM_NOT_FOUND
};

async function parseErrorBody(response) {
    try {
        return await response.json();
    } catch {
        return null;
    }
}

function makeHttpError(status, body, fallback, errorMessages = null, retryAfterSeconds = null) {
    const code = body?.code
        || body?.error?.code
        || body?.data?.code
        || (typeof body?.error === 'string' ? body.error : null);
    const message = (code && errorMessages && Object.hasOwn(errorMessages, code) && errorMessages[code])
        || (code && Object.hasOwn(FRIEND_ERRORS, code) && FRIEND_ERRORS[code])
        || (status === 401 ? '게스트 이용 시간이 끝났어요. 다시 연결해 주세요.'
            : status === 403 ? '이 요청을 처리할 권한이 없어요.'
            : status === 404 ? '요청한 방이나 초대를 찾을 수 없어요.'
            : status === 409 ? '지금은 방이 가득 찼어요.'
            : status === 429 ? RECOVERY_ERROR_MESSAGES.RATE_LIMITED
            : fallback);
    return Object.assign(new Error(message), {
        status,
        code,
        data: body?.data ?? null,
        retryAfterSeconds
    });
}

// 회원 토큰과 로그인 리다이렉트를 사용하지 않는다.
async function request(path, signal, options = {}) {
    const { errorMessages, ...fetchOptions } = options;
    const timeout = AbortSignal.timeout(10000);
    const response = await fetch(SERVER + path, {
        ...fetchOptions,
        credentials: fetchOptions.credentials ?? 'include',
        cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
    if (response.status === 401) throw Object.assign(new Error('게스트 이용 시간이 끝났어요. 다시 연결해 주세요.'), { status: 401 });
    if (!response.ok) {
        const body = await parseErrorBody(response);
        const retryAfterSeconds = parseRetryAfterSeconds(response.headers?.get?.('Retry-After'));
        throw makeHttpError(response.status, body, '서버에 연결할 수 없어요.', errorMessages, retryAfterSeconds);
    }
    const result = await response.json();
    if (result?.isSuccess !== true || !result.data) {
        throw makeHttpError(response.status, result, '정보를 불러오지 못했어요.', errorMessages);
    }
    return result.data;
}

export async function getGuest(signal, visit = false) {
    const guest = await request(visit ? '/guest/session?visit=1' : '/guest/session', signal, {
        method: 'POST',
        headers: { 'X-ON-Guest': '1' }
    });
    if (!guest.guestId || !guest.nickname) throw new Error('게스트 정보를 확인할 수 없어요.');
    return guest;
}

// 서버가 기존 참여 방, 사용 중인 여유 방 순으로 정렬한다.
export async function getPublicRooms(signal) {
    const rooms = new Map();
    for (let page = 1; ; page++) {
        const data = await request('/room?page=' + page + '&size=6', signal);
        const before = rooms.size;
        for (const room of data.rooms || []) {
            if (room?.roomId) rooms.set(room.roomId, room);
        }
        if (!data.hasNext || before === rooms.size) break;
    }
    if (!rooms.size) throw new Error('지금은 열려 있는 자습실이 없어요.');
    return [...rooms.values()];
}

export async function getPublicRoom(signal, roomId) {
    const rooms = await getPublicRooms(signal);
    const room = rooms.find(item => !roomId || item.roomId === roomId);
    if (!room) throw new Error('지금은 열려 있는 자습실이 없어요.');
    return room;
}

// 자동 배정의 마지막 한 자리 경쟁만 새 목록에서 한 번 더 시도한다.
export async function enterPublicRoom(signal, roomId, automatic, join) {
    const first = await getPublicRoom(signal, automatic ? null : roomId);
    try {
        await join(first);
        return first;
    } catch (error) {
        if (!automatic || signal.aborted || error.code !== 'FULL') throw error;
        const rooms = await getPublicRooms(signal);
        const next = rooms.find(room => room.roomId !== first.roomId
            && room.roomCurrentPersonCnt < room.roomMaximumPersonCnt);
        if (!next) throw error;
        await join(next);
        return next;
    }
}

export function validateFriendRoomInput({ name, maxParticipants, durationHours = 4 }) {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed || trimmed.length > 40) {
        throw Object.assign(new Error('방 이름은 1~40자로 입력해 주세요.'), { code: 'INVALID_REQUEST' });
    }
    const max = Number(maxParticipants);
    if (!Number.isInteger(max) || max < 2 || max > 12) {
        throw Object.assign(new Error('정원은 2명에서 12명 사이로 골라 주세요.'), { code: 'INVALID_REQUEST' });
    }
    const hours = durationHours == null ? 4 : Number(durationHours);
    if (![4, 6, 8].includes(hours)) {
        throw Object.assign(new Error('이용 시간은 4, 6, 8시간 중 선택해 주세요.'), { code: 'INVALID_REQUEST' });
    }
    return { name: trimmed, maxParticipants: max, durationHours: hours };
}

export async function createFriendRoom(signal, input, { idempotencyKey } = {}) {
    const payload = validateFriendRoomInput(input);
    const headers = {
        'Content-Type': 'application/json',
        'X-ON-Guest': '1'
    };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const data = await request('/guest/rooms', signal, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
    });
    if (!data.roomId || !data.layoutId) throw new Error('생성된 방 정보를 확인할 수 없어요.');
    return data;
}

// 미리보기는 비인증·비입장·no-store로 최소 메타만 조회한다.
export async function previewFriendInvite(signal, inviteToken) {
    const token = typeof inviteToken === 'string' ? inviteToken.trim() : '';
    if (!token) throw Object.assign(new Error(FRIEND_ERRORS.INVALID_INVITE), { code: 'INVALID_INVITE' });
    const data = await request('/guest/rooms/invite/preview', signal, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteToken: token })
    });
    if (!data.roomId || !data.name) throw Object.assign(new Error(FRIEND_ERRORS.INVALID_INVITE), { code: 'INVALID_INVITE' });
    return data;
}

export async function copyFriendInvite(signal, roomId) {
    if (!roomId) throw Object.assign(new Error(FRIEND_ERRORS.CLOSED_OR_NOT_FOUND), { code: 'CLOSED_OR_NOT_FOUND' });
    const data = await request('/guest/rooms/' + encodeURIComponent(roomId) + '/invite/copy', signal, {
        method: 'POST',
        headers: { 'X-ON-Guest': '1' }
    });
    if (!data.inviteToken) throw new Error('초대 링크를 확인할 수 없어요.');
    return data;
}

export async function extendFriendMeeting(signal, roomId, { meetingId, expectedEndsAt } = {}) {
    if (!roomId || !meetingId || !expectedEndsAt) {
        throw Object.assign(new Error('연장할 모임 정보를 확인할 수 없어요.'), { code: 'INVALID_REQUEST' });
    }
    const data = await request('/guest/rooms/' + encodeURIComponent(roomId) + '/meeting/extend', signal, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-ON-Guest': '1'
        },
        body: JSON.stringify({ meetingId, expectedEndsAt }),
        errorMessages: EXTEND_MEETING_ERRORS
    });
    if (!data.meetingEndsAt) throw new Error('연장된 모임 시각을 확인할 수 없어요.');
    return data;
}

export async function getMyFriendRooms(signal) {
    const data = await request('/guest/rooms/mine', signal, {
        method: 'GET',
        headers: { 'X-ON-Guest': '1' }
    });
    const rooms = Array.isArray(data)
        ? data
        : (Array.isArray(data?.rooms) ? data.rooms : []);
    return {
        rooms,
        serverNow: data?.serverNow ?? null
    };
}

export async function reissueOwnerRecoveryCode(signal, roomId) {
    if (!roomId) {
        throw Object.assign(new Error(RECOVERY_ERROR_MESSAGES.ROOM_NOT_FOUND), { code: 'ROOM_005', status: 404 });
    }
    const data = await request('/guest/rooms/' + encodeURIComponent(roomId) + '/owner/recovery-code/reissue', signal, {
        method: 'POST',
        headers: { 'X-ON-Guest': '1' },
        errorMessages: OWNER_REISSUE_ERRORS
    });
    if (!data.recoveryCode || !data.roomId) {
        throw new Error('새 복구 코드를 확인할 수 없어요.');
    }
    return data;
}

export async function recoverRoomOwner(signal, { recoveryCode, operationId } = {}) {
    const normalizedCode = validateRecoveryCodeInput(recoveryCode);
    const opId = typeof operationId === 'string' ? operationId.trim() : '';
    if (!opId) {
        throw Object.assign(new Error('복구 요청 식별자를 확인할 수 없어요.'), { code: 'INVALID_REQUEST' });
    }
    const data = await request('/guest/rooms/owner/recover', signal, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-ON-Guest': '1'
        },
        body: JSON.stringify({
            recoveryCode: normalizedCode,
            operationId: opId
        })
    });
    if (!data.roomId || !data.recoveryCode) {
        throw new Error('복구된 방 정보를 확인할 수 없어요.');
    }
    return data;
}

export async function getOwnerRecoveryOperation(signal, operationId) {
    const opId = typeof operationId === 'string' ? operationId.trim() : '';
    if (!opId) {
        throw Object.assign(new Error(RECOVERY_ERROR_MESSAGES.STATUS_NOT_CONFIRMED), {
            code: 'RECOVERY_OPERATION_NOT_FOUND',
            status: 404
        });
    }
    const data = await request('/guest/rooms/owner/recover/operations/' + encodeURIComponent(opId), signal, {
        method: 'GET',
        headers: { 'X-ON-Guest': '1' }
    });
    if (data.status !== 'COMPLETED' || !data.roomId) {
        throw Object.assign(new Error(RECOVERY_ERROR_MESSAGES.STATUS_NOT_CONFIRMED), {
            code: 'RECOVERY_OPERATION_NOT_FOUND',
            status: 404
        });
    }
    return data;
}
