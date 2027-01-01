import API from '../../constants/API.js';
import { StompConnectionManager } from './StompConnectionManager.js';
import { RoomPositions } from './RoomPositions.js';
import { RoomStudy } from './RoomStudy.js';
import { clearStudyTimer, seated, studyTimerKey } from '../school/study.js';
import { PUBLIC_LAYOUT_ID } from '../school/plan.js';
import { reconcileMeetingState } from './friendMeeting.js';

export const DEFAULT_SWITCH_TIMEOUT_MS = 12000;

function makeSwitchTimeoutError() {
    return Object.assign(
        new Error('방 전환 응답이 늦어지고 있어요. 현재 방과 자리·시계는 유지되고 있어요.'),
        { code: 'TIMEOUT' }
    );
}

// 클라이언트 플래그는 격리된 로컬 검증 UI 토글일 뿐이며 서버 접근 제어가 아니다.
export function isFriendRoomEnabled() {
    const flag = process.env.NEXT_PUBLIC_ENABLE_FRIEND_ROOM;
    return flag === '1' || flag === 'true';
}

// 공유 주소는 /invite#t=<token> 형태만 사용하며 토큰 원문을 경로·쿼리·로그에 남기지 않는다.
export function buildInviteUrl(origin, inviteToken) {
    const token = typeof inviteToken === 'string' ? inviteToken.trim() : '';
    if (!token) throw new Error('초대 토큰을 확인할 수 없어요.');
    const base = String(origin || '').replace(/\/+$/, '');
    return base + '/invite#t=' + encodeURIComponent(token);
}

export function parseInviteInput(raw) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) return '';
    if (text.includes('#')) {
        const hash = text.slice(text.indexOf('#') + 1);
        const params = new URLSearchParams(hash);
        const fromHash = params.get('t')?.trim();
        if (fromHash) return fromHash;
    }
    if (text.startsWith('t=')) {
        const fromParam = new URLSearchParams(text).get('t')?.trim();
        if (fromParam) return fromParam;
    }
    return '';
}

export function isFriendRoomMeta(room) {
    if (!room) return false;
    return room.roomKind === 'FRIEND'
        || (typeof room.layoutId === 'string' && room.layoutId.startsWith('club-solo-v1-'));
}

export function normalizeRoomMeta(base = {}, joinData = {}, monoNow = performance.now()) {
    const roomId = joinData?.roomId || base?.roomId || '';
    const roomName = joinData?.name || base?.name || base?.roomName || '친구 방';
    const maxParticipants = Number.isInteger(joinData?.maxParticipants)
        ? joinData.maxParticipants
        : (Number.isInteger(base?.maxParticipants) ? base.maxParticipants : (base?.roomMaximumPersonCnt ?? 40));
    const layoutId = joinData?.layoutId || base?.layoutId || PUBLIC_LAYOUT_ID;
    const roomKind = joinData?.roomKind || base?.roomKind || (layoutId.startsWith('club-solo-v1-') ? 'FRIEND' : 'PUBLIC');
    const hasJoinMeeting = Boolean(joinData && (
        Object.hasOwn(joinData, 'meetingState')
        || Object.hasOwn(joinData, 'meetingEndsAt')
        || Object.hasOwn(joinData, 'meetingId')
        || Object.hasOwn(joinData, 'retainUntil')
    ));
    const meetingId = hasJoinMeeting ? (joinData.meetingId ?? null) : (base?.meetingId ?? null);
    const meetingEndsAt = hasJoinMeeting ? (joinData.meetingEndsAt ?? null) : (base?.meetingEndsAt ?? null);
    const retainUntil = hasJoinMeeting ? (joinData.retainUntil ?? null) : (base?.retainUntil ?? null);
    const meetingState = hasJoinMeeting
        ? (joinData.meetingState ?? (meetingEndsAt ? 'ACTIVE' : (retainUntil ? 'RETAINED' : null)))
        : (base?.meetingState ?? (roomKind === 'FRIEND' && meetingEndsAt ? 'ACTIVE' : null));
    const durationHours = joinData?.durationHours ?? base?.durationHours ?? null;
    const hasJoinServerNow = Boolean(joinData?.serverNow);
    const serverNow = hasJoinServerNow ? joinData.serverNow : (base?.serverNow ?? null);
    const serverClockReceivedAt = hasJoinServerNow
        ? monoNow
        : (base?.serverNow && Number.isFinite(base?.serverClockReceivedAt)
            ? base.serverClockReceivedAt
            : (serverNow ? monoNow : null));
    const currentCount = Number.isInteger(base?.roomCurrentPersonCnt)
        ? base.roomCurrentPersonCnt
        : (Number.isInteger(joinData?.count) ? joinData.count : 1);
    const isOwner = typeof joinData?.isOwner === 'boolean'
        ? joinData.isOwner
        : (typeof base?.isOwner === 'boolean' ? base.isOwner : null);
    const normalized = {
        ...base,
        roomId,
        roomName,
        name: roomName,
        roomKind,
        layoutId,
        maxParticipants,
        roomMaximumPersonCnt: maxParticipants,
        roomCurrentPersonCnt: currentCount,
        durationHours,
        meetingId,
        meetingState,
        meetingEndsAt,
        retainUntil,
        serverNow,
        serverClockReceivedAt,
        isOwner
    };
    delete normalized.recoveryCode;
    delete normalized.recovery_code;
    return normalized;
}

// 초대 토큰 해시(#t=...)를 현재 /invite 히스토리에서 먼저 제거해 App Router 전환과 경로 경합을 피한다.
export function navigateFromInvite(router, nextPath, historyObj = typeof window !== 'undefined' ? window.history : null) {
    historyObj?.replaceState?.(null, '', '/invite');
    router.replace(nextPath);
}

// 새 방의 최종 입장·동기화가 완전히 끝날 때까지 기존 방 연결을 건드리지 않는다.
export async function connectRoomSession({
    roomId,
    userId,
    inviteToken = null,
    baseRoom = null,
    signal,
    onClose,
    onCount,
    onExpired,
    onMeetingEvent,
    createConnection = () => new StompConnectionManager({ guest: true }),
    createStudy = (conn, uid) => new RoomStudy(conn, uid),
    createPositions = (conn, uid, fail, opts) => new RoomPositions(conn, uid, fail, opts)
}) {
    signal?.throwIfAborted();
    const listeners = { onClose, onCount, onExpired, onMeetingEvent };
    const connection = createConnection();
    let settled = false;
    const abortHandler = () => {
        if (!settled) connection.detach();
    };
    signal?.addEventListener('abort', abortHandler, { once: true });

    try {
        await connection.connect(error => {
            if (settled) listeners.onClose?.(error, connection);
        });
        signal?.throwIfAborted();
        const joinPayload = inviteToken ? { inviteToken } : {};
        const joinData = await connection.joinRoom(roomId, userId, joinPayload);
        signal?.throwIfAborted();

        let room = normalizeRoomMeta(baseRoom || { roomId }, joinData);
        const study = createStudy(connection, userId);
        const positions = createPositions(connection, userId, error => {
            if (settled) listeners.onClose?.(error, connection);
        }, {
            canRetryMove: () => {
                const { me, pending } = study.snapshot();
                return !seated(me?.state) && pending !== 'SIT';
            },
            onSeated: () => {
                const { me, pending } = study.snapshot();
                if (!seated(me?.state) && !pending) void study.send('SYNC').catch(() => {});
            }
        });

        let lastCount;
        const reportCount = () => {
            if (!positions.ready) return;
            const size = positions.players.size;
            if (lastCount === size) return;
            lastCount = size;
            listeners.onCount?.(size, connection);
        };

        if (isFriendRoomMeta(room)) {
            connection.subscribe(API.METAVERSE.TOPIC_MEETING(room.roomId), data => {
                if (!settled) {
                    room = reconcileMeetingState(room, data);
                    return;
                }
                listeners.onMeetingEvent?.(data, connection);
            });
        } else {
            connection.subscribe(API.METAVERSE.TOPIC_EXPIRATION(room.roomId), () => {
                if (settled) listeners.onExpired?.(new Error('자습실 이용 시간이 끝났어요.'), connection);
            });
        }
        study.subscribe(() => {
            if (seated(study.snapshot().me?.state)) positions.clearMoveRetry();
        });
        study.listen();
        await positions.sync({ message: reportCount, update: reportCount, leave: reportCount });
        signal?.throwIfAborted();
        await study.send('SYNC');
        signal?.throwIfAborted();

        settled = true;
        signal?.removeEventListener('abort', abortHandler);
        if (joinData.message === 'OK') {
            clearStudyTimer(studyTimerKey(roomId, userId));
        }
        lastCount = positions.players.size;
        return {
            connection,
            positions,
            study,
            joinData,
            room: { ...room, roomCurrentPersonCnt: lastCount },
            bind(nextListeners = {}) {
                listeners.onClose = nextListeners.onClose;
                listeners.onCount = nextListeners.onCount;
                listeners.onExpired = nextListeners.onExpired;
                listeners.onMeetingEvent = nextListeners.onMeetingEvent;
            }
        };
    } catch (error) {
        signal?.removeEventListener('abort', abortHandler);
        connection.detach();
        throw error;
    }
}

// 기존 방(current)을 살려둔 채 새 방 최종 입장을 시도하고, 성공 후에만 이전 연결을 분리한다.
export async function switchRoomSession({ current, timeoutMs = DEFAULT_SWITCH_TIMEOUT_MS, signal, ...target }) {
    const controller = new AbortController();
    let timedOut = false;
    const timeoutTimer = Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, timeoutMs)
        : null;
    const combinedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
        const next = await connectRoomSession({ ...target, signal: combinedSignal });
        if (combinedSignal.aborted) {
            next.connection.detach();
            throw timedOut ? makeSwitchTimeoutError() : new DOMException('방 전환이 취소됐어요.', 'AbortError');
        }
        if (current?.connection && current.connection !== next.connection) {
            // BE가 새 방 JOIN 성공 시 이전 방을 원자적으로 정리하므로 LEAVE를 선행·중복 전송하지 않는다.
            current.connection.detach();
        }
        return next;
    } catch (error) {
        if (timedOut) throw makeSwitchTimeoutError();
        throw error;
    } finally {
        if (timeoutTimer !== null) clearTimeout(timeoutTimer);
    }
}

// 방 전환 중 구연결 이벤트 경합과 외부 취소·이탈 시 펜딩 소켓 정리를 일관되게 조율한다.
export function createRoomSessionController({ signal, onCommit, onError, onCount, onMeetingEvent } = {}) {
    let activeSession = null;
    let switching = null;

    const abortSwitch = () => {
        if (!switching) return;
        switching.controller.abort();
    };

    const detach = () => {
        abortSwitch();
        const current = activeSession;
        activeSession = null;
        current?.connection?.detach();
    };

    const disconnect = () => {
        abortSwitch();
        const current = activeSession;
        activeSession = null;
        current?.connection?.disconnect();
    };

    const handleConnectionError = (connection, error) => {
        if (signal?.aborted) return;
        if (connection && activeSession?.connection !== connection) return;
        if (connection && switching?.fromConnection === connection) {
            switching.deferredError = error;
            return;
        }
        detach();
        onError?.(error);
    };

    const handleCount = (connection, size) => {
        if (signal?.aborted || (connection && activeSession?.connection !== connection)) return;
        onCount?.(size);
    };

    const handleMeetingEvent = (connection, event) => {
        if (signal?.aborted || (connection && activeSession?.connection !== connection)) return;
        onMeetingEvent?.(event, connection);
    };

    const switchRoom = async ({
        roomId,
        inviteToken,
        baseRoom,
        signal: callerSignal,
        timeoutMs = DEFAULT_SWITCH_TIMEOUT_MS,
        ...connectOpts
    }) => {
        const current = activeSession;
        const guest = current?.guest;
        if (!guest?.guestId) throw new Error('게스트 정보를 확인할 수 없어요.');

        let carriedError = null;
        if (switching) {
            if (switching.fromConnection === current.connection && switching.deferredError) {
                carriedError = switching.deferredError;
            }
            switching.controller.abort();
        }

        const switchController = new AbortController();
        let timedOut = false;
        const timeoutTimer = Number.isFinite(timeoutMs) && timeoutMs > 0
            ? setTimeout(() => {
                timedOut = true;
                switchController.abort();
            }, timeoutMs)
            : null;
        const signals = [switchController.signal];
        if (signal) signals.push(signal);
        if (callerSignal) signals.push(callerSignal);
        const combinedSignal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);
        const entry = { fromConnection: current.connection, deferredError: carriedError, controller: switchController };
        switching = entry;

        try {
            const next = await connectRoomSession({
                roomId,
                userId: guest.guestId,
                inviteToken,
                baseRoom,
                signal: combinedSignal,
                onClose: (err, conn) => handleConnectionError(conn, err),
                onExpired: (err, conn) => handleConnectionError(conn, err),
                onCount: (size, conn) => handleCount(conn, size),
                onMeetingEvent: (event, conn) => handleMeetingEvent(conn, event),
                ...connectOpts
            });
            if (combinedSignal.aborted || activeSession !== current) {
                next.connection.detach();
                throw timedOut ? makeSwitchTimeoutError() : new DOMException('방 전환이 취소됐어요.', 'AbortError');
            }
            if (current?.connection && current.connection !== next.connection) {
                // BE가 새 방 JOIN 성공 시 이전 방을 원자적으로 정리하므로 LEAVE를 선행·중복 전송하지 않는다.
                current.connection.detach();
            }
            const committed = { ...next, guest };
            if (committed.room?.meetingState === 'RETAINED') {
                committed.connection?.detach?.();
                activeSession = null;
                if (switching === entry) switching = null;
                onCommit?.(committed);
                return committed.room;
            }
            activeSession = committed;
            if (switching === entry) switching = null;
            onCommit?.(committed);
            return committed.room;
        } catch (error) {
            const deferred = switching === entry ? entry.deferredError : null;
            if (switching === entry) switching = null;
            if (deferred && !signal?.aborted && activeSession?.connection === current.connection) {
                handleConnectionError(current.connection, deferred);
            }
            if (timedOut) throw makeSwitchTimeoutError();
            throw error;
        } finally {
            if (timeoutTimer !== null) clearTimeout(timeoutTimer);
        }
    };

    return {
        getSession: () => activeSession,
        setSession: session => { activeSession = session; },
        handleConnectionError,
        handleCount,
        handleMeetingEvent,
        abortSwitch,
        detach,
        disconnect,
        switchRoom
    };
}
