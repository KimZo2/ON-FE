import Image from 'next/image';
import Link from 'next/link';
import { useCallback, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { usePlazaWalk } from '@/hooks/room/usePlazaWalk';
import s from './entry.module.css';

function Logo() {
    return (
        <svg aria-label="ON" role="img" viewBox="0 0 64 44">
            <path fill="currentColor" fillRule="evenodd" d="M8 12h16v3h4v4h3v18h-3v4h-4v3H8v-3H4v-4H1V19h3v-4h4zm4 7v2H9v14h3v2h8v-2h3V21h-3v-2zM35 12h8v4h3v5h3v5h3v4h2V12h8v32h-8v-4h-3v-5h-3v-5h-3v-4h-2v18h-8z" />
            <path fill="#ffdc61" d="M40 3h8v2h3V2h3V0h9v4h-3v3h-6v3h-5V8h-6V6h-3z" />
        </svg>
    );
}

function Icon({ name }) {
    const paths = {
        arrow: 'M3 12h17m-7-7 7 7-7 7',
        book: 'M2 4.5Q7 3 12 6q5-3 10-1.5v15Q17 18 12 21q-5-3-10-1.5zM12 6v15',
        key: 'M14 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5M2 12h13m-5-5 5 5-5 5',
        people: 'M2.5 20v-2.2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5V20M16 4a3.3 3.3 0 0 1 0 6.4m2 2.5a4.6 4.6 0 0 1 3.4 4.6V20'
    };
    return (
        <svg aria-hidden="true" className={s.icon} viewBox="0 0 24 24">
            {name === 'people' && <circle cx="9" cy="7" r="3.3" />}
            <path d={paths[name]} />
        </svg>
    );
}

function Login() {
    return <Link href="/login"><Icon name="key" />회원 로그인</Link>;
}

function Count({ room }) {
    return (
        <span className={s.count}>
            <Icon name="people" />
            {room.roomCurrentPersonCnt} / {room.roomMaximumPersonCnt}명
        </span>
    );
}

// 줄무늬는 모든 사용자에게 동일한 출입증 장식이다.
function Barcode() {
    const stripes = [];
    for (let i = 0; i < 146;) {
        const width = [1, 3, 1, 2, 1, 4, 1][i % 7];
        stripes.push(<rect key={i} x={i} width={width} height="25" />);
        i += width + (i % 3 === 0 ? 1 : 2);
    }
    return <svg aria-hidden="true" className={s.bars} viewBox="0 0 148 25">{stripes}</svg>;
}

function WalkablePlaza({ guest, room, rooms, refreshRooms, color }) {
    const router = useRouter();
    const entering = useRef(false);
    const [choosing, setChoosing] = useState(false);
    const chooseButton = useRef(null);
    const navigate = useCallback((id, automatic) => {
        if (entering.current) return;
        entering.current = true;
        router.push('/plaza/' + encodeURIComponent(id) + (automatic ? '?auto=1' : ''));
    }, [router]);
    const enter = useCallback(() => navigate(room.roomId, true), [room.roomId, navigate]);
    const walk = usePlazaWalk(enter);
    const avatar = '/plaza/stand-' + color + '.webp';
    const full = room.roomCurrentPersonCnt >= room.roomMaximumPersonCnt;
    // 만석이어도 같은 사용자가 새 탭에서 다시 들어갈 수 있다.
    const action = full ? '만석 · 입장 확인' : '들어가기';
    const roomAction = full ? action : '자습실 들어가기';

    return (
        <>
            <div ref={walk.world} className={s.world} data-near={walk.near} data-away={walk.away} onClick={walk.clickFloor}>
                <button type="button" ref={walk.board} className={s.board} onClick={enter}>
                    <span className={s.inscription}>
                        <strong>{room.roomName}</strong>
                        <Count room={room} />
                    </span>
                    <span className={s.go}>{action}<Icon name="arrow" /></span>
                </button>
                <button type="button" className={s.door} tabIndex={walk.away ? -1 : 0} onClick={walk.approach} aria-label="본관 현관으로 걷기" />
                <button type="button" ref={walk.me} className={s.me} aria-haspopup="dialog"
                    aria-label={guest.nickname + ' 내 감자 출입증 보기'} onClick={walk.openPass}>
                    <span>{guest.nickname}</span>
                    <span className={s.sprite} style={{ backgroundImage: 'url(/plaza/walk-' + color + '.webp)' }}>
                        <Image src={avatar} alt="" draggable={false} width={80} height={90} unoptimized />
                    </span>
                </button>
            </div>
            <header className={s.header}>
                <div className={s.brand}><Logo /><h1>아지트</h1></div>
                <button ref={chooseButton} className={s.choose} aria-haspopup="dialog" onClick={() => {
                    setChoosing(true);
                    walk.openPass();
                    refreshRooms();
                }}><Icon name="book" />방 선택</button>
                <Login />
            </header>
            <div className={s.help} data-away={walk.away && !walk.near}>
                {walk.near ? (
                    <button className={s.prompt} onClick={enter}><kbd>E</kbd> {roomAction}<Icon name="arrow" /></button>
                ) : walk.away ? (
                    <button onClick={walk.approach}>본관 현관으로 걷기</button>
                ) : !walk.started && (
                    <span>
                        <span className={s.mouse}>바닥 클릭 · WASD · 방향키로 이동</span>
                        <span className={s.touch}>바닥을 탭해 이동</span>
                        <span>내 감자를 누르면 출입증</span>
                    </span>
                )}
            </div>
            <dialog ref={walk.dialog} aria-labelledby="pass-title" className={s.dialog}
                onClose={() => {
                    (choosing ? chooseButton : walk.me).current?.focus({ preventScroll: true });
                    setChoosing(false);
                }}>
                <header className={s.header}>
                    <button className={s.back} onClick={() => walk.dialog.current.close()}><Icon name="arrow" />광장으로</button>
                    <Login />
                </header>
                {choosing ? (
                    <section className={s.list}>
                        <h2 id="pass-title">자습실 선택</h2>
                        <p>방을 고르면 바로 입장해요.</p>
                        {rooms.map(item => (
                            <button key={item.roomId} onClick={() => navigate(item.roomId, false)}>
                                <strong>{item.roomName}</strong>
                                <Count room={item} />
                                {item.roomCurrentPersonCnt >= item.roomMaximumPersonCnt
                                    ? <small>만석</small> : <Icon name="arrow" />}
                            </button>
                        ))}
                        <button className={s.primary} onClick={enter}>자동 입장<Icon name="arrow" /></button>
                    </section>
                ) : <div className={s.badge}>
                    <div className={s.paper}>
                        <div className={s.cap}><Logo /><h2 id="pass-title">아지트 출입증</h2></div>
                        <div className={s.identity}>
                            <figure><Image src={avatar} alt="" width={138} height={144} unoptimized /></figure>
                            <div><strong>{guest.nickname}</strong><p>게스트</p><Barcode /></div>
                        </div>
                        <div className={s.room}>
                            <Icon name="book" />{room.roomName}<Count room={room} />
                        </div>
                        <button className={s.primary} onClick={enter}>{roomAction}<Icon name="arrow" /></button>
                    </div>
                </div>}
            </dialog>
        </>
    );
}

export default function Schoolyard({ room, error, retry, ...props }) {
    return (
        <main className={s.scene} lang="ko" aria-label="학교 앞 광장">
            {room && !error ? <WalkablePlaza room={room} {...props} /> : (
                <>
                    <div className={s.world} />
                    <header className={s.header}><div className={s.brand}><Logo /><h1>아지트</h1></div><Login /></header>
                    <div className={s.notice} role={error ? 'alert' : 'status'}>
                        {error || '광장을 준비하고 있어요…'}
                        {error && <button onClick={retry}>다시 시도</button>}
                    </div>
                </>
            )}
        </main>
    );
}
