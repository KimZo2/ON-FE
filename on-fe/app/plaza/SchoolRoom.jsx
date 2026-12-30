import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { loadArt } from '@/services/school/art';
import { mountSchool } from '@/services/school/walk';
import s from './school.module.css';
import StudyPanel from './StudyPanel';
import { clearStudyTimer, studyTimerKey } from '@/services/school/study';

function Icon({ type }) {
    const paths = {
        exit: 'M14 4H5v16h9m-3-8h11m-5-5 5 5-5 5',
        jump: 'M12 16V3m-6 6 6-6 6 6M4 18v3h16v-3',
        left: 'M20 12H4m7-7-7 7 7 7',
        right: 'M4 12h16m-7-7 7 7-7 7',
        map: 'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16M15 5v16',
        people: 'M2 20v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2M16 4a3 3 0 0 1 0 6m2 3a5 5 0 0 1 4 5v2'
    };
    return (
        <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {type === 'people' && <circle cx="9" cy="7" r="3" />}
            <path d={paths[type]} />
        </svg>
    );
}

export default function SchoolRoom({ positions, study, room, leave }) {
    const canvas = useRef(null);
    const controls = useRef(null);
    const [view, setView] = useState(null);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const name = room.roomName;
    const timerKey = studyTimerKey(room.roomId, positions.userId);

    useEffect(() => {
        let active = true;
        loadArt().then(assets => {
            if (active) controls.current = mountSchool(canvas.current, positions, assets, name, setView, study);
        }).catch(() => {
            if (active) setFailed(true);
        });
        return () => {
            active = false;
            controls.current?.destroy();
            controls.current = null;
        };
    }, [positions, name, attempt, study]);

    const place = view?.lounge ? '공용 휴게실' : name;
    const occupants = [...positions.players.values()].map(p => p.nickname).join(', ');
    return (
        <main className={s.school} lang="ko" aria-label={name}>
            <canvas ref={canvas} tabIndex={0} aria-label={place + ' 이동 지도'} aria-describedby="how-to-walk" />
            <header className={s.header}>
                <section className={s.place}>
                    <h1>{place}</h1>
                    <span title={occupants} aria-live="polite">
                        <Icon type="people" />{room.roomCurrentPersonCnt} / {room.roomMaximumPersonCnt}명
                        <span className="sr-only">참여자 {occupants}</span>
                    </span>
                </section>
                <Link href="/plaza" replace onClick={() => { clearStudyTimer(timerKey); leave(); }}><Icon type="exit" />광장으로</Link>
            </header>
            {!view ? (
                <div className={s.notice} role={failed ? 'alert' : 'status'}>
                    {failed ? (
                        <>
                            학교를 표시할 수 없어요.
                            <button onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>다시 시도</button>
                        </>
                    ) : '학교를 불러오고 있어요…'}
                </div>
            ) : (
                <>
                    <StudyPanel study={study} view={view} controls={controls} timerKey={timerKey} />
                    <button className={s.cross} disabled={view.locked} onClick={() => controls.current.cross()}>
                        <Icon type={view.lounge ? 'right' : 'left'} />
                        {view.lounge ? '자습실로 걷기' : '휴게실로 걷기'}
                    </button>
                    <p id="how-to-walk" className={s.hint}>
                        {view.overview ? '바닥을 누르면 그곳으로 걸어가요' : '클릭 · WASD · 방향키로 이동 · E로 착석'}
                    </p>
                    <section className={s.controls} aria-label="지도와 이동">
                        {!view.overview && (
                            <>
                                <button aria-label="축소" disabled={view.zoom === 1} onClick={() => controls.current.scale(-0.25)}>−</button>
                                <button aria-label="확대" disabled={view.zoom === 2} onClick={() => controls.current.scale(0.25)}>+</button>
                            </>
                        )}
                        <button aria-pressed={view.overview} onClick={() => controls.current.toggleMap()}>
                            <Icon type="map" />{view.overview ? '지도 닫기' : '전체 지도'}
                        </button>
                        {!view.overview && (
                            <button className={s.jump} disabled={view.locked} aria-label="점프" aria-keyshortcuts="Space" onClick={() => controls.current.jump()}>
                                <Icon type="jump" />점프<kbd>Space</kbd>
                            </button>
                        )}
                    </section>
                </>
            )}
        </main>
    );
}
