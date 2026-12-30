import { useCallback, useEffect, useRef, useState } from 'react';
import { enterPublicRoom, getPublicRooms } from '@/apis/client/guestService';
import { StompConnectionManager } from '@/services/connection/StompConnectionManager';
import { guestForDocument } from '@/services/connection/guestVisit';
import { RoomStudy } from '@/services/connection/RoomStudy';
import { clearStudyTimer, seated, studyTimerKey } from '@/services/school/study';
import { RoomPositions } from '@/services/connection/RoomPositions';
import API from '@/constants/API';

const initial = { guest: null, room: null, rooms: [], positions: null, study: null, error: '' };

export function usePublicRoom(roomId, automatic) {
    const [state, setState] = useState(initial);
    const [attempt, setAttempt] = useState({ manual: false });
    const retry = () => setAttempt({ manual: true });
    const destination = useRef({ roomId, automatic });
    const refresh = useRef(null);
    const exit = useRef(null);
    const leave = useCallback(() => exit.current?.(), []);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        const connection = new StompConnectionManager({ guest: true });
        let revision = 0;

        const close = () => {
            controller.abort();
            connection.detach();
        };
        exit.current = () => {
            controller.abort();
            connection.disconnect();
        };

        const fail = error => {
            if (signal.aborted) return;
            close();
            const message = error.name === 'TimeoutError' ? '응답이 늦어지고 있어요.'
                : error instanceof TypeError || error instanceof SyntaxError ? '서버에 연결할 수 없어요.'
                : error.message;
            setState(previous => ({ ...previous, positions: null, study: null, error: message }));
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

        const start = async () => {
            setState(initial);
            const guest = await guestForDocument(signal, attempt);
            if (signal.aborted) return;
            setState({ ...initial, guest });
            if (!roomId) {
                refresh.current = refreshList;
                return refreshList();
            }

            const target = destination.current;
            const room = await enterPublicRoom(signal, target.roomId, target.automatic, async candidate => {
                signal.throwIfAborted();
                setState({ ...initial, guest, room: candidate });
                await connection.connect(fail);
                signal.throwIfAborted();
                const { message } = await connection.joinRoom(candidate.roomId, guest.guestId);
                // OK는 새로운 참여다. 기존 참여를 복원한 ALREADY에서만 로컬 타이머를 이어간다.
                if (message === 'OK') clearStudyTimer(studyTimerKey(candidate.roomId, guest.guestId));
            });
            if (signal.aborted) return;
            // 재접속과 새로고침은 처음 승인받은 방에만 연결한다.
            destination.current = { roomId: room.roomId, automatic: false };
            if (target.automatic) window.history.replaceState(null, '', '/plaza/' + encodeURIComponent(room.roomId));
            const study = new RoomStudy(connection, guest.guestId);
            const positions = new RoomPositions(connection, guest.guestId, fail, {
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
            const count = () => {
                if (!positions.ready || signal.aborted) return;
                const size = positions.players.size;
                if (lastCount === size) return;
                lastCount = size;
                setState(prev => ({ ...prev, room: { ...room, roomCurrentPersonCnt: size } }));
            };
            connection.subscribe(API.METAVERSE.TOPIC_EXPIRATION(room.roomId),
                () => fail(new Error('자습실 이용 시간이 끝났어요.')));
            study.subscribe(() => {
                if (seated(study.snapshot().me?.state)) positions.clearMoveRetry();
            });
            study.listen();
            await positions.sync({ message: count, update: count, leave: count });
            await study.send('SYNC');
            if (!signal.aborted) {
                lastCount = positions.players.size;
                setState({ ...initial, guest, room: { ...room, roomCurrentPersonCnt: lastCount }, positions, study });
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
            exit.current();
            exit.current = null;
        };
    }, [roomId, attempt]);

    return { ...state, retry, leave, refreshRooms: () => refresh.current?.() };
}
