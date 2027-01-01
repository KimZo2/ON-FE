// 4-3 방장 복구 코드 입력 정규화·오류 분류·응답 유실 안전 처리 및 비밀 비노출 유틸리티

export const MIN_RECOVERY_CODE_LENGTH = 26;

export const RECOVERY_ERROR_MESSAGES = Object.freeze({
    INVALID_OR_EXPIRED: '복구 코드를 확인할 수 없거나 이미 사용되었거나 만료된 방이에요.',
    RATE_LIMITED: '복구 시도가 너무 많아요. 잠시 후 다시 시도해 주세요.',
    SESSION_EXPIRED: '게스트 이용 시간이 끝났어요. 다시 연결한 뒤 진행해 주세요.',
    SERVICE_UNAVAILABLE: '일시적인 장애로 복구 요청을 처리할 수 없어요. 잠시 후 다시 시도해 주세요.',
    OWNER_REVOKED: '방장 권한이 없거나 다른 기기에서 회수되었어요. 일반 참여는 유지되며, 유효한 복구 코드가 있다면 광장의 방장 복구에서 권한을 다시 가져올 수 있어요.',
    ALREADY_OWNER: '이미 이 방의 현재 방장이에요. 기존 복구 코드는 소모되지 않았어요. 새 코드가 필요하면 바로 재발급해 주세요.',
    OPERATION_CONFLICT: '이미 처리 중인 복구 요청이에요. 자동 재시도 대신 아래에서 복구 결과를 확인하거나 새 요청으로 진행해 주세요.',
    RECOVER_NETWORK_LOST: '복구 응답을 확인하지 못했어요. 서버에서 권한 이전이 완료되었을 수 있으니 자동 재시도 대신 아래에서 복구 결과를 확인해 주세요.',
    REISSUE_NETWORK_LOST: '재발급 응답을 확인하지 못했어요. 이전 복구 코드는 무효화되었을 수 있으니 방장 권한이 유지된다면 새 코드를 다시 발급해 주세요.',
    STATUS_NOT_CONFIRMED: '복구 완료가 확인되지 않았어요. 이전 코드로 다시 시도하거나, 다른 기기에서 권한이 이전되었는지 확인해 주세요.',
    ROOM_NOT_FOUND: '방을 찾을 수 없거나 보관 기한이 만료되었어요.'
});

const OWNER_REVOKED_CODES = new Set([
    'SECURITY_001',
    'FORBIDDEN',
    'ACCESS_DENIED',
    'OWNER_REQUIRED',
    'NOT_ROOM_OWNER',
    'ROOM_OWNER_REQUIRED',
    'OWNER_PERMISSION_REVOKED'
]);

const ALREADY_OWNER_CODES = new Set([
    'ALREADY_ROOM_OWNER',
    'ALREADY_OWNER',
    'OWNER_ALREADY_ASSIGNED'
]);

const INVALID_RECOVERY_CODES = new Set([
    'RECOVERY_CODE_INVALID',
    'INVALID_RECOVERY_CODE',
    'RECOVERY_FAILED',
    'INVALID_CODE',
    'CLOSED_OR_NOT_FOUND',
    'ROOM_005'
]);

const RATE_LIMIT_CODES = new Set([
    'RECOVERY_RATE_LIMITED',
    'TOO_MANY_REQUESTS',
    'RATE_LIMITED'
]);

const SERVICE_UNAVAILABLE_CODES = new Set([
    'RECOVERY_TEMPORARILY_UNAVAILABLE',
    'SERVICE_UNAVAILABLE'
]);

const OPERATION_CONFLICT_CODES = new Set([
    'RECOVERY_OPERATION_CONFLICT'
]);

const OPERATION_NOT_FOUND_CODES = new Set([
    'RECOVERY_OPERATION_NOT_FOUND',
    'OPERATION_NOT_FOUND'
]);

/**
 * Crockford Base32 정규화: 공백·하이픈 제거, 대문자 변환, I/L→1, O→0.
 * 엔트로피를 줄이지 않고 FE·BE 입력 형식을 일치시킨다.
 */
export function normalizeRecoveryCodeInput(raw) {
    if (typeof raw !== 'string') return '';
    return raw
        .replace(/[\s-]+/g, '')
        .toUpperCase()
        .replace(/[IL]/g, '1')
        .replace(/O/g, '0');
}

export function validateRecoveryCodeInput(raw) {
    const normalized = normalizeRecoveryCodeInput(raw);
    if (!normalized || normalized.length < MIN_RECOVERY_CODE_LENGTH || normalized.length > 128) {
        throw Object.assign(
            new Error('복구 코드를 정확히 입력해 주세요.'),
            { code: 'INVALID_REQUEST' }
        );
    }
    if (!/^[0-9A-HJKMNP-TV-Z]+$/.test(normalized)) {
        throw Object.assign(
            new Error('복구 코드 형식을 다시 확인해 주세요.'),
            { code: 'INVALID_REQUEST' }
        );
    }
    return normalized;
}

export function createOperationId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    throw new Error('안전한 요청 식별자를 생성할 수 없는 환경이에요.');
}

export function isRecoveryNetworkLossError(error) {
    if (!error) return false;
    if (error.name === 'AbortError') return false;
    if (typeof error.status === 'number' && error.status >= 400 && error.status < 500) return false;
    if (error.status === 502 || error.status === 504) return true;
    return error.name === 'TimeoutError'
        || error instanceof TypeError
        || error instanceof SyntaxError
        || error.code === 'NETWORK_ERROR'
        || error.code === 'TIMEOUT';
}

export function isOwnerRevokedError(error) {
    if (!error) return false;
    if (error.status === 403) return true;
    return Boolean(error.code && OWNER_REVOKED_CODES.has(error.code));
}

export function isAlreadyOwnerError(error) {
    if (!error) return false;
    if (error.data?.alreadyOwner === true) return true;
    return Boolean(error.code && ALREADY_OWNER_CODES.has(error.code));
}

export function isRateLimitError(error) {
    if (!error) return false;
    if (error.status === 429) return true;
    return Boolean(error.code && RATE_LIMIT_CODES.has(error.code));
}

export function parseRetryAfterSeconds(headerValue, nowMs = Date.now()) {
    if (headerValue == null) return null;
    const raw = String(headerValue).trim();
    if (!raw) return null;
    if (/^\d+$/.test(raw)) {
        const seconds = Number(raw);
        return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
    }
    const targetMs = Date.parse(raw);
    if (!Number.isFinite(targetMs)) return null;
    const diffSec = Math.ceil((targetMs - nowMs) / 1000);
    return diffSec > 0 ? diffSec : null;
}

/**
 * 방장 복구·재발급·결과 확인 오류를 계약에 맞게 분류한다.
 * - 잘못된 코드·사용된 코드·만료된 방은 404 RECOVERY_CODE_INVALID 단일 문구로 외부 비구분 처리한다.
 * - 네트워크·타임아웃·프록시 502/504 응답 유실은 자동 재시도 대신 수동 결과 확인 또는 재발급으로 안내한다.
 */
export function resolveRecoveryError(error, context = 'recover') {
    if (!error) {
        return {
            message: '요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.',
            needsStatusCheck: false,
            ownerRevoked: false,
            alreadyOwner: false,
            operationConflict: false,
            sessionExpired: false,
            rateLimited: false
        };
    }

    if (error.status === 401) {
        return {
            message: RECOVERY_ERROR_MESSAGES.SESSION_EXPIRED,
            needsStatusCheck: false,
            ownerRevoked: false,
            alreadyOwner: false,
            operationConflict: false,
            sessionExpired: true,
            rateLimited: false
        };
    }

    if (isRateLimitError(error)) {
        const retrySec = Number(error.retryAfterSeconds ?? error.data?.retryAfterSeconds);
        const suffix = Number.isFinite(retrySec) && retrySec > 0
            ? ` (${Math.ceil(retrySec)}초 후 다시 시도해 주세요.)`
            : '';
        return {
            message: suffix
                ? `복구 시도가 너무 많아요.${suffix}`
                : RECOVERY_ERROR_MESSAGES.RATE_LIMITED,
            needsStatusCheck: false,
            ownerRevoked: false,
            alreadyOwner: false,
            operationConflict: false,
            sessionExpired: false,
            rateLimited: true,
            retryAfterSeconds: Number.isFinite(retrySec) && retrySec > 0 ? Math.ceil(retrySec) : null
        };
    }

    if (error.status === 503 || (error.code && SERVICE_UNAVAILABLE_CODES.has(error.code))) {
        return {
            message: RECOVERY_ERROR_MESSAGES.SERVICE_UNAVAILABLE,
            needsStatusCheck: false,
            ownerRevoked: false,
            alreadyOwner: false,
            operationConflict: false,
            sessionExpired: false,
            rateLimited: false
        };
    }

    if (context === 'recover') {
        if (isRecoveryNetworkLossError(error)) {
            return {
                message: RECOVERY_ERROR_MESSAGES.RECOVER_NETWORK_LOST,
                needsStatusCheck: true,
                ownerRevoked: false,
                alreadyOwner: false,
                operationConflict: false,
                sessionExpired: false,
                rateLimited: false
            };
        }
        if (isAlreadyOwnerError(error)) {
            return {
                message: RECOVERY_ERROR_MESSAGES.ALREADY_OWNER,
                needsStatusCheck: false,
                ownerRevoked: false,
                alreadyOwner: true,
                operationConflict: false,
                roomId: error.data?.roomId ?? null,
                roomName: error.data?.name ?? null,
                meetingState: error.data?.meetingState ?? null,
                sessionExpired: false,
                rateLimited: false
            };
        }
        if (error.code && OPERATION_CONFLICT_CODES.has(error.code)) {
            return {
                message: RECOVERY_ERROR_MESSAGES.OPERATION_CONFLICT,
                needsStatusCheck: true,
                ownerRevoked: false,
                alreadyOwner: false,
                operationConflict: true,
                sessionExpired: false,
                rateLimited: false
            };
        }
        if (
            error.status === 400
            || error.status === 404
            || error.status === 409
            || (error.code && INVALID_RECOVERY_CODES.has(error.code))
        ) {
            return {
                message: RECOVERY_ERROR_MESSAGES.INVALID_OR_EXPIRED,
                needsStatusCheck: false,
                ownerRevoked: false,
                alreadyOwner: false,
                operationConflict: false,
                sessionExpired: false,
                rateLimited: false
            };
        }
    }

    if (context === 'reissue') {
        if (isRecoveryNetworkLossError(error)) {
            return {
                message: RECOVERY_ERROR_MESSAGES.REISSUE_NETWORK_LOST,
                needsStatusCheck: false,
                ownerRevoked: false,
                alreadyOwner: false,
                operationConflict: false,
                sessionExpired: false,
                rateLimited: false
            };
        }
        if (isOwnerRevokedError(error)) {
            return {
                message: RECOVERY_ERROR_MESSAGES.OWNER_REVOKED,
                needsStatusCheck: false,
                ownerRevoked: true,
                alreadyOwner: false,
                operationConflict: false,
                sessionExpired: false,
                rateLimited: false
            };
        }
        if (error.status === 404 || error.code === 'ROOM_005' || error.code === 'CLOSED_OR_NOT_FOUND') {
            return {
                message: RECOVERY_ERROR_MESSAGES.ROOM_NOT_FOUND,
                needsStatusCheck: false,
                ownerRevoked: false,
                alreadyOwner: false,
                operationConflict: false,
                sessionExpired: false,
                rateLimited: false
            };
        }
    }

    if (context === 'status') {
        if (error.status === 404 || (error.code && OPERATION_NOT_FOUND_CODES.has(error.code))) {
            return {
                message: RECOVERY_ERROR_MESSAGES.STATUS_NOT_CONFIRMED,
                needsStatusCheck: false,
                ownerRevoked: false,
                alreadyOwner: false,
                operationConflict: false,
                sessionExpired: false,
                rateLimited: false
            };
        }
    }

    return {
        message: error.message || '요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.',
        needsStatusCheck: false,
        ownerRevoked: isOwnerRevokedError(error),
        alreadyOwner: false,
        operationConflict: false,
        sessionExpired: false,
        rateLimited: false
    };
}

/**
 * 방 메타나 세션 인계 객체에 복구 코드 원문이 섞여 저장·전달되지 않도록 제거한다.
 */
export function stripRecoverySecrets(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    const copy = { ...obj };
    delete copy.recoveryCode;
    delete copy.recovery_code;
    return copy;
}

/**
 * 방 생성·복구 응답에서 비민감 방 메타만 정규화해 추출한다(복구 코드 원문 제외).
 */
export function buildNonSensitiveFriendRoomMeta(data, monoNow = performance.now()) {
    if (!data || typeof data !== 'object') return null;
    const roomName = data.name || data.roomName || '친구 방';
    const maxParticipants = Number.isInteger(data.maxParticipants)
        ? data.maxParticipants
        : (Number.isInteger(data.roomMaximumPersonCnt) ? data.roomMaximumPersonCnt : null);
    const serverNow = data.serverNow ?? null;
    return {
        roomId: data.roomId || '',
        roomName,
        name: roomName,
        roomKind: 'FRIEND',
        layoutId: data.layoutId || (maxParticipants ? `club-solo-v1-${maxParticipants}` : null),
        maxParticipants,
        roomMaximumPersonCnt: maxParticipants,
        durationHours: data.durationHours ?? 4,
        meetingId: data.meetingId ?? null,
        meetingState: data.meetingState ?? (data.meetingEndsAt ? 'ACTIVE' : (data.retainUntil ? 'RETAINED' : null)),
        meetingEndsAt: data.meetingEndsAt ?? null,
        retainUntil: data.retainUntil ?? null,
        serverNow,
        serverClockReceivedAt: serverNow ? monoNow : null,
        isOwner: true
    };
}
