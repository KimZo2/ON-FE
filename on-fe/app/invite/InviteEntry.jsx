'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { previewFriendInvite } from '@/apis/client/guestService';
import { guestForDocument } from '@/services/connection/guestVisit';
import { connectRoomSession, navigateFromInvite, parseInviteInput } from '@/services/connection/friendRoom';
import { getLastRoomId, setActiveRoomTransfer } from '@/services/connection/friendRoomMemory';
import {
    evaluateMeetingClock,
    formatMeetingTimeKo,
    formatRemainingDuration,
    formatRetainDateKo
} from '@/services/connection/friendMeeting';
import s from './invite.module.css';

export default function InviteEntry() {
    const router = useRouter();
    const [token, setToken] = useState('');
    const [preview, setPreview] = useState(null);
    const [loading, setLoading] = useState(true);
    const [joining, setJoining] = useState(false);
    const [error, setError] = useState('');
    const [lastRoomId, setLastRoomId] = useState('');
    const [now, setNow] = useState(() => performance.now());
    const abortRef = useRef(null);

    const loadPreview = useCallback(async inviteToken => {
        abortRef.current?.abort();
        if (!inviteToken) {
            setPreview(null);
            setError('방이나 초대 링크를 찾을 수 없거나 만료되었어요.');
            setLoading(false);
            return;
        }
        const controller = new AbortController();
        abortRef.current = controller;
        setLoading(true);
        setError('');
        try {
            const data = await previewFriendInvite(controller.signal, inviteToken);
            if (!controller.signal.aborted) {
                const receivedAt = performance.now();
                setNow(receivedAt);
                setPreview({ ...data, serverClockReceivedAt: data.serverNow ? receivedAt : null });
            }
        } catch (err) {
            if (!controller.signal.aborted) {
                setPreview(null);
                setError(err.message || '방이나 초대 링크를 찾을 수 없거나 만료되었어요.');
            }
        } finally {
            if (!controller.signal.aborted) setLoading(false);
        }
    }, []);

    useEffect(() => {
        setLastRoomId(getLastRoomId());
        const syncFromHash = () => {
            const parsed = parseInviteInput(window.location.hash);
            setToken(parsed);
            void loadPreview(parsed);
        };
        syncFromHash();
        window.addEventListener('hashchange', syncFromHash);
        return () => {
            window.removeEventListener('hashchange', syncFromHash);
            abortRef.current?.abort();
        };
    }, [loadPreview]);

    useEffect(() => {
        if (!preview) return;
        const tick = () => setNow(performance.now());
        const timer = setInterval(tick, 1000);
        document.addEventListener('visibilitychange', tick);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', tick);
        };
    }, [preview]);

    const clock = preview ? evaluateMeetingClock(preview, now) : null;
    const isRetentionExpired = Boolean(clock?.isRetentionExpired);
    const isRetained = Boolean(preview && !isRetentionExpired && (preview.meetingState === 'RETAINED' || clock?.isEnded));

    const handleJoin = async () => {
        if (joining || !preview || !token || isRetentionExpired) return;
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        setJoining(true);
        setError('');
        try {
            const guest = await guestForDocument(controller.signal, { manual: true });
            controller.signal.throwIfAborted();
            const session = await connectRoomSession({
                roomId: preview.roomId,
                userId: guest.guestId,
                inviteToken: token,
                baseRoom: preview,
                signal: controller.signal
            });
            if (controller.signal.aborted) {
                session.connection.detach();
                return;
            }
            if (!session.connection.isStompConnected() || !setActiveRoomTransfer({ guest, ...session })) {
                throw new Error('연결이 끊어졌어요. 다시 시도해 주세요.');
            }
            const nextPath = '/plaza/' + encodeURIComponent(session.room.roomId);
            navigateFromInvite(router, nextPath);
        } catch (err) {
            if (!controller.signal.aborted) {
                setError(err.message || '입장에 실패했어요. 잠시 후 다시 시도해 주세요.');
                setJoining(false);
            }
        }
    };

    const isFull = preview && !isRetained && (
        preview.status === 'FULL'
        || preview.full === true
        || (Number.isInteger(preview.currentParticipants)
            && Number.isInteger(preview.maxParticipants)
            && preview.currentParticipants >= preview.maxParticipants)
    );
    const durationHours = preview?.durationHours || 4;
    const plannedEnd = formatMeetingTimeKo(preview?.meetingEndsAt);
    const retainText = formatRetainDateKo(preview?.retainUntil);

    return (
        <main className={s.screen} lang="ko">
            <section className={s.panel} aria-label="친구 방 초대 확인">
                <p className={s.badge}>
                    {isRetained ? 'ON 친구 방 · 모임 종료 (보관 중)' : 'ON 친구 방 초대'}
                </p>
                {loading ? (
                    <>
                        <h1>초대 확인 중…</h1>
                        <p role="status">방 정보를 확인하고 있어요.</p>
                    </>
                ) : preview && !isRetentionExpired ? (
                    <>
                        <h1>{preview.name}</h1>
                        <p className={s.meta}>
                            개인석 {preview.maxParticipants}석
                            {Number.isInteger(preview.currentParticipants)
                                ? ` · 현재 ${preview.currentParticipants} / ${preview.maxParticipants}명`
                                : ''}
                        </p>
                        {isRetained ? (
                            <div className={s.statusBox} role="status">
                                <strong>모임이 종료되어 보관 중이에요</strong>
                                {retainText && <p>보관 기한: {retainText}까지</p>}
                                <p>
                                    미리보기만으로는 모임이 다시 시작되지 않아요. 들어가기를 누르면 처음 설정한{' '}
                                    <strong>{durationHours}시간</strong>으로 새 모임이 시작돼요.
                                </p>
                            </div>
                        ) : (
                            clock?.remainingMs !== null && (
                                <div className={s.statusBox} role="status">
                                    <strong>남은 모임 시간 {formatRemainingDuration(clock.remainingMs)}</strong>
                                    {plannedEnd && <p>예정 종료 {plannedEnd}</p>}
                                </div>
                            )
                        )}
                        <p className={s.note}>
                            방장이 없어도 유효한 초대로 들어갈 수 있어요. 모임 종료 후 30일 보관 기한이 지나면 방과 기존 자료가 삭제돼요.
                            이 초대 링크에는 방장 복구 코드가 포함되지 않으며, 방장 권한 복구는 광장의 방장 복구에서 진행할 수 있어요.
                        </p>
                        {isFull && (
                            <p className={s.alert} role="alert">지금은 방이 가득 찼어요.</p>
                        )}
                        {error && (
                            <p className={s.alert} role="alert">{error}</p>
                        )}
                        <div className={s.actions}>
                            <button type="button" className={s.primary} disabled={joining} onClick={handleJoin}>
                                {joining
                                    ? '방에 들어가는 중…'
                                    : (isRetained
                                        ? `${durationHours}시간 새 모임으로 들어가기`
                                        : (isFull ? '만석 · 입장 확인' : '들어가기'))}
                            </button>
                            <button type="button" disabled={joining} onClick={() => void loadPreview(token)}>
                                상태 다시 확인
                            </button>
                            {lastRoomId && lastRoomId !== preview.roomId && (
                                <Link href={'/plaza/' + encodeURIComponent(lastRoomId)}>
                                    이전 방으로 돌아가기
                                </Link>
                            )}
                            <Link href="/plaza">광장으로</Link>
                        </div>
                    </>
                ) : (
                    <>
                        <h1>초대를 확인할 수 없어요</h1>
                        <p className={s.alert} role="alert">
                            {isRetentionExpired
                                ? '방이나 초대 링크를 찾을 수 없거나 만료되었어요.'
                                : (error || '방이나 초대 링크를 찾을 수 없거나 만료되었어요.')}
                        </p>
                        <div className={s.actions}>
                            {token && !isRetentionExpired && (
                                <button type="button" onClick={() => void loadPreview(token)}>다시 시도</button>
                            )}
                            {lastRoomId && (
                                <Link href={'/plaza/' + encodeURIComponent(lastRoomId)}>
                                    이전 방으로 돌아가기
                                </Link>
                            )}
                            <Link href="/plaza">광장으로</Link>
                        </div>
                    </>
                )}
            </section>
        </main>
    );
}
