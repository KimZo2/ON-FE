'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePublicRoom } from '@/hooks/room/usePublicRoom';
import { parseInviteInput } from '@/services/connection/friendRoom';
import { evaluateMeetingClock, formatRetainDateKo } from '@/services/connection/friendMeeting';
import Schoolyard from './Schoolyard';
import SchoolRoom from './SchoolRoom';
import s from './plaza.module.css';

const avatars = { 1: 'yellow', 2: 'red', 3: 'blue' };

function MeetingEndedScreen({
    room,
    error,
    reentering,
    reenterSuggestInvite,
    reenterAsHost,
    reenterWithInvite,
    leave
}) {
    const [now, setNow] = useState(() => performance.now());
    const [showInviteForm, setShowInviteForm] = useState(Boolean(reenterSuggestInvite));
    const [inviteInput, setInviteInput] = useState('');
    const [inviteError, setInviteError] = useState('');

    useEffect(() => {
        const tick = () => setNow(performance.now());
        const timer = setInterval(tick, 1000);
        document.addEventListener('visibilitychange', tick);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', tick);
        };
    }, []);

    useEffect(() => {
        if (reenterSuggestInvite) setShowInviteForm(true);
    }, [reenterSuggestInvite]);

    const clock = evaluateMeetingClock(room, now);
    const retainText = formatRetainDateKo(room?.retainUntil);
    const durationHours = room?.durationHours || 4;

    const handleInviteReenter = event => {
        event.preventDefault();
        if (reentering) return;
        const parsed = parseInviteInput(inviteInput);
        if (!parsed) {
            setInviteError('유효한 초대 링크(/invite#t=...)를 입력해 주세요.');
            return;
        }
        setInviteError('');
        reenterWithInvite(parsed, room);
    };

    return (
        <main className={s.screen} lang="ko">
            <section className={s.panel} aria-label="모임 종료 안내">
                <p className={s.badge}>
                    {clock.isRetentionExpired ? '보관 기한 만료' : '모임 종료 · 30일 보관'}
                </p>
                <h1>{room?.roomName || '친구 방'}</h1>
                {clock.isRetentionExpired ? (
                    <p role="alert">
                        30일 보관 기한이 만료되어 더 이상 입장할 수 없어요. 방과 기존 방 자료는 삭제돼요.
                    </p>
                ) : (
                    <>
                        <p role="status">
                            모임 시간이 종료되어 방이 보관 상태로 전환되었어요. 자동으로 다시 입장하지 않아요.
                        </p>
                        <div className={s.detailBox}>
                            {retainText && <p><strong>보관 기한</strong> {retainText}까지</p>}
                            <p>
                                보관 기한 안에 유효한 초대 링크 또는 방장 자격으로 다시 입장하면 처음 선택한{' '}
                                <strong>{durationHours}시간</strong>으로 새 모임이 시작돼요.
                            </p>
                            <p>
                                30일 보관 기한이 지나면 방과 기존 방 자료가 삭제되어 입장할 수 없어요.
                            </p>
                            <p className={s.mutedNote}>
                                방장 권한을 잃었다면 광장의 방장 복구에서 방별 복구 코드로 권한을 복구할 수 있어요.
                                권한과 복구 코드를 모두 잃은 경우 방장 자동 승계는 없으며, 유효한 초대 링크로 일반 참여만 가능해요.
                            </p>
                        </div>
                        {error && <p className={s.formError} role="alert">{error}</p>}
                        <div className={s.actions}>
                            <button
                                type="button"
                                disabled={reentering}
                                onClick={() => reenterAsHost(room)}
                            >
                                {reentering ? '입장 확인 중…' : '방장 자격으로 다시 입장하기'}
                            </button>
                            <button
                                type="button"
                                className={s.secondaryBtn}
                                disabled={reentering}
                                aria-expanded={showInviteForm}
                                onClick={() => {
                                    setShowInviteForm(open => !open);
                                    setInviteError('');
                                }}
                            >
                                {showInviteForm ? '초대 링크 입력 닫기' : '초대 링크로 다시 입장'}
                            </button>
                        </div>
                        {showInviteForm && (
                            <form className={s.inviteForm} onSubmit={handleInviteReenter}>
                                <label className={s.inviteField}>
                                    <span>유효한 초대 링크</span>
                                    <input
                                        type="text"
                                        value={inviteInput}
                                        disabled={reentering}
                                        onChange={event => {
                                            setInviteInput(event.target.value);
                                            setInviteError('');
                                        }}
                                        placeholder="https://.../invite#t=..."
                                    />
                                </label>
                                {inviteError && <p className={s.formError} role="alert">{inviteError}</p>}
                                <button type="submit" disabled={reentering}>
                                    {reentering ? '입장 확인 중…' : '초대 링크로 들어가기'}
                                </button>
                            </form>
                        )}
                    </>
                )}
                <div className={s.actions}>
                    <Link href="/plaza" replace onClick={leave}>광장으로</Link>
                </div>
            </section>
        </main>
    );
}

export default function Plaza({ roomId, automatic }) {
    const state = usePublicRoom(roomId, automatic);
    const {
        guest,
        room,
        positions,
        study,
        error,
        meetingEnded,
        meetingNotice,
        reentering,
        reenterSuggestInvite,
        retry,
        leave,
        switchRoom,
        updateMeeting,
        reenterAsHost,
        reenterWithInvite
    } = state;

    if (!roomId) return <Schoolyard {...state} color={avatars[guest?.avatar] || 'yellow'} />;
    if (positions) {
        return (
            <SchoolRoom
                positions={positions}
                study={study}
                room={room}
                leave={leave}
                switchRoom={switchRoom}
                updateMeeting={updateMeeting}
                meetingNotice={meetingNotice}
            />
        );
    }
    if (meetingEnded) {
        return (
            <MeetingEndedScreen
                room={room}
                error={error}
                reentering={reentering}
                reenterSuggestInvite={reenterSuggestInvite}
                reenterAsHost={reenterAsHost}
                reenterWithInvite={reenterWithInvite}
                leave={leave}
            />
        );
    }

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
