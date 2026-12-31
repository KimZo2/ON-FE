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
    saveLastRoomId
} from '@/services/connection/friendRoomMemory';
import API from '@/constants/API';

const initial = { guest: null, room: null, rooms: [], positions: null, study: null, error: '' };

function formatError(error) {
    if (error?.name === 'TimeoutError') return '응답이 늦어지고 있어요.';
    if (error instanceof TypeError || error instanceof SyntaxError) return '서버에 연결할 수 없어요.';
    return error?.message || '연결을 확인할 수 없어요.';
}

export function usePublicRoom(roomId, automatic) {
    const [state, setState] = useState(initial);
    const [attempt, setAttempt] = useState({ manual: false });
    const retry = () => setAttempt({ manual: true });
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

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        let revision = 0;

        const sessionController = createRoomSessionController({
            signal,
            onCommit: committed => {
                destination.current = { roomId: committed.room.roomId, automatic: false };
                saveLastRoomId(committed.room.roomId);
                window.history.replaceState(null, '', '/plaza/' + encodeURIComponent(committed.room.roomId));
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
            setState(previous => ({ ...previous, positions: null, study: null, error: formatError(error) }));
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
            const transferred = roomId ? consumeActiveRoomTransfer(roomId) : null;
            if (transferred && transferred.connection?.isStompConnected?.()) {
                const { guest, connection, positions, study, room } = transferred;
                transferred.bind?.({
                    onClose: (err, conn) => sessionController.handleConnectionError(conn || connection, err),
                    onExpired: (err, conn) => sessionController.handleConnectionError(conn || connection, err),
                    onCount: (size, conn) => sessionController.handleCount(conn || connection, size)
                });
                destination.current = { roomId: room.roomId, automatic: false };
                sessionController.setSession({ connection, positions, study, room, guest });
                saveLastRoomId(room.roomId);
                setState({ ...initial, guest, room, positions, study });
                return;
            }

            setState(initial);
            const guest = await guestForDocument(signal, attempt);
            if (signal.aborted) return;
            setState({ ...initial, guest });
            if (!roomId) {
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
                    onCount: (size, conn) => sessionController.handleCount(conn, size)
                });
                if (signal.aborted) {
                    session.connection.detach();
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
            if (roomId) setState(prev => ({ ...prev, positions: null, study: null, error: '방에 다시 연결해 주세요.' }));
            else setAttempt({ manual: false });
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

    return { ...state, retry, leave, switchRoom, refreshRooms: () => refresh.current?.() };
}
