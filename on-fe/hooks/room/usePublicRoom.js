import { useCallback, useEffect, useRef, useState } from 'react';
import { enterPublicRoom, getPublicRooms } from '@/apis/client/guestService';
import { StompConnectionManager } from '@/services/connection/StompConnectionManager';
import { guestForDocument } from '@/services/connection/guestVisit';
import { RoomStudy } from '@/services/connection/RoomStudy';
import { clearStudyTimer, seated, studyTimerKey } from '@/services/school/study';
import { RoomPositions } from '@/services/connection/RoomPositions';
import {
    connectRoomSession,
    createRoomSessionController,
    normalizeRoomMeta
} from '@/services/connection/friendRoom';
import {
    clearLastRoomId,
    consumeActiveRoomTransfer,
    consumePendingEntry,
    saveLastRoomId,
    setPendingEntry
} from '@/services/connection/friendRoomMemory';
import { reconcileMeetingState, resolveEndedReentryError } from '@/services/connection/friendMeeting';
import API from '@/constants/API';

const initial = {
    guest: null,
    room: null,
    rooms: [],
    positions: null,
    study: null,
    error: '',
    meetingEnded: false,
    meetingNotice: '',
    reentering: false,
    reenterSuggestInvite: false
};

function formatError(error) {
    if (error?.name === 'TimeoutError') return '응답이 늦어지고 있어요.';
    if (error instanceof TypeError || error instanceof SyntaxError) return '서버에 연결할 수 없어요.';
    return error?.message || '연결을 확인할 수 없어요.';
}

export function usePublicRoom(roomId, automatic) {
    const [state, setState] = useState(initial);
    const [attempt, setAttempt] = useState({ manual: false, endedRoom: null, reenterMode: null });
    const retry = useCallback(() => setAttempt({ manual: true, endedRoom: null, reenterMode: null }), []);
    const destination = useRef({ roomId, automatic });
    const sessionControllerRef = useRef(null);
    const refresh = useRef(null);
    const exit = useRef(null);
    const leave = useCallback(() => {
        clearLastRoomId();
        exit.current?.();
    }, []);

    const switchRoom = useCallback(async ({ roomId: nextRoomId, inviteToken, baseRoom, signal: callerSignal }) => {
        const controller = sessionControllerRef.current;
        if (!controller) throw new Error('방 연결을 확인할 수 없어요.');
        return controller.switchRoom({ roomId: nextRoomId, inviteToken, baseRoom, signal: callerSignal });
    }, []);

    const updateMeeting = useCallback((incoming, { notice = '' } = {}) => {
        if (!incoming) return;
        const sessionController = sessionControllerRef.current;
        const currentSession = sessionController?.getSession?.();
        const currentRoom = currentSession?.room;
        if (currentRoom) {
            const nextRoom = reconcileMeetingState(currentRoom, incoming);
            if (nextRoom === currentRoom && !notice) return;
            if (nextRoom.meetingState === 'RETAINED') {
                if (currentSession.guest?.guestId && nextRoom.roomId) {
                    clearStudyTimer(studyTimerKey(nextRoom.roomId, currentSession.guest.guestId));
                }
                sessionController.detach();
                setState(prev => ({
                    ...prev,
                    room: nextRoom,
                    positions: null,
                    study: null,
                    error: '',
                    meetingEnded: true,
                    meetingNotice: ''
                }));
                return;
            }
            currentSession.room = nextRoom;
            setState(prev => ({
                ...prev,
                room: nextRoom,
                meetingNotice: notice || prev.meetingNotice
            }));
            return;
        }
        setState(prev => {
            if (!prev.room) return prev;
            const nextRoom = reconcileMeetingState(prev.room, incoming);
            if (nextRoom === prev.room && !notice) return prev;
            if (nextRoom.meetingState === 'RETAINED') {
                return {
                    ...prev,
                    room: nextRoom,
                    positions: null,
                    study: null,
                    error: '',
                    meetingEnded: true,
                    meetingNotice: ''
                };
            }
            return {
                ...prev,
                room: nextRoom,
                meetingNotice: notice || prev.meetingNotice
            };
        });
    }, []);

    const reenterAsHost = useCallback((baseRoom = null) => {
        const targetId = destination.current?.roomId || roomId;
        if (!targetId) return;
        setAttempt({
            manual: true,
            endedRoom: baseRoom || { roomId: targetId },
            reenterMode: 'host'
        });
    }, [roomId]);

    const reenterWithInvite = useCallback((inviteToken, baseRoom = null) => {
        const targetId = destination.current?.roomId || roomId;
        if (!targetId) return;
        const endedRoom = baseRoom || { roomId: targetId };
        if (inviteToken) {
            setPendingEntry(targetId, {
                room: endedRoom,
                inviteToken
            });
        }
        setAttempt({ manual: true, endedRoom, reenterMode: 'invite' });
    }, [roomId]);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        let revision = 0;
        const activeRoomId = destination.current?.roomId || roomId;
        const preservedEndedRoom = attempt.endedRoom && attempt.endedRoom.roomId === activeRoomId
            ? attempt.endedRoom
            : null;
        const reenterMode = preservedEndedRoom ? attempt.reenterMode : null;

        const sessionController = createRoomSessionController({
            signal,
            onCommit: committed => {
                destination.current = { roomId: committed.room.roomId, automatic: false };
                saveLastRoomId(committed.room.roomId);
                window.history.replaceState(null, '', '/plaza/' + encodeURIComponent(committed.room.roomId));
                if (committed.room?.meetingState === 'RETAINED') {
                    controller.abort();
                    sessionController.detach();
                    if (committed.guest?.guestId && committed.room.roomId) {
                        clearStudyTimer(studyTimerKey(committed.room.roomId, committed.guest.guestId));
                    }
                    setState({
                        ...initial,
                        guest: committed.guest,
                        room: committed.room,
                        meetingEnded: true
                    });
                    return;
                }
                setState({
                    ...initial,
                    guest: committed.guest,
                    room: committed.room,
                    positions: committed.positions,
                    study: committed.study
                });
            },
            onError: error => {
                controller.abort();
                setState(previous => ({ ...previous, positions: null, study: null, error: formatError(error) }));
            },
            onCount: size => {
                setState(prev => prev.room ? { ...prev, room: { ...prev.room, roomCurrentPersonCnt: size } } : prev);
            },
            onMeetingEvent: event => {
                if (!event || signal.aborted) return;
                const currentSession = sessionController.getSession();
                const currentRoom = currentSession?.room;
                if (!currentRoom) return;
                const nextRoom = reconcileMeetingState(currentRoom, event);
                if (nextRoom === currentRoom) return;
                if (nextRoom.meetingState === 'RETAINED') {
                    controller.abort();
                    sessionController.detach();
                    if (currentSession.guest?.guestId && nextRoom.roomId) {
                        clearStudyTimer(studyTimerKey(nextRoom.roomId, currentSession.guest.guestId));
                    }
                    setState(prev => ({
                        ...prev,
                        room: nextRoom,
                        positions: null,
                        study: null,
                        error: '',
                        meetingEnded: true,
                        meetingNotice: ''
                    }));
                    return;
                }
                const extended = event.type === 'EXTENDED' && nextRoom.meetingEndsAt !== currentRoom.meetingEndsAt;
                currentSession.room = nextRoom;
                setState(prev => ({
                    ...prev,
                    room: nextRoom,
                    meetingNotice: extended ? '모임이 2시간 연장되었어요.' : prev.meetingNotice
                }));
            }
        });
        sessionControllerRef.current = sessionController;

        const close = () => {
            controller.abort();
            sessionController.detach();
        };
        exit.current = () => {
            controller.abort();
            sessionController.disconnect();
        };

        const fail = error => {
            if (signal.aborted) return;
            close();
            if (preservedEndedRoom) {
                const resolved = resolveEndedReentryError(error, reenterMode);
                setState(previous => ({
                    ...previous,
                    room: preservedEndedRoom,
                    positions: null,
                    study: null,
                    meetingEnded: true,
                    reentering: false,
                    error: resolved.message,
                    reenterSuggestInvite: resolved.openInviteForm
                }));
                return;
            }
            setState(previous => ({ ...previous, positions: null, study: null, reentering: false, error: formatError(error) }));
        };

        const refreshList = async () => {
            const request = ++revision;
            try {
                const rooms = await getPublicRooms(signal);
                if (request !== revision || signal.aborted) return;
                setState(previous => ({ ...previous, rooms, room: rooms[0] }));
            } catch (error) {
                if (request === revision) fail(error);
            }
        };

        const attachCountAndExpiration = (connection, room, positions, guest) => {
            let lastCount = positions.players.size;
            const updateCount = () => {
                if (!positions.ready || signal.aborted || sessionController.getSession()?.connection !== connection) return;
                const size = positions.players.size;
                if (lastCount === size) return;
                lastCount = size;
                sessionController.handleCount(connection, size);
            };
            connection.subscribe(API.METAVERSE.TOPIC_EXPIRATION(room.roomId),
                () => sessionController.handleConnectionError(connection, new Error('자습실 이용 시간이 끝났어요.')));
            sessionController.setSession({ connection, positions, room, guest });
            saveLastRoomId(room.roomId);
            return updateCount;
        };

        const start = async () => {
            const transferred = activeRoomId ? consumeActiveRoomTransfer(activeRoomId) : null;
            if (transferred && (transferred.room?.meetingState === 'RETAINED' || transferred.connection?.isStompConnected?.())) {
                const { guest, connection, positions, study, room } = transferred;
                if (room?.meetingState === 'RETAINED') {
                    connection?.detach?.();
                    if (guest?.guestId && room.roomId) clearStudyTimer(studyTimerKey(room.roomId, guest.guestId));
                    setState({ ...initial, guest, room, meetingEnded: true });
                    return;
                }
                transferred.bind?.({
                    onClose: (err, conn) => sessionController.handleConnectionError(conn || connection, err),
                    onExpired: (err, conn) => sessionController.handleConnectionError(conn || connection, err),
                    onCount: (size, conn) => sessionController.handleCount(conn || connection, size),
                    onMeetingEvent: (event, conn) => sessionController.handleMeetingEvent(conn || connection, event)
                });
                destination.current = { roomId: room.roomId, automatic: false };
                sessionController.setSession({ connection, positions, study, room, guest });
                saveLastRoomId(room.roomId);
                setState({ ...initial, guest, room, positions, study });
                return;
            }

            if (preservedEndedRoom) {
                setState(prev => ({
                    ...initial,
                    guest: prev.guest,
                    room: preservedEndedRoom,
                    meetingEnded: true,
                    reentering: true,
                    reenterSuggestInvite: reenterMode === 'invite'
                }));
            } else {
                setState(initial);
            }
            const guest = await guestForDocument(signal, attempt);
            if (signal.aborted) return;
            if (preservedEndedRoom) {
                setState(prev => ({ ...prev, guest }));
            } else {
                setState({ ...initial, guest });
            }
            if (!activeRoomId) {
                refresh.current = refreshList;
                return refreshList();
            }

            const target = destination.current;
            const pendingFriend = consumePendingEntry(target.roomId);

            const enterDirect = async (baseRoom, inviteToken = null) => {
                const session = await connectRoomSession({
                    roomId: target.roomId,
                    userId: guest.guestId,
                    inviteToken,
                    baseRoom,
                    signal,
                    onClose: (err, conn) => sessionController.handleConnectionError(conn, err),
                    onExpired: (err, conn) => sessionController.handleConnectionError(conn, err),
                    onCount: (size, conn) => sessionController.handleCount(conn, size),
                    onMeetingEvent: (event, conn) => sessionController.handleMeetingEvent(conn, event)
                });
                if (signal.aborted) {
                    session.connection.detach();
                    return;
                }
                if (session.room?.meetingState === 'RETAINED') {
                    session.connection.detach();
                    clearStudyTimer(studyTimerKey(session.room.roomId, guest.guestId));
                    setState({ ...initial, guest, room: session.room, meetingEnded: true });
                    return;
                }
                destination.current = { roomId: session.room.roomId, automatic: false };
                sessionController.setSession({ ...session, guest });
                saveLastRoomId(session.room.roomId);
                setState({ ...initial, guest, room: session.room, positions: session.positions, study: session.study });
            };

            if (!target.automatic && pendingFriend) {
                await enterDirect(pendingFriend.room, pendingFriend.inviteToken);
                return;
            }

            if (!target.automatic) {
                let publicMatch = null;
                try {
                    const publicRooms = await getPublicRooms(signal);
                    publicMatch = publicRooms.find(item => item.roomId === target.roomId) || null;
                } catch (error) {
                    if (signal.aborted || error.status === 401) throw error;
                }
                if (!publicMatch) {
                    await enterDirect({ roomId: target.roomId });
                    return;
                }
            }

            const connection = new StompConnectionManager({ guest: true });
            const failConnection = err => sessionController.handleConnectionError(connection, err);
            sessionController.setSession({ connection, guest });
            let joinData = null;
            const room = await enterPublicRoom(signal, target.roomId, target.automatic, async candidate => {
                signal.throwIfAborted();
                setState({ ...initial, guest, room: candidate });
                await connection.connect(failConnection);
                signal.throwIfAborted();
                joinData = await connection.joinRoom(candidate.roomId, guest.guestId);
                // OK는 새로운 참여다. 기존 참여를 복원한 ALREADY에서만 로컬 타이머를 이어간다.
                if (joinData.message === 'OK') clearStudyTimer(studyTimerKey(candidate.roomId, guest.guestId));
            });
            if (signal.aborted) return;
            const normalizedRoom = normalizeRoomMeta(room, joinData);
            // 재접속과 새로고침은 처음 승인받은 방에만 연결한다.
            destination.current = { roomId: normalizedRoom.roomId, automatic: false };
            if (target.automatic) window.history.replaceState(null, '', '/plaza/' + encodeURIComponent(normalizedRoom.roomId));
            const study = new RoomStudy(connection, guest.guestId);
            const positions = new RoomPositions(connection, guest.guestId, failConnection, {
                canRetryMove: () => {
                    const { me, pending } = study.snapshot();
                    return !seated(me?.state) && pending !== 'SIT';
                },
                onSeated: () => {
                    const { me, pending } = study.snapshot();
                    if (!seated(me?.state) && !pending) void study.send('SYNC').catch(() => {});
                }
            });
            const count = attachCountAndExpiration(connection, normalizedRoom, positions, guest);
            study.subscribe(() => {
                if (seated(study.snapshot().me?.state)) positions.clearMoveRetry();
            });
            study.listen();
            await positions.sync({ message: count, update: count, leave: count });
            await study.send('SYNC');
            if (!signal.aborted) {
                const size = positions.players.size;
                sessionController.setSession({ connection, positions, study, room: { ...normalizedRoom, roomCurrentPersonCnt: size }, guest });
                setState({ ...initial, guest, room: { ...normalizedRoom, roomCurrentPersonCnt: size }, positions, study });
            }
        };

        const restore = event => {
            if (!event.persisted) return;
            // 이전 탭이 돌아왔다고 새 탭의 연결을 자동으로 다시 가져오지 않는다.
            if (destination.current?.roomId || roomId) {
                setState(prev => prev.meetingEnded
                    ? prev
                    : ({ ...prev, positions: null, study: null, error: '방에 다시 연결해 주세요.' }));
            } else {
                setAttempt({ manual: false });
            }
        };
        const onVisibility = () => {
            if (!signal.aborted && !document.hidden) refresh.current?.();
        };
        start().catch(fail);
        window.addEventListener('pagehide', close);
        window.addEventListener('pageshow', restore);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            window.removeEventListener('pagehide', close);
            window.removeEventListener('pageshow', restore);
            document.removeEventListener('visibilitychange', onVisibility);
            refresh.current = null;
            if (sessionControllerRef.current === sessionController) sessionControllerRef.current = null;
            exit.current?.();
            exit.current = null;
        };
    }, [roomId, attempt]);

    return {
        ...state,
        retry,
        leave,
        switchRoom,
        updateMeeting,
        reenterAsHost,
        reenterWithInvite,
        refreshRooms: () => refresh.current?.()
    };
}
