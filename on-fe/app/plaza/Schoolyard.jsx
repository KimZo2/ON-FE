import Image from 'next/image';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { usePlazaWalk } from '@/hooks/room/usePlazaWalk';
import {
    copyFriendInvite,
    createFriendRoom,
    reissueOwnerRecoveryCode
} from '@/apis/client/guestService';
import { buildInviteUrl, isFriendRoomEnabled } from '@/services/connection/friendRoom';
import { setPendingEntry } from '@/services/connection/friendRoomMemory';
import {
    buildNonSensitiveFriendRoomMeta,
    resolveRecoveryError
} from '@/services/connection/ownerRecovery';
import RecoveryCodeCard from './RecoveryCodeCard';
import OwnerRecoveryDialog from './OwnerRecoveryDialog';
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
        plus: 'M12 5v14M5 12h14',
        shield: 'M12 3l7 3v6c0 5-3.5 8-7 9-3.5-1-7-4-7-9V6l7-3z',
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

function CreateFriendRoomForm({ onEnterRoom }) {
    const [name, setName] = useState('');
    const [maxParticipants, setMaxParticipants] = useState(4);
    const [durationHours, setDurationHours] = useState(4);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');
    const [created, setCreated] = useState(null); // { room, recoveryCode, inviteToken }
    const [codeConfirmed, setCodeConfirmed] = useState(false);
    const [inviteUrl, setInviteUrl] = useState('');
    const [inviteStatus, setInviteStatus] = useState('');
    const [inviteError, setInviteError] = useState('');
    const [copyingInvite, setCopyingInvite] = useState(false);
    const [reissuing, setReissuing] = useState(false);
    const idempotencyKey = useRef(crypto.randomUUID());
    const abortRef = useRef(null);
    const submittingRef = useRef(false);
    const reissuingRef = useRef(false);

    useEffect(() => () => abortRef.current?.abort(), []);

    const resetIdempotency = () => {
        idempotencyKey.current = crypto.randomUUID();
    };

    const submit = async event => {
        event.preventDefault();
        if (submittingRef.current) return;
        const trimmed = name.trim();
        if (!trimmed || trimmed.length > 40) {
            setError('방 이름은 1~40자로 입력해 주세요.');
            return;
        }
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        submittingRef.current = true;
        setSubmitting(true);
        setError('');
        try {
            const response = await createFriendRoom(controller.signal, {
                name: trimmed,
                maxParticipants,
                durationHours
            }, { idempotencyKey: idempotencyKey.current });
            if (controller.signal.aborted) return;
            const roomMeta = buildNonSensitiveFriendRoomMeta(response);
            const initialInviteUrl = response.inviteToken && typeof window !== 'undefined'
                ? buildInviteUrl(window.location.origin, response.inviteToken)
                : '';
            setCreated({
                room: roomMeta,
                recoveryCode: response.recoveryCode ?? null
            });
            setCodeConfirmed(!response.recoveryCode);
            setInviteUrl(initialInviteUrl);
            setInviteStatus('');
            setInviteError('');
        } catch (err) {
            if (!controller.signal.aborted) {
                setError(err.message || '친구 방을 만들지 못했어요. 다시 시도해 주세요.');
            }
        } finally {
            submittingRef.current = false;
            if (!controller.signal.aborted) setSubmitting(false);
        }
    };

    const handleCopyInvite = async () => {
        if (!created || copyingInvite) return;
        setInviteStatus('');
        setInviteError('');
        let url = inviteUrl;
        if (!url) {
            abortRef.current?.abort();
            const controller = new AbortController();
            abortRef.current = controller;
            setCopyingInvite(true);
            try {
                const { inviteToken } = await copyFriendInvite(controller.signal, created.room.roomId);
                if (controller.signal.aborted) return;
                url = buildInviteUrl(window.location.origin, inviteToken);
                setInviteUrl(url);
            } catch (err) {
                if (!controller.signal.aborted) {
                    setInviteError(err.message || '초대 링크를 불러오지 못했어요.');
                }
                return;
            } finally {
                if (!controller.signal.aborted) setCopyingInvite(false);
            }
        }
        try {
            await navigator.clipboard.writeText(url);
            setInviteStatus('초대 링크를 복사했어요.');
        } catch {
            setInviteStatus('자동 복사가 지원되지 않아요. 아래 입력란에서 직접 복사해 주세요.');
        }
    };

    const handleReissueFallback = async () => {
        if (!created?.room?.roomId || reissuingRef.current) return;
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        reissuingRef.current = true;
        setReissuing(true);
        setError('');
        try {
            const data = await reissueOwnerRecoveryCode(controller.signal, created.room.roomId);
            if (controller.signal.aborted) return;
            setCreated(prev => prev ? { ...prev, recoveryCode: data.recoveryCode } : prev);
            setCodeConfirmed(false);
        } catch (err) {
            if (!controller.signal.aborted) {
                setError(resolveRecoveryError(err, 'reissue').message);
            }
        } finally {
            reissuingRef.current = false;
            if (!controller.signal.aborted) setReissuing(false);
        }
    };

    const handleEnter = () => {
        if (!created) return;
        const targetRoom = created.room;
        setCreated(null);
        setInviteUrl('');
        onEnterRoom(targetRoom);
    };

    if (created) {
        const needsConfirm = Boolean(created.recoveryCode);
        return (
            <section className={s.list}>
                <h2 id="pass-title">친구 방이 만들어졌어요</h2>
                <p>
                    <strong>{created.room.name}</strong> · 개인석 {created.room.maxParticipants}석 · {created.room.durationHours}시간 모임
                </p>
                <div className={s.createForm}>
                    <RecoveryCodeCard
                        code={created.recoveryCode}
                        title="방장 복구 코드 (1회 표시 · 비공개)"
                        requireConfirm={needsConfirm}
                        confirmed={codeConfirmed}
                        onConfirmedChange={setCodeConfirmed}
                        onReissueFallback={!created.recoveryCode ? () => void handleReissueFallback() : undefined}
                        reissuing={reissuing}
                    />
                    {error && <p className={s.formError} role="alert">{error}</p>}
                    <section className={s.inviteCard} aria-label="친구 초대 링크">
                        <strong>친구 초대 링크 (별도 공유)</strong>
                        <p className={s.scopeNote}>
                            친구에게 공유하는 일반 참여 링크예요. 복구 코드와 방장 권한은 포함되지 않아요.
                        </p>
                        {inviteUrl && (
                            <label className={s.field}>
                                <span>초대 링크 (직접 복사 가능)</span>
                                <input
                                    type="text"
                                    readOnly
                                    value={inviteUrl}
                                    onFocus={event => event.target.select()}
                                />
                            </label>
                        )}
                        <button
                            type="button"
                            className={s.secondaryAction}
                            disabled={copyingInvite}
                            onClick={() => void handleCopyInvite()}
                        >
                            {copyingInvite ? '초대 링크 확인 중…' : '초대 링크 복사'}
                        </button>
                        {inviteStatus && <p className={s.scopeNote} role="status">{inviteStatus}</p>}
                        {inviteError && <p className={s.formError} role="alert">{inviteError}</p>}
                    </section>
                    <button
                        type="button"
                        className={s.primary}
                        disabled={needsConfirm && !codeConfirmed}
                        onClick={handleEnter}
                    >
                        {needsConfirm ? '복구 코드 보관 확인 후 방 들어가기' : '방으로 들어가기'}
                        <Icon name="arrow" />
                    </button>
                </div>
            </section>
        );
    }

    return (
        <section className={s.list}>
            <h2 id="pass-title">친구 방 만들기</h2>
            <p>개인석 2~12명 친구 방을 만들어요.</p>
            <form className={s.createForm} onSubmit={submit}>
                <label className={s.field}>
                    <span>방 이름 ({name.trim().length} / 40자)</span>
                    <input
                        type="text"
                        maxLength={40}
                        value={name}
                        onChange={event => { setName(event.target.value); setError(''); resetIdempotency(); }}
                        placeholder="예: 중간고사 같이 공부방"
                        disabled={submitting}
                        required
                    />
                </label>
                <label className={s.field}>
                    <span>정원 (개인석)</span>
                    <select
                        value={maxParticipants}
                        onChange={event => { setMaxParticipants(Number(event.target.value)); setError(''); resetIdempotency(); }}
                        disabled={submitting}
                    >
                        {Array.from({ length: 11 }, (_, i) => i + 2).map(n => (
                            <option key={n} value={n}>{n}명 (개인석 {n}석)</option>
                        ))}
                    </select>
                </label>
                <fieldset className={s.durationGroup} disabled={submitting}>
                    <legend>이용 시간</legend>
                    <div className={s.durationChoices}>
                        {[4, 6, 8].map(hours => (
                            <button
                                key={hours}
                                type="button"
                                aria-pressed={durationHours === hours}
                                onClick={() => { setDurationHours(hours); setError(''); resetIdempotency(); }}
                            >
                                {hours}시간{hours === 4 ? ' (기본)' : ''}
                            </button>
                        ))}
                    </div>
                </fieldset>
                <p className={s.scopeNote}>
                    생성 즉시 선택한 시간으로 모임이 시작되고 방장 복구 코드가 한 번 표시돼요.
                    종료 30분 전부터 2시간씩 연장할 수 있고, 종료 후 30일간 보관돼요(기한 만료 시 방과 기존 자료 삭제).
                    공동 관리자·내보내기·초대 링크 교체는 후속 예정이에요.
                </p>
                {error && <p className={s.formError} role="alert">{error}</p>}
                <button type="submit" className={s.primary} disabled={submitting}>
                    {submitting ? '친구 방 만드는 중…' : '방 만들기'}
                    {!submitting && <Icon name="arrow" />}
                </button>
            </form>
        </section>
    );
}

function WalkablePlaza({ guest, room, rooms, refreshRooms, color }) {
    const router = useRouter();
    const entering = useRef(false);
    const [dialogMode, setDialogMode] = useState('pass'); // 'pass' | 'choose' | 'create' | 'owner'
    const chooseButton = useRef(null);
    const createButton = useRef(null);
    const ownerButton = useRef(null);
    const friendEnabled = isFriendRoomEnabled();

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

    const handleEnterFriendRoom = useCallback(roomMeta => {
        if (!roomMeta?.roomId || entering.current) return;
        entering.current = true;
        setPendingEntry(roomMeta.roomId, {
            room: roomMeta,
            isHost: true
        });
        router.push('/plaza/' + encodeURIComponent(roomMeta.roomId));
    }, [router]);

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
                    aria-label={guest.nickname + ' 내 감자 출입증 보기'} onClick={() => { setDialogMode('pass'); walk.openPass(); }}>
                    <span>{guest.nickname}</span>
                    <span className={s.sprite} style={{ backgroundImage: 'url(/plaza/walk-' + color + '.webp)' }}>
                        <Image src={avatar} alt="" draggable={false} width={80} height={90} unoptimized />
                    </span>
                </button>
            </div>
            <header className={s.header}>
                <div className={s.brand}><Logo /><h1>아지트</h1></div>
                <div className={s.headerGroup}>
                    {friendEnabled && (
                        <>
                            <button ref={createButton} className={s.friendCreate} aria-haspopup="dialog" onClick={() => {
                                setDialogMode('create');
                                walk.openPass();
                            }}><Icon name="plus" />친구 방 만들기</button>
                            <button ref={ownerButton} className={s.ownerManage} aria-haspopup="dialog" onClick={() => {
                                setDialogMode('owner');
                                walk.openPass();
                            }}><Icon name="shield" />방장 복구</button>
                        </>
                    )}
                    <button ref={chooseButton} className={s.choose} aria-haspopup="dialog" onClick={() => {
                        setDialogMode('choose');
                        walk.openPass();
                        refreshRooms();
                    }}><Icon name="book" />방 선택</button>
                    <Login />
                </div>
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
                    const target = dialogMode === 'choose' ? chooseButton
                        : dialogMode === 'create' ? createButton
                        : dialogMode === 'owner' ? ownerButton
                        : walk.me;
                    target.current?.focus({ preventScroll: true });
                    setDialogMode('pass');
                }}>
                <header className={s.header}>
                    <button className={s.back} onClick={() => walk.dialog.current.close()}><Icon name="arrow" />광장으로</button>
                    <Login />
                </header>
                {dialogMode === 'create' ? (
                    <CreateFriendRoomForm onEnterRoom={handleEnterFriendRoom} />
                ) : dialogMode === 'owner' ? (
                    <OwnerRecoveryDialog
                        onEnterRoom={handleEnterFriendRoom}
                        onClose={() => walk.dialog.current?.close()}
                    />
                ) : dialogMode === 'choose' ? (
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
