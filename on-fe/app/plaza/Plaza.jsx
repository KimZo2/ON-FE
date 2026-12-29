'use client';

import Link from 'next/link';
import Image from 'next/image';
import { usePublicRoom } from '@/hooks/room/usePublicRoom';
import styles from './plaza.module.css';
import Schoolyard from './Schoolyard';

const avatars = { 1: 'yellow', 2: 'red', 3: 'blue' };

function Icon({ name }) {
    const paths = {
        back: 'M20 12H4m7-7-7 7 7 7',
        people: 'M15 20v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M16 4a3.5 3.5 0 0 1 0 6.5M18 14a5 5 0 0 1 4 5v1',
        retry: 'M3 4v6h6m-6 0a9 9 0 1 1 1 7'
    };
    return (
        <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d={paths[name]} />
        </svg>
    );
}

export default function Plaza({ roomId }) {
    const { guest, room, joined, error, retry } = usePublicRoom(roomId);
    const color = avatars[guest?.avatar] || 'yellow';
    if (!roomId) {
        return <Schoolyard guest={guest} room={room} color={color} error={error} retry={retry} />;
    }
    const avatar = '/plaza/stand-' + color + '.webp';

    return (
        <main className={styles.screen} lang="ko">
            <div className={joined ? styles.study : styles.school}>
                {guest && (
                    <div className={styles.character}>
                        <span>나</span>
                        <Image src={avatar} alt={guest.nickname + ' 감자'} width={115} height={128} unoptimized />
                    </div>
                )}
            </div>
            <header className={styles.header}>
                <h1>
                    <Link href="/plaza" aria-label="학교 앞 광장으로 돌아가기" className={styles.brand}>ON</Link>
                    {joined ? room.roomName : '학교 앞 광장'}
                </h1>
                {guest && (
                    <div className={styles.profile}>
                        <Image src={avatar} alt="" width={40} height={44} unoptimized />
                        {guest.nickname}
                    </div>
                )}
            </header>
            <section className={styles.panel} aria-label="자습실 입장">
                <div role={error ? 'alert' : 'status'} className={styles.status}>
                    {error || (joined ? (
                        <>
                            <Icon name="people" />
                            <span>입장 완료</span>
                            <strong>{room.roomCurrentPersonCnt} / {room.roomMaximumPersonCnt}명</strong>
                        </>
                    ) : '자습실에 입장하고 있어요…')}
                </div>
                {error && (
                    <button onClick={retry} className={styles.primary}><Icon name="retry" />다시 시도</button>
                )}
                <Link href="/plaza" replace className={styles.back}>
                    <Icon name="back" />광장으로
                </Link>
            </section>
        </main>
    );
}
