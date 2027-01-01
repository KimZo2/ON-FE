'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
    getMyFriendRooms,
    getOwnerRecoveryOperation,
    recoverRoomOwner,
    reissueOwnerRecoveryCode
} from '@/apis/client/guestService';
import {
    buildNonSensitiveFriendRoomMeta,
    createOperationId,
    RECOVERY_ERROR_MESSAGES,
    resolveRecoveryError,
    validateRecoveryCodeInput
} from '@/services/connection/ownerRecovery';
import { formatRetainDateKo } from '@/services/connection/friendMeeting';
import RecoveryCodeCard from './RecoveryCodeCard';
import s from './entry.module.css';

export default function OwnerRecoveryDialog({ onEnterRoom, onClose }) {
    const [tab, setTab] = useState('recover'); // 'recover' | 'mine'

    // 복구 탭 상태 (원문 코드와 operationId는 메모리에만 유지)
    const [codeInput, setCodeInput] = useState('');
    const [recovering, setRecovering] = useState(false);
    const [recoverError, setRecoverError] = useState('');
    const [pendingOperationId, setPendingOperationId] = useState('');
    const [checkingStatus, setCheckingStatus] = useState(false);
    const [statusConfirmedRoom, setStatusConfirmedRoom] = useState(null);
    const [alreadyOwnerRoom, setAlreadyOwnerRoom] = useState(null);
    const [recoveredResult, setRecoveredResult] = useState(null); // { room, recoveryCode }
    const [recoverConfirmed, setRecoverConfirmed] = useState(false);
    const [reissuingFromRecover, setReissuingFromRecover] = useState(false);

    // 내 친구 방 탭 상태
    const [myRooms, setMyRooms] = useState([]);
    const [loadingRooms, setLoadingRooms] = useState(false);
    const [roomsError, setRoomsError] = useState('');
    const [confirmReissueRoomId, setConfirmReissueRoomId] = useState('');
    const [reissuingRoomId, setReissuingRoomId] = useState('');
    const [reissuedResult, setReissuedResult] = useState(null); // { roomId, roomName, recoveryCode }
    const [reissueError, setReissueError] = useState('');
    const [revokedRoomIds, setRevokedRoomIds] = useState(() => new Set());

    const recoverAbortRef = useRef(null);
    const mineAbortRef = useRef(null);
    const recoveringRef = useRef(false);
    const reissuingRef = useRef(false);
    const recoverTabRef = useRef(null);
    const mineTabRef = useRef(null);

    const clearRecoverSecrets = useCallback(() => {
        recoverAbortRef.current?.abort();
        recoveringRef.current = false;
        setCodeInput('');
        setPendingOperationId('');
        setRecoveredResult(null);
        setRecoverConfirmed(false);
        setStatusConfirmedRoom(null);
        setAlreadyOwnerRoom(null);
        setRecoverError('');
        setRecovering(false);
        setCheckingStatus(false);
        setReissuingFromRecover(false);
    }, []);

    const clearMineSecrets = useCallback(() => {
        mineAbortRef.current?.abort();
        reissuingRef.current = false;
        setReissuedResult(null);
        setConfirmReissueRoomId('');
        setReissuingRoomId('');
        setReissueError('');
    }, []);

    useEffect(() => () => {
        recoverAbortRef.current?.abort();
        mineAbortRef.current?.abort();
    }, []);

    const loadMyRooms = useCallback(async () => {
        mineAbortRef.current?.abort();
        const controller = new AbortController();
        mineAbortRef.current = controller;
        setLoadingRooms(true);
        setRoomsError('');
        try {
            const { rooms } = await getMyFriendRooms(controller.signal);
            if (!controller.signal.aborted) {
                setMyRooms(rooms);
                setRevokedRoomIds(new Set());
            }
        } catch (err) {
            if (!controller.signal.aborted) {
                const resolved = resolveRecoveryError(err, 'mine');
                setRoomsError(resolved.message);
            }
        } finally {
            if (!controller.signal.aborted) setLoadingRooms(false);
        }
    }, []);

    const switchTab = nextTab => {
        if (nextTab === tab) return;
        clearRecoverSecrets();
        clearMineSecrets();
        setTab(nextTab);
        if (nextTab === 'mine') {
            void loadMyRooms();
        }
    };

    const handleRecoverSubmit = async event => {
        event.preventDefault();
        if (recoveringRef.current) return;
        let normalizedCode;
        try {
            normalizedCode = validateRecoveryCodeInput(codeInput);
        } catch (err) {
            setRecoverError(err.message);
            return;
        }
        const operationId = createOperationId();
        recoverAbortRef.current?.abort();
        const controller = new AbortController();
        recoverAbortRef.current = controller;
        recoveringRef.current = true;
        setRecovering(true);
        setRecoverError('');
        setPendingOperationId('');
        setStatusConfirmedRoom(null);
        setAlreadyOwnerRoom(null);

        try {
            const data = await recoverRoomOwner(controller.signal, {
                recoveryCode: normalizedCode,
                operationId
            });
            if (controller.signal.aborted) return;
            const roomMeta = buildNonSensitiveFriendRoomMeta(data);
            setCodeInput('');
            setRecoveredResult({
                room: roomMeta,
                recoveryCode: data.recoveryCode
            });
            setRecoverConfirmed(false);
        } catch (err) {
            if (controller.signal.aborted) return;
            const resolved = resolveRecoveryError(err, 'recover');
            setRecoverError(resolved.message);
            if (resolved.needsStatusCheck) {
                setPendingOperationId(operationId);
            }
            if (resolved.alreadyOwner) {
                setAlreadyOwnerRoom({
                    roomId: resolved.roomId,
                    name: resolved.roomName || '내 친구 방',
                    meetingState: resolved.meetingState || null
                });
            }
        } finally {
            recoveringRef.current = false;
            if (!controller.signal.aborted) setRecovering(false);
        }
    };

    const handleCheckOperationStatus = async () => {
        if (!pendingOperationId || checkingStatus) return;
        recoverAbortRef.current?.abort();
        const controller = new AbortController();
        recoverAbortRef.current = controller;
        setCheckingStatus(true);
        setRecoverError('');
        try {
            const data = await getOwnerRecoveryOperation(controller.signal, pendingOperationId);
            if (controller.signal.aborted) return;
            const roomMeta = buildNonSensitiveFriendRoomMeta(data);
            setCodeInput('');
            setPendingOperationId('');
            setStatusConfirmedRoom(roomMeta);
        } catch (err) {
            if (controller.signal.aborted) return;
            const resolved = resolveRecoveryError(err, 'status');
            setRecoverError(resolved.message);
            if (err.status === 404 || err.code === 'RECOVERY_OPERATION_NOT_FOUND') {
                setPendingOperationId('');
            }
        } finally {
            if (!controller.signal.aborted) setCheckingStatus(false);
        }
    };

    const handleReissueAfterConfirm = async roomMeta => {
        if (!roomMeta?.roomId || reissuingRef.current) return;
        recoverAbortRef.current?.abort();
        const controller = new AbortController();
        recoverAbortRef.current = controller;
        reissuingRef.current = true;
        setReissuingFromRecover(true);
        setRecoverError('');
        try {
            const data = await reissueOwnerRecoveryCode(controller.signal, roomMeta.roomId);
            if (controller.signal.aborted) return;
            setCodeInput('');
            setPendingOperationId('');
            setStatusConfirmedRoom(null);
            setAlreadyOwnerRoom(null);
            setRecoveredResult({
                room: roomMeta,
                recoveryCode: data.recoveryCode
            });
            setRecoverConfirmed(false);
        } catch (err) {
            if (controller.signal.aborted) return;
            const resolved = resolveRecoveryError(err, 'reissue');
            setRecoverError(resolved.message);
        } finally {
            reissuingRef.current = false;
            if (!controller.signal.aborted) setReissuingFromRecover(false);
        }
    };

    const handleReissueInMine = async room => {
        if (!room?.roomId || reissuingRef.current) return;
        mineAbortRef.current?.abort();
        const controller = new AbortController();
        mineAbortRef.current = controller;
        reissuingRef.current = true;
        setReissuingRoomId(room.roomId);
        setReissueError('');
        setReissuedResult(null);
        try {
            const data = await reissueOwnerRecoveryCode(controller.signal, room.roomId);
            if (controller.signal.aborted) return;
            setConfirmReissueRoomId('');
            setReissuedResult({
                roomId: data.roomId,
                roomName: room.name || room.roomName || '친구 방',
                recoveryCode: data.recoveryCode
            });
        } catch (err) {
            if (controller.signal.aborted) return;
            const resolved = resolveRecoveryError(err, 'reissue');
            setReissueError(resolved.message);
            if (resolved.ownerRevoked) {
                setRevokedRoomIds(prev => new Set(prev).add(room.roomId));
                setConfirmReissueRoomId('');
            }
        } finally {
            reissuingRef.current = false;
            if (!controller.signal.aborted) setReissuingRoomId('');
        }
    };

    const handleEnterRecoveredRoom = room => {
        clearRecoverSecrets();
        clearMineSecrets();
        onEnterRoom?.(room);
    };

    const handleDoneClose = () => {
        clearRecoverSecrets();
        clearMineSecrets();
        onClose?.();
    };

    return (
        <section className={s.list}>
            <h2 id="pass-title">친구 방 방장 관리</h2>
            <p>방별 복구 코드로 방장 권한을 복구하거나, 현재 방장인 방의 코드를 재발급할 수 있어요.</p>

            <div
                className={s.tabBar}
                role="tablist"
                aria-label="방장 관리 메뉴"
                onKeyDown={event => {
                    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                        event.preventDefault();
                        const nextTab = tab === 'recover' ? 'mine' : 'recover';
                        switchTab(nextTab);
                        (nextTab === 'recover' ? recoverTabRef : mineTabRef).current?.focus();
                    }
                }}
            >
                <button
                    ref={recoverTabRef}
                    type="button"
                    role="tab"
                    id="tab-owner-recover"
                    aria-selected={tab === 'recover'}
                    aria-controls="panel-owner-recover"
                    className={tab === 'recover' ? s.tabActive : s.tabBtn}
                    onClick={() => switchTab('recover')}
                >
                    방장 권한 복구
                </button>
                <button
                    ref={mineTabRef}
                    type="button"
                    role="tab"
                    id="tab-owner-mine"
                    aria-selected={tab === 'mine'}
                    aria-controls="panel-owner-mine"
                    className={tab === 'mine' ? s.tabActive : s.tabBtn}
                    onClick={() => switchTab('mine')}
                >
                    내 친구 방
                </button>
            </div>

            {tab === 'recover' ? (
                <div id="panel-owner-recover" role="tabpanel" aria-labelledby="tab-owner-recover" className={s.tabPanel}>
                    {recoveredResult ? (
                        <div className={s.createForm}>
                            <div className={s.infoBox} role="status">
                                <strong>{recoveredResult.room.name}</strong>
                                <p>
                                    {recoveredResult.room.meetingState === 'RETAINED'
                                        ? `모임 종료 · 보관 중${recoveredResult.room.retainUntil ? ` (${formatRetainDateKo(recoveredResult.room.retainUntil)}까지)` : ''}`
                                        : '모임 진행 중'}
                                </p>
                                {recoveredResult.room.meetingState === 'RETAINED' && (
                                    <p className={s.scopeNote}>
                                        보관 중 복구는 실제 입장이 아니므로 모임이나 30일 보관 기한을 갱신하지 않아요.
                                    </p>
                                )}
                            </div>
                            <RecoveryCodeCard
                                code={recoveredResult.recoveryCode}
                                title="새 방장 복구 코드 (1회 표시)"
                                warning="이전 방장의 관리 권한과 사용한 코드는 회수되었어요. 새 코드는 지금 한 번만 표시되니 반드시 보관해 주세요."
                                requireConfirm
                                confirmed={recoverConfirmed}
                                onConfirmedChange={setRecoverConfirmed}
                            />
                            {recoveredResult.room.meetingState === 'RETAINED' ? (
                                <div className={s.stackActions}>
                                    <button
                                        type="button"
                                        className={s.primary}
                                        disabled={!recoverConfirmed}
                                        onClick={handleDoneClose}
                                    >
                                        보관 확인 후 닫기
                                    </button>
                                    <button
                                        type="button"
                                        className={s.secondaryAction}
                                        disabled={!recoverConfirmed}
                                        onClick={() => handleEnterRecoveredRoom(recoveredResult.room)}
                                    >
                                        방으로 이동해 새 모임 시작하기
                                    </button>
                                </div>
                            ) : (
                                <button
                                    type="button"
                                    className={s.primary}
                                    disabled={!recoverConfirmed}
                                    onClick={() => handleEnterRecoveredRoom(recoveredResult.room)}
                                >
                                    코드 보관 확인 후 방으로 들어가기
                                </button>
                            )}
                        </div>
                    ) : statusConfirmedRoom ? (
                        <div className={s.createForm}>
                            <div className={s.infoBox} role="status">
                                <strong>{statusConfirmedRoom.name} · 방장 권한 복구 완료</strong>
                                <p>
                                    응답이 유실되었지만 현재 세션이 이 방의 방장임을 확인했어요.
                                    원문 코드는 서버에 보관되지 않아 다시 보여드릴 수 없으니, 지금 새 복구 코드를 재발급해 보관해 주세요.
                                </p>
                            </div>
                            {recoverError && <p className={s.formError} role="alert">{recoverError}</p>}
                            <button
                                type="button"
                                className={s.primary}
                                disabled={reissuingFromRecover}
                                onClick={() => void handleReissueAfterConfirm(statusConfirmedRoom)}
                            >
                                {reissuingFromRecover ? '새 복구 코드 발급 중…' : '새 복구 코드 즉시 재발급'}
                            </button>
                        </div>
                    ) : (
                        <form className={s.createForm} onSubmit={handleRecoverSubmit}>
                            <div className={s.infoBox}>
                                <p>
                                    유효한 방별 복구 코드를 입력하면 이 기기(현재 게스트 세션)로 방장 권한이 이전돼요.
                                    이전 방장의 관리 권한과 사용한 코드는 즉시 회수되며, 기존 참여자의 접속·좌석·공부와 초대·자료·모임 상태·보관 기한은 유지돼요.
                                </p>
                                <p className={s.scopeNote}>
                                    복구는 해당 방 권한만 옮기며 다른 방·개인 공부 기록·작성자 신분은 옮기지 않아요.
                                    방장 권한과 복구 코드를 모두 잃은 경우 방장 자동 승계는 없으며, 유효한 초대 링크로 일반 참여만 가능해요.
                                </p>
                            </div>
                            <label className={s.field}>
                                <span>방별 복구 코드</span>
                                <input
                                    type="text"
                                    value={codeInput}
                                    onChange={event => {
                                        setCodeInput(event.target.value);
                                        setRecoverError('');
                                        setAlreadyOwnerRoom(null);
                                    }}
                                    placeholder="예: ABCD-EFGH-1234-5678-90JK-MNPQ-RS"
                                    autoComplete="off"
                                    spellCheck={false}
                                    disabled={recovering || checkingStatus}
                                    required
                                />
                            </label>
                            <p className={s.scopeNote}>
                                공백과 하이픈(-), 대소문자는 자동으로 정리해 확인해요.
                            </p>
                            {recoverError && <p className={s.formError} role="alert">{recoverError}</p>}
                            {alreadyOwnerRoom?.roomId && (
                                <div className={s.stackActions}>
                                    <button
                                        type="button"
                                        className={s.secondaryAction}
                                        disabled={reissuingFromRecover}
                                        onClick={() => void handleReissueAfterConfirm(alreadyOwnerRoom)}
                                    >
                                        {reissuingFromRecover ? '새 복구 코드 발급 중…' : '이 방의 새 복구 코드 재발급'}
                                    </button>
                                </div>
                            )}
                            {pendingOperationId && (
                                <button
                                    type="button"
                                    className={s.secondaryAction}
                                    disabled={checkingStatus}
                                    onClick={() => void handleCheckOperationStatus()}
                                >
                                    {checkingStatus ? '복구 결과 확인 중…' : '복구 결과 확인'}
                                </button>
                            )}
                            <button
                                type="submit"
                                className={s.primary}
                                disabled={recovering || checkingStatus || !codeInput.trim()}
                            >
                                {recovering ? '방장 권한 복구 중…' : '방장 권한 복구하기'}
                            </button>
                        </form>
                    )}
                </div>
            ) : (
                <div id="panel-owner-mine" role="tabpanel" aria-labelledby="tab-owner-mine" className={s.tabPanel}>
                    {reissuedResult && (
                        <div className={s.createForm}>
                            <RecoveryCodeCard
                                code={reissuedResult.recoveryCode}
                                title={`${reissuedResult.roomName} · 새 복구 코드 (1회 표시)`}
                                warning="이전 복구 코드는 즉시 무효화되었어요. 새 코드는 지금 한 번만 표시되니 안전하게 보관해 주세요."
                            />
                            <button
                                type="button"
                                className={s.secondaryAction}
                                onClick={() => setReissuedResult(null)}
                            >
                                복구 코드 확인 완료 (화면에서 지우기)
                            </button>
                        </div>
                    )}
                    {reissueError && (
                        <div className={s.createForm}>
                            <p className={s.formError} role="alert">{reissueError}</p>
                            {revokedRoomIds.size > 0 && (
                                <button
                                    type="button"
                                    className={s.secondaryAction}
                                    onClick={() => switchTab('recover')}
                                >
                                    방장 권한 복구로 이동
                                </button>
                            )}
                        </div>
                    )}
                    <div className={s.mineHeader}>
                        <span className={s.scopeNote}>
                            유효한 현재 방장은 기존 코드 없이 새 복구 코드를 발급할 수 있어요(기존 방 최초 발급 포함).
                        </span>
                        <button
                            type="button"
                            className={s.inlineBtn}
                            disabled={loadingRooms}
                            onClick={() => void loadMyRooms()}
                        >
                            {loadingRooms ? '불러오는 중…' : '새로고침'}
                        </button>
                    </div>
                    {roomsError && (
                        <div className={s.createForm}>
                            <p className={s.formError} role="alert">{roomsError}</p>
                            <button type="button" className={s.secondaryAction} onClick={() => void loadMyRooms()}>
                                다시 시도
                            </button>
                        </div>
                    )}
                    {!loadingRooms && !roomsError && myRooms.length === 0 && (
                        <p className={s.infoBox} role="status">
                            현재 방장 권한을 가진 친구 방이 없어요. 새 친구 방을 만들거나 복구 코드로 방장 권한을 복구할 수 있어요.
                        </p>
                    )}
                    <div className={s.mineList}>
                        {myRooms.map(item => {
                            const roomId = item.roomId;
                            const roomName = item.name || item.roomName || '친구 방';
                            const isRetained = item.meetingState === 'RETAINED';
                            const isRevoked = revokedRoomIds.has(roomId);
                            const isConfirming = confirmReissueRoomId === roomId;
                            const isBusy = reissuingRoomId === roomId;
                            const roomMeta = buildNonSensitiveFriendRoomMeta(item);
                            return (
                                <article key={roomId} className={s.mineCard}>
                                    <div className={s.mineMeta}>
                                        <strong>{roomName}</strong>
                                        <span className={s.statusBadge}>
                                            {isRevoked
                                                ? '권한 회수됨'
                                                : (isRetained ? '모임 종료 · 보관 중' : '모임 진행 중')}
                                        </span>
                                    </div>
                                    {isRetained && item.retainUntil && (
                                        <p className={s.scopeNote}>
                                            보관 기한: {formatRetainDateKo(item.retainUntil)}까지
                                        </p>
                                    )}
                                    {isConfirming ? (
                                        <div className={s.confirmBox}>
                                            <p className={s.scopeNote}>
                                                새 복구 코드를 발급하면 이전 코드는 즉시 무효화돼요. 계속할까요?
                                            </p>
                                            <div className={s.mineActions}>
                                                <button
                                                    type="button"
                                                    className={s.inlinePrimary}
                                                    disabled={isBusy}
                                                    onClick={() => void handleReissueInMine(item)}
                                                >
                                                    {isBusy ? '발급 중…' : '새 코드 발급'}
                                                </button>
                                                <button
                                                    type="button"
                                                    className={s.inlineBtn}
                                                    disabled={isBusy}
                                                    onClick={() => setConfirmReissueRoomId('')}
                                                >
                                                    취소
                                                </button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className={s.mineActions}>
                                            {!isRevoked && (
                                                <button
                                                    type="button"
                                                    className={s.inlineBtn}
                                                    disabled={Boolean(reissuingRoomId)}
                                                    onClick={() => {
                                                        setReissueError('');
                                                        setConfirmReissueRoomId(roomId);
                                                    }}
                                                >
                                                    {item.hasRecoveryCode === false ? '복구 코드 최초 발급' : '복구 코드 재발급'}
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                className={s.inlineBtn}
                                                onClick={() => handleEnterRecoveredRoom(roomMeta)}
                                            >
                                                {isRetained ? '방 열기' : '방 들어가기'}
                                            </button>
                                        </div>
                                    )}
                                </article>
                            );
                        })}
                    </div>
                    <p className={s.scopeNote}>
                        공동 관리자·내보내기·초대 링크 교체는 후속 기능으로 아직 제공되지 않아요.
                    </p>
                </div>
            )}
        </section>
    );
}
