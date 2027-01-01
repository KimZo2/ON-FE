'use client';

import { useState } from 'react';
import s from './recovery.module.css';

/**
 * 방장 복구 코드 1회 표시 카드.
 * 원문 코드는 부모 메모리 상태에서만 전달받으며 브라우저 저장소·URL·로그에 기록하지 않는다.
 */
export default function RecoveryCodeCard({
    code,
    title = '방장 복구 코드 (1회 표시)',
    warning = '이 코드는 지금 한 번만 보여드려요. 창을 닫거나 새로고침하면 다시 볼 수 없어요.',
    ownershipNote = '초대 링크와 별개예요. 이 코드를 가진 사람은 이 방의 방장 권한을 가져갈 수 있으니 다른 사람에게 공유하지 말고 안전하게 보관해 주세요.',
    requireConfirm = false,
    confirmed = false,
    onConfirmedChange,
    missingMessage = '이전 요청이 이미 처리되어 복구 코드를 다시 표시할 수 없어요. 아래에서 새 복구 코드를 재발급해 보관해 주세요.',
    onReissueFallback,
    reissuing = false
}) {
    const [copyStatus, setCopyStatus] = useState('');

    const handleCopy = async () => {
        if (!code) return;
        setCopyStatus('');
        try {
            await navigator.clipboard.writeText(code);
            setCopyStatus('복구 코드를 복사했어요. 다른 사람에게 공유되지 않는 안전한 곳에 보관해 주세요.');
        } catch {
            setCopyStatus('자동 복사가 지원되지 않아요. 아래 입력란을 눌러 직접 복사해 주세요.');
        }
    };

    if (!code) {
        return (
            <section className={`${s.card} ${s.cardMissing}`} aria-label={title}>
                <div className={s.header}>
                    <span className={s.badge}>복구 코드 재발급 필요</span>
                </div>
                <p className={s.warning} role="status">{missingMessage}</p>
                {onReissueFallback && (
                    <button
                        type="button"
                        className={s.copyBtn}
                        disabled={reissuing}
                        onClick={onReissueFallback}
                    >
                        {reissuing ? '새 복구 코드 발급 중…' : '새 복구 코드 재발급'}
                    </button>
                )}
            </section>
        );
    }

    return (
        <section className={s.card} aria-label={title}>
            <div className={s.header}>
                <span className={s.badge}>{title}</span>
            </div>
            <p className={s.warning} role="status">{warning}</p>
            <p className={s.note}>{ownershipNote}</p>
            <div className={s.codeBox}>
                <label className={s.note}>
                    복구 코드 (직접 선택 복사 가능)
                    <input
                        className={s.codeInput}
                        type="text"
                        readOnly
                        value={code}
                        autoComplete="off"
                        spellCheck={false}
                        aria-label="방장 복구 코드"
                        onFocus={event => event.target.select()}
                    />
                </label>
                <button type="button" className={s.copyBtn} onClick={handleCopy}>
                    복구 코드 복사
                </button>
                {copyStatus && <p className={s.status} role="status">{copyStatus}</p>}
            </div>
            {requireConfirm && (
                <label className={s.checkRow}>
                    <input
                        type="checkbox"
                        checked={confirmed}
                        onChange={event => onConfirmedChange?.(event.target.checked)}
                    />
                    <span>복구 코드를 안전한 곳에 보관했고, 닫으면 다시 볼 수 없음을 확인했어요.</span>
                </label>
            )}
        </section>
    );
}
