const SERVER = process.env.NEXT_PUBLIC_BE_SERVER_URL || '';

const FRIEND_ERRORS = {
    INVALID_INVITE: '유효하지 않거나 만료된 초대 링크예요.',
    CLOSED_OR_NOT_FOUND: '방이 종료되었거나 존재하지 않아요.',
    FULL: '지금은 방이 가득 찼어요.',
    FORBIDDEN: '이 방의 초대를 확인할 권한이 없어요.',
    FEATURE_DISABLED: '친구 방 기능을 사용할 수 없는 환경이에요.',
    INVALID_REQUEST: '입력한 방 정보를 다시 확인해 주세요.'
};

async function parseErrorBody(response) {
    try {
        return await response.json();
    } catch {
        return null;
    }
}

function makeHttpError(status, body, fallback) {
    const code = body?.code || body?.data?.code || body?.error || null;
    const message = (code && Object.hasOwn(FRIEND_ERRORS, code) && FRIEND_ERRORS[code])
        || (status === 401 ? '게스트 이용 시간이 끝났어요. 다시 연결해 주세요.'
            : status === 403 ? '이 요청을 처리할 권한이 없어요.'
            : status === 404 ? '요청한 방이나 초대를 찾을 수 없어요.'
            : status === 409 ? '지금은 방이 가득 찼어요.'
            : fallback);
    return Object.assign(new Error(message), { status, code });
}

// 회원 토큰과 로그인 리다이렉트를 사용하지 않는다.
async function request(path, signal, options = {}) {
    const timeout = AbortSignal.timeout(10000);
    const response = await fetch(SERVER + path, {
        ...options,
        credentials: options.credentials ?? 'include',
        cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
    if (response.status === 401) throw Object.assign(new Error('게스트 이용 시간이 끝났어요. 다시 연결해 주세요.'), { status: 401 });
    if (!response.ok) {
        const body = await parseErrorBody(response);
        throw makeHttpError(response.status, body, '서버에 연결할 수 없어요.');
    }
    const result = await response.json();
    if (result?.isSuccess !== true || !result.data) {
        throw makeHttpError(response.status, result, '정보를 불러오지 못했어요.');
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
