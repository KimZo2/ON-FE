'use client';

import Link from 'next/link';
import { usePublicRoom } from '@/hooks/room/usePublicRoom';
import Schoolyard from './Schoolyard';
import SchoolRoom from './SchoolRoom';
import s from './plaza.module.css';

const avatars = { 1: 'yellow', 2: 'red', 3: 'blue' };

export default function Plaza({ roomId, automatic }) {
    const state = usePublicRoom(roomId, automatic);
    const { guest, room, positions, study, error, retry, leave, switchRoom } = state;

    if (!roomId) return <Schoolyard {...state} color={avatars[guest?.avatar] || 'yellow'} />;
    if (positions) return <SchoolRoom positions={positions} study={study} room={room} leave={leave} switchRoom={switchRoom} />;

    return (
        <main className={s.screen} lang="ko">
            <section className={s.panel} aria-label="자습실 입장">
                <h1>{room?.roomName || '학교 앞 광장'}</h1>
                <p role={error ? 'alert' : 'status'}>{error || '자습실에 입장하고 있어요…'}</p>
                {error && <button onClick={retry}>다시 시도</button>}
                <Link href="/plaza" replace onClick={leave}>광장으로</Link>
            </section>
        </main>
    );
}
