import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { loadArt } from '@/services/school/art';
import { mountSchool } from '@/services/school/walk';
import { getRoomPlan } from '@/services/school/plan';
import { clearStudyTimer, studyTimerKey } from '@/services/school/study';
import { copyFriendInvite, extendFriendMeeting, previewFriendInvite } from '@/apis/client/guestService';
import {
    buildInviteUrl,
    isFriendRoomEnabled,
    isFriendRoomMeta,
    parseInviteInput
} from '@/services/connection/friendRoom';
import {
    evaluateMeetingClock,
    formatMeetingTimeKo,
    formatRemainingDuration,
    formatRetainDateKo
} from '@/services/connection/friendMeeting';
import s from './school.module.css';
import StudyPanel from './StudyPanel';

function Icon({ type }) {
    const paths = {
        exit: 'M14 4H5v16h9m-3-8h11m-5-5 5 5-5 5',
        jump: 'M12 16V3m-6 6 6-6 6 6M4 18v3h16v-3',
        left: 'M20 12H4m7-7-7 7 7 7',
        right: 'M4 12h16m-7-7 7 7-7 7',
        map: 'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16M15 5v16',
        link: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
        swap: 'M7 16V4m0 0-3 3m3-3 3 3m7 1v12m0 0-3-3m3 3 3-3',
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

function MeetingPanel({ room, study, updateMeeting, meetingNotice }) {
    const [now, setNow] = useState(() => performance.now());
    const [extending, setExtending] = useState(false);
    const [localNotice, setLocalNotice] = useState('');
    const [error, setError] = useState('');
    const extendingRef = useRef(false);
    const abortRef = useRef(null);

    useEffect(() => {
        const tick = () => setNow(performance.now());
        const timer = setInterval(tick, 500);
        document.addEventListener('visibilitychange', tick);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', tick);
            abortRef.current?.abort();
        };
    }, []);

    useEffect(() => {
        abortRef.current?.abort();
        extendingRef.current = false;
        setExtending(false);
        setLocalNotice('');
        setError('');
    }, [room.roomId, room.meetingId]);

    useEffect(() => {
        if (meetingNotice) {
            setLocalNotice(meetingNotice);
            setError('');
        }
    }, [meetingNotice]);

    const clock = evaluateMeetingClock(room, now);
    const plannedEnd = formatMeetingTimeKo(room.meetingEndsAt);
    const isConnected = study?.connection?.isStompConnected?.() ?? true;
    const canRequestExtend = Boolean(
        clock.canExtend
        && isConnected
        && !extending
        && room.meetingId
        && room.meetingEndsAt
    );

    const handleExtend = async () => {
        if (extendingRef.current || !canRequestExtend) return;
        extendingRef.current = true;
        setExtending(true);
        setError('');
        setLocalNotice('');
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;

        try {
            const result = await extendFriendMeeting(controller.signal, room.roomId, {
                meetingId: room.meetingId,
                expectedEndsAt: room.meetingEndsAt
            });
            if (controller.signal.aborted) return;
            updateMeeting?.(result, { notice: '모임이 2시간 연장되었어요.' });
            setLocalNotice('모임이 2시간 연장되었어요.');
        } catch (err) {
            if (controller.signal.aborted) return;
            if (err.code === 'MEETING_ALREADY_EXTENDED') {
                // 이미 다른 참가자가 연장한 경우 재시도하지 않고 최신 상태만 동기화한다.
                if (err.data) updateMeeting?.(err.data, { notice: err.message });
                setLocalNotice(err.message);
            } else if (err.code === 'MEETING_ENDED') {
                updateMeeting?.({
                    ...(err.data || {}),
                    type: 'ENDED',
                    roomId: room.roomId,
                    meetingId: room.meetingId
                });
            } else if (err.code === 'MEETING_EXTEND_TOO_EARLY') {
                if (err.data) updateMeeting?.(err.data);
                setError(err.message);
            } else {
                setError(err.message || '모임 연장에 실패했어요. 잠시 후 다시 시도해 주세요.');
            }
        } finally {
            extendingRef.current = false;
            if (!controller.signal.aborted) setExtending(false);
        }
    };

    const hasClock = clock.remainingMs !== null;

    return (
        <section className={s.meetingPanel} aria-label="친구 방 모임 시간">
            <div className={s.meetingHead}>
                <div>
                    <strong className={s.meetingCountdown}>
                        {hasClock
                            ? (clock.isEnded ? '모임 종료 확인 중…' : `남은 시간 ${formatRemainingDuration(clock.remainingMs)}`)
                            : '모임 진행 중'}
                    </strong>
                    {plannedEnd && !clock.isEnded && (
                        <p className={s.meetingSub}>예정 종료 {plannedEnd}</p>
                    )}
                </div>
                <button
                    type="button"
                    className={s.extendBtn}
                    disabled={!canRequestExtend}
                    onClick={handleExtend}
                    aria-describedby="meeting-extend-hint"
                >
                    {extending ? '연장 중…' : '2시간 연장'}
                </button>
            </div>
            <p id="meeting-extend-hint" className={s.meetingHint}>
                {clock.isEnded
                    ? '모임 시간이 끝났어요. 종료 처리를 기다리고 있어요.'
                    : clock.canExtend
                        ? '지금 2시간 연장할 수 있어요.'
                        : '종료 30분 전부터 2시간씩 연장할 수 있어요.'}
            </p>
            {clock.isFiveMinuteWarning && (
                <p className={s.meetingWarn} role="status">
                    모임 종료까지 5분 미만 남았어요. 계속 공부하려면 2시간 연장해 주세요.
                </p>
            )}
            {localNotice && <p className={s.modalStatus} role="status">{localNotice}</p>}
            {error && <p className={s.modalError} role="alert">{error}</p>}
        </section>
    );
}

function InviteDialog({ dialogRef, room, onClose }) {
    const [busy, setBusy] = useState(false);
    const [inviteUrl, setInviteUrl] = useState('');
    const [status, setStatus] = useState('');
    const [error, setError] = useState('');
    const abortRef = useRef(null);

    useEffect(() => () => abortRef.current?.abort(), []);

    const handleCopy = async () => {
        if (busy) return;
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        setBusy(true);
        setError('');
        setStatus('');
        try {
            const { inviteToken } = await copyFriendInvite(controller.signal, room.roomId);
            const url = buildInviteUrl(window.location.origin, inviteToken);
            setInviteUrl(url);
            try {
                await navigator.clipboard.writeText(url);
                setStatus('초대 링크를 복사했어요.');
            } catch {
                setStatus('자동 복사가 지원되지 않아요. 아래 주소창에서 직접 복사해 주세요.');
            }
        } catch (err) {
            if (!controller.signal.aborted) {
                setError(err.status === 403 ? '방장만 초대 링크를 다시 복사할 수 있어요.' : (err.message || '초대 링크를 불러오지 못했어요.'));
            }
        } finally {
            setBusy(false);
        }
    };

    const plannedEnd = formatMeetingTimeKo(room.meetingEndsAt);

    return (
        <dialog ref={dialogRef} className={s.modal} aria-labelledby="invite-dialog-title" onClose={() => {
            abortRef.current?.abort();
            setInviteUrl('');
            setStatus('');
            setError('');
            onClose();
        }}>
            <div className={s.modalCard}>
                <div className={s.modalHead}>
                    <h2 id="invite-dialog-title">친구 방 초대</h2>
                    <button type="button" onClick={() => dialogRef.current?.close()}>닫기</button>
                </div>
                <p className={s.modalMeta}>
                    <strong>{room.roomName}</strong> · 개인석 {room.roomMaximumPersonCnt}석
                    {plannedEnd ? ` · 예정 종료 ${plannedEnd}` : ''}
                </p>
                <p className={s.modalNote}>
                    종료 30분 전부터 2시간씩 연장할 수 있고, 종료 후 30일간 보관돼요(기한 만료 시 방과 기존 자료 삭제).
                    초대 링크에는 복구 코드가 포함되지 않으며, 방장 권한 복구·관리(4-3)는 아직 제공되지 않아요.
                </p>
                <button type="button" className={s.modalPrimary} disabled={busy} onClick={handleCopy}>
                    {busy ? '링크 확인 중…' : '초대 링크 복사'}
                </button>
                {status && <p className={s.modalStatus} role="status">{status}</p>}
                {error && <p className={s.modalError} role="alert">{error}</p>}
                {inviteUrl && (
                    <label className={s.modalField}>
                        공유 링크 (직접 복사 가능)
                        <input readOnly value={inviteUrl} onFocus={event => event.target.select()} />
                    </label>
                )}
            </div>
        </dialog>
    );
}

function SwitchDialog({ dialogRef, currentRoomId, switchRoom, onClose }) {
    const [input, setInput] = useState('');
    const [preview, setPreview] = useState(null);
    const [token, setToken] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const abortRef = useRef(null);

    useEffect(() => () => abortRef.current?.abort(), []);

    const reset = () => {
        abortRef.current?.abort();
        setInput('');
        setPreview(null);
        setToken('');
        setBusy(false);
        setError('');
    };

    const handlePreview = async event => {
        event.preventDefault();
        if (busy) return;
        const parsed = parseInviteInput(input);
        if (!parsed) {
            setError('유효한 초대 주소(/invite#t=...)를 입력해 주세요.');
            return;
        }
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        setBusy(true);
        setError('');
        setPreview(null);
        try {
            const data = await previewFriendInvite(controller.signal, parsed);
            setToken(parsed);
            setPreview({ ...data, serverClockReceivedAt: performance.now() });
        } catch (err) {
            if (!controller.signal.aborted) setError(err.message || '초대 정보를 확인할 수 없어요.');
        } finally {
            setBusy(false);
        }
    };

    const previewClock = preview ? evaluateMeetingClock(preview) : null;
    const isPreviewExpired = Boolean(previewClock?.isRetentionExpired);

    const handleSwitch = async () => {
        if (busy || !preview || !token || isPreviewExpired) return;
        if (preview.roomId === currentRoomId) {
            setError('이미 현재 방에 참여 중이에요.');
            return;
        }
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        setBusy(true);
        setError('');
        try {
            await switchRoom({ roomId: preview.roomId, inviteToken: token, baseRoom: preview, signal: controller.signal });
            if (!controller.signal.aborted) dialogRef.current?.close();
        } catch (err) {
            if (!controller.signal.aborted) {
                const baseMessage = err.message || '새 방 입장에 실패했어요.';
                setError(baseMessage.includes('현재 방') ? baseMessage : `${baseMessage} 현재 방과 자리·시계는 유지되고 있어요.`);
            }
        } finally {
            if (abortRef.current === controller) setBusy(false);
        }
    };

    return (
        <dialog ref={dialogRef} className={s.modal} aria-labelledby="switch-dialog-title" onClose={() => {
            reset();
            onClose();
        }}>
            <div className={s.modalCard}>
                <div className={s.modalHead}>
                    <h2 id="switch-dialog-title">초대 링크로 방 전환</h2>
                    <button type="button" onClick={() => dialogRef.current?.close()}>닫기</button>
                </div>
                <p className={s.modalNote}>
                    새 방에 최종 입장하기 전까지 현재 방·자리·시계를 유지해요. 만석·무효 초대·오류가 나면 지금 방에 그대로 남아요.
                </p>
                <form onSubmit={handlePreview} className={s.modalForm}>
                    <label className={s.modalField}>
                        초대 링크
                        <input
                            type="text"
                            value={input}
                            onChange={event => { setInput(event.target.value); setPreview(null); setError(''); }}
                            placeholder="https://.../invite#t=..."
                            disabled={busy}
                        />
                    </label>
                    <button type="submit" disabled={busy || !input.trim()}>
                        {busy && !preview ? '초대 확인 중…' : '초대 미리보기'}
                    </button>
                </form>
                {preview && (
                    <div className={s.modalPreview} role="status">
                        <strong>{preview.name}</strong>
                        <p>
                            개인석 {preview.maxParticipants}석
                            {Number.isInteger(preview.currentParticipants)
                                ? ` · 현재 ${preview.currentParticipants} / ${preview.maxParticipants}명`
                                : ''}
                        </p>
                        {isPreviewExpired ? (
                            <p className={s.modalError} role="alert">
                                30일 보관 기한이 만료되어 더 이상 입장할 수 없어요.
                            </p>
                        ) : (
                            preview.meetingState === 'RETAINED' && (
                                <p className={s.modalNote}>
                                    모임 종료 · 보관 중
                                    {preview.retainUntil ? ` (${formatRetainDateKo(preview.retainUntil)}까지)` : ''}
                                    · 입장 시 {preview.durationHours || 4}시간으로 새 모임이 시작돼요.
                                </p>
                            )
                        )}
                        <p className={s.modalWarn}>새 방에 들어가면 현재 자리와 공부 기록이 정산돼요.</p>
                        <button type="button" className={s.modalPrimary} disabled={busy || isPreviewExpired} onClick={handleSwitch}>
                            {busy ? '방 이동 중…' : '이 방으로 전환'}
                        </button>
                    </div>
                )}
                {error && <p className={s.modalError} role="alert">{error}</p>}
            </div>
        </dialog>
    );
}

export default function SchoolRoom({ positions, study, room, leave, switchRoom, updateMeeting, meetingNotice }) {
    const canvas = useRef(null);
    const controls = useRef(null);
    const inviteDialog = useRef(null);
    const inviteTrigger = useRef(null);
    const switchDialog = useRef(null);
    const switchTrigger = useRef(null);
    const [view, setView] = useState(null);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);

    const isFriend = isFriendRoomMeta(room);
    const friendEnabled = isFriendRoomEnabled();
    const plan = useMemo(() => {
        try {
            return getRoomPlan(room.layoutId);
        } catch {
            return null;
        }
    }, [room.layoutId]);
    const name = room.roomName;
    const timerKey = studyTimerKey(room.roomId, positions.userId);

    useEffect(() => {
        if (!plan) {
            setFailed(true);
            return;
        }
        let active = true;
        setFailed(false);
        setView(null);
        loadArt(plan.kind).then(assets => {
            if (active) controls.current = mountSchool(canvas.current, positions, assets, name, setView, study, plan);
        }).catch(() => {
            if (active) setFailed(true);
        });
        return () => {
            active = false;
            controls.current?.destroy();
            controls.current = null;
        };
    }, [positions, name, attempt, study, plan]);

    const place = view?.lounge ? (isFriend ? '친구 휴게실' : '공용 휴게실') : name;
    const occupants = [...positions.players.values()].map(p => p.nickname).join(', ');
    return (
        <main className={s.school} data-friend={isFriend ? 'true' : undefined} lang="ko" aria-label={name}>
            <canvas ref={canvas} tabIndex={0} aria-label={place + ' 이동 지도'} aria-describedby="how-to-walk" />
            <header className={s.header}>
                <section className={s.place}>
                    <h1>{place}</h1>
                    <span title={occupants} aria-live="polite">
                        <Icon type="people" />{room.roomCurrentPersonCnt} / {room.roomMaximumPersonCnt}명
                        <span className="sr-only">참여자 {occupants}</span>
                    </span>
                </section>
                <div className={s.headerActions}>
                    {isFriend && (
                        <button ref={inviteTrigger} type="button" aria-haspopup="dialog"
                            onClick={() => inviteDialog.current?.showModal()}>
                            <Icon type="link" />초대 링크
                        </button>
                    )}
                    {friendEnabled && switchRoom && (
                        <button ref={switchTrigger} type="button" aria-haspopup="dialog"
                            onClick={() => switchDialog.current?.showModal()}>
                            <Icon type="swap" />방 전환
                        </button>
                    )}
                    <Link href="/plaza" replace onClick={() => { clearStudyTimer(timerKey); leave(); }}>
                        <Icon type="exit" />광장으로
                    </Link>
                </div>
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
                    {isFriend ? (
                        <div className={s.sideStack}>
                            <MeetingPanel
                                key={`${room.roomId}:${room.meetingId || ''}`}
                                room={room}
                                study={study}
                                updateMeeting={updateMeeting}
                                meetingNotice={meetingNotice}
                            />
                            <StudyPanel study={study} view={view} controls={controls} timerKey={timerKey}
                                plan={plan} isFriendRoom={isFriend} />
                        </div>
                    ) : (
                        <StudyPanel study={study} view={view} controls={controls} timerKey={timerKey}
                            plan={plan} isFriendRoom={isFriend} />
                    )}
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
            {isFriend && (
                <InviteDialog dialogRef={inviteDialog} room={room}
                    onClose={() => inviteTrigger.current?.focus({ preventScroll: true })} />
            )}
            {friendEnabled && switchRoom && (
                <SwitchDialog dialogRef={switchDialog} currentRoomId={room.roomId} switchRoom={switchRoom}
                    onClose={() => switchTrigger.current?.focus({ preventScroll: true })} />
            )}
        </main>
    );
}
