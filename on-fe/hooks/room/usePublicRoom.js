import { useEffect, useState } from 'react';
import { getGuest, getPublicRoom } from '@/apis/client/guestService';
import { StompConnectionManager } from '@/services/connection/StompConnectionManager';
import API from '@/constants/API';

const initial = { guest: null, room: null, joined: false, error: '' };

export function usePublicRoom(roomId) {
    const [state, setState] = useState(initial);
    const [attempt, setAttempt] = useState(0);
    const retry = () => setAttempt(value => value + 1);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        const connection = new StompConnectionManager({ guest: true });
        let revision = 0;
        let available = false;

        const close = () => {
            controller.abort();
            connection.disconnect();
        };

        const fail = error => {
            if (signal.aborted) return;
            close();
            const message = error.name === 'TimeoutError' ? '응답이 늦어지고 있어요.'
                : error instanceof TypeError || error instanceof SyntaxError ? '서버에 연결할 수 없어요.'
                : error.message;
            setState(previous => ({ ...previous, joined: false, error: message }));
        };

        // 이전 조회 결과가 더 최근에 받은 인원 방송을 덮어쓰지 않게 한다.
        const refresh = async () => {
            const request = ++revision;
            try {
                const room = await getPublicRoom(signal, roomId);
                if (request === revision && !signal.aborted) setState(previous => ({ ...previous, room }));
            } catch (error) {
                if (request === revision) fail(error);
            }
        };

        const updateCount = event => {
            if (signal.aborted || (event?.roomId && event.roomId !== roomId)) return;
            if (event?.count == null || !Number.isInteger(Number(event.count))) {
                refresh();
                return;
            }
            revision++;
            setState(previous => ({
                ...previous,
                room: { ...previous.room, roomCurrentPersonCnt: Number(event.count) }
            }));
        };

        const start = async () => {
            setState(initial);
            const guest = await getGuest(signal);
            if (signal.aborted) return;
            setState({ ...initial, guest });
            const room = await getPublicRoom(signal, roomId);
            if (signal.aborted) return;
            setState({ ...initial, guest, room });
            if (roomId) {
                await connection.connect(fail);
                if (signal.aborted) return;
                const response = await connection.joinRoom(roomId, guest.guestId);
                if (signal.aborted) return;
                const { TOPIC_MSG, TOPIC_LEAVE, TOPIC_EXPIRATION } = API.METAVERSE;
                connection.subscribe(TOPIC_MSG(roomId), updateCount);
                connection.subscribe(TOPIC_LEAVE(roomId), updateCount);
                connection.subscribe(TOPIC_EXPIRATION(roomId), () => fail(new Error('자습실 이용 시간이 끝났어요.')));
                setState(previous => ({ ...previous, joined: true }));
                if (response.count != null) updateCount(response);
                // 승인과 방 구독 사이에 바뀐 인원도 확인한다.
                refresh();
            }
            available = true;
        };

        const restore = event => {
            if (event.persisted) retry();
        };
        const onVisibility = () => {
            if (available && !signal.aborted && !document.hidden) refresh();
        };
        start().catch(fail);
        window.addEventListener('pagehide', close);
        window.addEventListener('pageshow', restore);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            window.removeEventListener('pagehide', close);
            window.removeEventListener('pageshow', restore);
            document.removeEventListener('visibilitychange', onVisibility);
            close();
        };
    }, [roomId, attempt]);

    return { ...state, retry };
}
