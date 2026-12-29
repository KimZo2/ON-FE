const SERVER = process.env.NEXT_PUBLIC_BE_SERVER_URL || '';

// 회원 토큰과 로그인 리다이렉트를 사용하지 않는다.
async function request(path, signal, options = {}) {
    const timeout = AbortSignal.timeout(10000);
    const response = await fetch(SERVER + path, {
        ...options,
        credentials: 'include',
        cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
    if (response.status === 401) throw new Error('게스트 이용 시간이 끝났어요. 다시 연결해 주세요.');
    if (!response.ok) throw new Error('서버에 연결할 수 없어요.');
    const result = await response.json();
    if (result?.isSuccess !== true || !result.data) throw new Error('정보를 불러오지 못했어요.');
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
