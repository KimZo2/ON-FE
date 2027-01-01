// 4-2 친구 방 모임 시간·연장·보관 상태 계산 및 서버 시각 동기화 유틸리티
export const EXTEND_WINDOW_MS = 30 * 60 * 1000;
export const FIVE_MINUTE_WARNING_MS = 5 * 60 * 1000;
export const EXTEND_BY_MINUTES = 120;
export const RETAIN_DAYS = 30;

export function parseUtcMs(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string' || !value.trim()) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
}

export function createClockAnchor(serverNow, monoNow = performance.now()) {
    const serverNowMs = parseUtcMs(serverNow);
    if (serverNowMs === null) return null;
    return { serverNowMs, monoNowMs: monoNow };
}

export function estimateServerNowMs(source, monoNow = performance.now()) {
    const serverNowMs = parseUtcMs(source?.serverNowMs ?? source?.serverNow);
    if (serverNowMs === null) return null;
    const receivedAt = Number.isFinite(source?.serverClockReceivedAt)
        ? source.serverClockReceivedAt
        : (Number.isFinite(source?.monoNowMs) ? source.monoNowMs : monoNow);
    return serverNowMs + Math.max(0, monoNow - receivedAt);
}

export function evaluateMeetingClock(meeting, monoNow = performance.now()) {
    const serverNowMs = estimateServerNowMs(meeting, monoNow);
    const meetingEndsAtMs = parseUtcMs(meeting?.meetingEndsAt);
    const retainUntilMs = parseUtcMs(meeting?.retainUntil);
    const state = meeting?.meetingState || (meetingEndsAtMs !== null ? 'ACTIVE' : null);

    const remainingMs = serverNowMs !== null && meetingEndsAtMs !== null
        ? meetingEndsAtMs - serverNowMs
        : null;
    const retainRemainingMs = serverNowMs !== null && retainUntilMs !== null
        ? retainUntilMs - serverNowMs
        : null;

    // now >= meetingEndsAt 은 종료, now >= retainUntil 은 보관 만료
    const isEnded = state === 'RETAINED'
        || (remainingMs !== null && remainingMs <= 0);
    const isRetentionExpired = retainRemainingMs !== null && retainRemainingMs <= 0;

    // 종료 30분 전 이상이고 종료 시각 미만일 때만 연장 가능
    const canExtend = state === 'ACTIVE'
        && remainingMs !== null
        && remainingMs > 0
        && remainingMs <= EXTEND_WINDOW_MS;

    // 5분 전 안내는 서버 시각 기준으로 FE에서만 표시
    const isFiveMinuteWarning = state === 'ACTIVE'
        && remainingMs !== null
        && remainingMs > 0
        && remainingMs <= FIVE_MINUTE_WARNING_MS;

    const msUntilExtendWindow = state === 'ACTIVE' && remainingMs !== null && remainingMs > EXTEND_WINDOW_MS
        ? remainingMs - EXTEND_WINDOW_MS
        : 0;

    return {
        state,
        serverNowMs,
        meetingEndsAtMs,
        retainUntilMs,
        remainingMs,
        retainRemainingMs,
        isEnded,
        isRetentionExpired,
        canExtend,
        isFiveMinuteWarning,
        msUntilExtendWindow
    };
}

// 늦게 도착한 이전 모임·이전 종료 시각 이벤트가 최신 상태를 덮지 않도록 병합한다.
export function reconcileMeetingState(current, incoming, monoNow = performance.now()) {
    if (!incoming || typeof incoming !== 'object') return current;
    if (incoming.roomId && current?.roomId && incoming.roomId !== current.roomId) {
        return current;
    }

    const currentMeetingId = current?.meetingId != null ? String(current.meetingId) : null;
    const incomingMeetingId = incoming.meetingId != null ? String(incoming.meetingId) : null;
    const eventType = incoming.type || null;

    // STOMP 이벤트(EXTENDED / ENDED)는 현재 모임과 다른 이전 모임 이벤트를 무시한다.
    if (eventType && currentMeetingId && incomingMeetingId && incomingMeetingId !== currentMeetingId) {
        return current;
    }

    const currentEndsAtMs = parseUtcMs(current?.meetingEndsAt);
    const incomingEndsAtMs = parseUtcMs(incoming.meetingEndsAt);
    const incomingEndedAtMs = parseUtcMs(incoming.endedAt);
    const currentServerNowMs = parseUtcMs(current?.serverNow);
    const incomingServerNowMs = parseUtcMs(incoming.serverNow);

    const sameMeeting = !currentMeetingId || !incomingMeetingId || currentMeetingId === incomingMeetingId;

    if (eventType === 'EXTENDED') {
        if (sameMeeting && current?.meetingState === 'RETAINED') return current;
        if (incomingEndsAtMs === null) return current;
        if (sameMeeting && currentEndsAtMs !== null && incomingEndsAtMs < currentEndsAtMs) {
            return current;
        }
        if (sameMeeting && currentEndsAtMs !== null && incomingEndsAtMs === currentEndsAtMs) {
            if (incomingServerNowMs === null || (currentServerNowMs !== null && incomingServerNowMs <= currentServerNowMs)) {
                return current;
            }
        }
        return {
            ...current,
            meetingId: incoming.meetingId ?? current?.meetingId ?? null,
            meetingState: 'ACTIVE',
            meetingEndsAt: incoming.meetingEndsAt,
            retainUntil: null,
            serverNow: incoming.serverNow ?? current?.serverNow ?? null,
            serverClockReceivedAt: incoming.serverNow ? monoNow : (current?.serverClockReceivedAt ?? null)
        };
    }

    if (eventType === 'ENDED') {
        // 이미 더 늦은 시각으로 연장된 상태에서 지연 도착한 이전 종료 이벤트 무시
        if (sameMeeting && currentEndsAtMs !== null && incomingEndedAtMs !== null && incomingEndedAtMs < currentEndsAtMs) {
            return current;
        }
        return {
            ...current,
            meetingId: incoming.meetingId ?? current?.meetingId ?? null,
            meetingState: 'RETAINED',
            meetingEndsAt: incoming.endedAt ?? current?.meetingEndsAt ?? null,
            endedAt: incoming.endedAt ?? current?.meetingEndsAt ?? null,
            retainUntil: incoming.retainUntil ?? current?.retainUntil ?? null,
            serverNow: incoming.serverNow ?? current?.serverNow ?? null,
            serverClockReceivedAt: incoming.serverNow ? monoNow : (current?.serverClockReceivedAt ?? null)
        };
    }

    // HTTP 응답(연장 성공, 409 MEETING_ALREADY_EXTENDED 동기화 등)
    const nextState = incoming.meetingState
        ?? (incoming.retainUntil && !incoming.meetingEndsAt ? 'RETAINED' : (current?.meetingState ?? 'ACTIVE'));

    if (sameMeeting && current?.meetingState === 'RETAINED' && nextState === 'ACTIVE') {
        return current;
    }

    if (sameMeeting && nextState === 'ACTIVE' && currentEndsAtMs !== null && incomingEndsAtMs !== null && incomingEndsAtMs < currentEndsAtMs) {
        return current;
    }

    const nextEndsAt = Object.hasOwn(incoming, 'meetingEndsAt')
        ? incoming.meetingEndsAt
        : (current?.meetingEndsAt ?? null);
    const nextRetainUntil = Object.hasOwn(incoming, 'retainUntil')
        ? incoming.retainUntil
        : (nextState === 'ACTIVE' ? null : (current?.retainUntil ?? null));
    const shouldUpdateClock = incomingServerNowMs !== null
        && (currentServerNowMs === null || incomingServerNowMs >= currentServerNowMs || !sameMeeting);

    return {
        ...current,
        meetingId: incoming.meetingId ?? current?.meetingId ?? null,
        meetingState: nextState,
        meetingEndsAt: nextEndsAt,
        endedAt: incoming.endedAt ?? (nextState === 'RETAINED' ? (nextEndsAt ?? current?.endedAt ?? null) : null),
        retainUntil: nextRetainUntil,
        durationHours: incoming.durationHours ?? current?.durationHours ?? null,
        serverNow: shouldUpdateClock ? incoming.serverNow : (current?.serverNow ?? null),
        serverClockReceivedAt: shouldUpdateClock ? monoNow : (current?.serverClockReceivedAt ?? null)
    };
}

export function formatRemainingDuration(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '00:00';
    const totalSeconds = Math.ceil(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const mm = String(minutes).padStart(2, '0');
    const ss = String(seconds).padStart(2, '0');
    return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatMeetingTimeKo(iso) {
    const ms = parseUtcMs(iso);
    if (ms === null) return '';
    return new Date(ms).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
}

export function formatRetainDateKo(iso) {
    const ms = parseUtcMs(iso);
    if (ms === null) return '';
    return new Date(ms).toLocaleString('ko-KR', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
}

// 종료 화면에서의 명시적 재입장 실패 시 종료 맥락과 초대 링크 입력 경로를 유지할 오류 문구와 폼 열림 여부를 계산한다.
export function resolveEndedReentryError(error, mode = 'host') {
    const fallback = error?.name === 'TimeoutError'
        ? '응답이 늦어지고 있어요.'
        : (error instanceof TypeError || error instanceof SyntaxError
            ? '서버에 연결할 수 없어요.'
            : (error?.message || '연결을 확인할 수 없어요.'));
    const isAuthOrInviteFailure = error?.code === 'INVALID_INVITE'
        || error?.code === 'INVITE_INVALID'
        || error?.code === 'ACCESS_DENIED'
        || error?.code === 'SECURITY_001'
        || error?.status === 403
        || error?.status === 404;
    if (mode === 'host' && isAuthOrInviteFailure) {
        return {
            message: '방장 자격으로 바로 다시 입장할 수 없어요. 방장에게 받은 유효한 초대 링크로 다시 입장해 주세요.',
            openInviteForm: true
        };
    }
    return {
        message: fallback,
        openInviteForm: mode === 'invite'
    };
}
