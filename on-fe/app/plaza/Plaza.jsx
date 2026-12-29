'use client';

import Link from 'next/link';
import Image from 'next/image';
import { usePublicRoom } from '@/hooks/room/usePublicRoom';
import styles from './plaza.module.css';

const avatars = { 1: 'yellow', 2: 'red', 3: 'blue' };

function Icon({ name }) {
    const paths = {
        book: 'M12 6c-3-2-6-2-10-1v15c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1v15',
        arrow: 'M4 12h16m-7-7 7 7-7 7',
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
    const avatar = '/plaza/stand-' + (avatars[guest?.avatar] || 'yellow') + '.webp';
    const canEnter = !roomId && room && !error;
    const entry = canEnter ? '/plaza/' + encodeURIComponent(room.roomId) : null;
    const full = canEnter && room.roomCurrentPersonCnt >= room.roomMaximumPersonCnt;
    const back = roomId ? '/plaza' : '/';
    const backLabel = roomId ? '광장으로' : '처음으로';

    return (
        <main className={styles.screen} lang="ko">
            <div className={joined ? styles.study : styles.school}>
                {canEnter && (
                    <Link href={entry} className={styles.sign}>
                        <Icon name="book" />
                        <strong>{room.roomName}</strong>
                        <Icon name="arrow" />
                    </Link>
                )}
                {guest && (
                    <div className={styles.character}>
                        <span>나</span>
                        <Image src={avatar} alt={guest.nickname + ' 감자'} width={115} height={128} unoptimized />
                    </div>
                )}
            </div>
            <header className={styles.header}>
                <h1>
                    <Link href={back} aria-label={roomId ? "학교 앞 광장으로 돌아가기" : "ON 첫 화면"} className={styles.brand}>ON</Link>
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
                    {error || (joined || canEnter ? (
                        <>
                            <Icon name="people" />
                            <span>{joined ? '입장 완료' : full ? '현재 만석' : '참여 인원'}</span>
                            <strong>{room.roomCurrentPersonCnt} / {room.roomMaximumPersonCnt}명</strong>
                        </>
                    ) : roomId ? '자습실에 입장하고 있어요…' : '광장을 준비하고 있어요…')}
                </div>
                {canEnter && (
                    <Link href={entry} className={styles.primary}>
                        {full ? '입장 확인' : '입장하기'} <Icon name="arrow" />
                    </Link>
                )}
                {error && (
                    <button onClick={retry} className={styles.primary}><Icon name="retry" />다시 시도</button>
                )}
                {!canEnter && (
                    <Link href={back} replace={Boolean(roomId)} className={styles.back}>
                        <Icon name="back" />{backLabel}
                    </Link>
                )}
            </section>
        </main>
    );
}
