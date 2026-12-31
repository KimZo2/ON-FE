'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { previewFriendInvite } from '@/apis/client/guestService';
import { guestForDocument } from '@/services/connection/guestVisit';
import { connectRoomSession, navigateFromInvite, parseInviteInput } from '@/services/connection/friendRoom';
import { getLastRoomId, setActiveRoomTransfer } from '@/services/connection/friendRoomMemory';
import s from './invite.module.css';

export default function InviteEntry() {
    const router = useRouter();
    const [token, setToken] = useState('');
    const [preview, setPreview] = useState(null);
    const [loading, setLoading] = useState(true);
    const [joining, setJoining] = useState(false);
    const [error, setError] = useState('');
    const [lastRoomId, setLastRoomId] = useState('');
    const abortRef = useRef(null);

    const loadPreview = useCallback(async inviteToken => {
        abortRef.current?.abort();
        if (!inviteToken) {
            setPreview(null);
            setError('유효하지 않거나 만료된 초대 링크예요.');
            setLoading(false);
            return;
        }
        const controller = new AbortController();
        abortRef.current = controller;
        setLoading(true);
        setError('');
        try {
            const data = await previewFriendInvite(controller.signal, inviteToken);
            if (!controller.signal.aborted) setPreview(data);
        } catch (err) {
            if (!controller.signal.aborted) {
                setPreview(null);
                setError(err.message || '초대 정보를 불러올 수 없어요.');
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

    const handleJoin = async () => {
        if (joining || !preview || !token) return;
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

    const isFull = preview && (
        preview.status === 'FULL'
        || preview.full === true
        || (Number.isInteger(preview.currentParticipants)
            && Number.isInteger(preview.maxParticipants)
            && preview.currentParticipants >= preview.maxParticipants)
    );

    return (
        <main className={s.screen} lang="ko">
            <section className={s.panel} aria-label="친구 방 초대 확인">
                <p className={s.badge}>ON 친구 방 초대 · 4-1 내부 검증</p>
                {loading ? (
                    <>
                        <h1>초대 확인 중…</h1>
                        <p role="status">방 정보를 확인하고 있어요.</p>
                    </>
                ) : preview ? (
                    <>
                        <h1>{preview.name}</h1>
                        <p className={s.meta}>
                            개인석 {preview.maxParticipants}석
                            {Number.isInteger(preview.currentParticipants)
                                ? ` · 현재 ${preview.currentParticipants} / ${preview.maxParticipants}명`
                                : ''}
                        </p>
                        <p className={s.note}>
                            방장이 없어도 유효한 초대로 들어갈 수 있어요. 시간 연장·자동 종료·30일 보관·방장 복구는 아직 적용되지 않았어요.
                        </p>
                        {isFull && (
                            <p className={s.alert} role="alert">지금은 방이 가득 찼어요.</p>
                        )}
                        {error && (
                            <p className={s.alert} role="alert">{error}</p>
                        )}
                        <div className={s.actions}>
                            <button type="button" className={s.primary} disabled={joining} onClick={handleJoin}>
                                {joining ? '방에 들어가는 중…' : (isFull ? '만석 · 입장 확인' : '들어가기')}
                            </button>
                            <button type="button" disabled={joining} onClick={() => void loadPreview(token)}>
                                자리 다시 확인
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
                        <p className={s.alert} role="alert">{error || '유효하지 않거나 만료된 초대 링크예요.'}</p>
                        <div className={s.actions}>
                            {token && (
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
