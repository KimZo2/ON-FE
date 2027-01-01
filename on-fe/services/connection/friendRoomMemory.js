// 초대 토큰과 활성 세션 인계는 브라우저 저장소에 쓰지 않고 현재 탭 메모리에만 보관한다.
import { reconcileMeetingState } from './friendMeeting.js';

const pendingEntries = new Map();
let activeTransfer = null;
let activeTransferTimer = null;
let activeTransferPageHide = null;
const LAST_ROOM_KEY = 'on-last-room-id';
const DEFAULT_TRANSFER_TTL_MS = 15000;

function cleanupTransferWatchers() {
    if (activeTransferTimer !== null) {
        clearTimeout(activeTransferTimer);
        activeTransferTimer = null;
    }
    if (activeTransferPageHide && typeof window !== 'undefined') {
        window.removeEventListener('pagehide', activeTransferPageHide);
        activeTransferPageHide = null;
    }
}

export function setPendingEntry(roomId, entry) {
    if (!roomId) return;
    pendingEntries.set(roomId, entry);
}

export function consumePendingEntry(roomId) {
    if (!roomId || !pendingEntries.has(roomId)) return null;
    const entry = pendingEntries.get(roomId);
    pendingEntries.delete(roomId);
    return entry;
}

export function clearActiveRoomTransfer() {
    cleanupTransferWatchers();
    const current = activeTransfer;
    activeTransfer = null;
    current?.connection?.detach?.();
}

export function setActiveRoomTransfer(transfer, { ttlMs = DEFAULT_TRANSFER_TTL_MS } = {}) {
    if (activeTransfer && activeTransfer !== transfer) {
        clearActiveRoomTransfer();
    } else {
        cleanupTransferWatchers();
    }
    if (!transfer) {
        activeTransfer = null;
        return false;
    }
    if (!transfer.connection?.isStompConnected?.()) {
        transfer.connection?.detach?.();
        activeTransfer = null;
        return false;
    }
    activeTransfer = transfer;
    const dropIfCurrent = () => {
        if (activeTransfer === transfer) clearActiveRoomTransfer();
    };
    const dropIfActive = () => {
        if (activeTransfer === transfer && transfer.room?.meetingState !== 'RETAINED') {
            clearActiveRoomTransfer();
        }
    };
    transfer.bind?.({
        onClose: dropIfActive,
        onExpired: dropIfActive,
        onMeetingEvent: event => {
            if (activeTransfer !== transfer) return;
            const nextRoom = reconcileMeetingState(transfer.room, event);
            transfer.room = nextRoom;
            if (nextRoom?.meetingState === 'RETAINED') {
                // 연결은 즉시 정리하되 RETAINED 메타를 유지해 /plaza/{roomId}에서 자동 재입장 없이 종료 화면으로 넘긴다.
                transfer.connection?.detach?.();
            }
        }
    });
    if (Number.isFinite(ttlMs) && ttlMs > 0) {
        activeTransferTimer = setTimeout(dropIfCurrent, ttlMs);
        activeTransferTimer.unref?.();
    }
    if (typeof window !== 'undefined') {
        activeTransferPageHide = dropIfCurrent;
        window.addEventListener('pagehide', activeTransferPageHide, { once: true });
    }
    return true;
}

export function consumeActiveRoomTransfer(roomId) {
    if (!activeTransfer || activeTransfer.room?.roomId !== roomId) return null;
    cleanupTransferWatchers();
    const transfer = activeTransfer;
    activeTransfer = null;
    if (transfer.room?.meetingState === 'RETAINED') {
        transfer.connection?.detach?.();
        return transfer;
    }
    if (!transfer.connection?.isStompConnected?.()) {
        transfer.connection?.detach?.();
        return null;
    }
    return transfer;
}

export function saveLastRoomId(roomId) {
    if (!roomId) return;
    try { sessionStorage.setItem(LAST_ROOM_KEY, roomId); } catch {}
}

export function getLastRoomId() {
    try { return sessionStorage.getItem(LAST_ROOM_KEY) || ''; } catch { return ''; }
}

export function clearLastRoomId() {
    try { sessionStorage.removeItem(LAST_ROOM_KEY); } catch {}
}
