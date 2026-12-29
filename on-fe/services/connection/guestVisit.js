import { getGuest } from '../../apis/client/guestService.js';
import { withGuestLock } from './guestLock.js';

// App Router에서 광장과 실내가 다시 마운트돼도 같은 문서의 방문 기록은 유지한다.
const visits = new WeakMap();

function waitForVisible(page, signal) {
    signal.throwIfAborted();
    if (page.visibilityState === 'visible') return;
    return new Promise((resolve, reject) => {
        const cancel = () => reject(signal.reason);
        const check = () => {
            if (page.visibilityState !== 'visible') return;
            page.removeEventListener('visibilitychange', check);
            signal.removeEventListener('abort', cancel);
            resolve();
        };
        page.addEventListener('visibilitychange', check, { signal });
        signal.addEventListener('abort', cancel, { once: true });
    });
}

export async function guestForDocument(signal, { manual = false, page = document } = {}) {
    for (;;) {
        // 이미 보이는 경우에도 첫 effect의 정리 이후에만 세션 요청을 시작한다.
        await waitForVisible(page, signal);
        signal.throwIfAborted();
        const guest = await withGuestLock(signal, async () => {
            signal.throwIfAborted();
            // 다른 탭을 기다리는 동안 숨겨졌다면 잠금을 반환하고 표시될 때까지 기다린다.
            if (page.visibilityState !== 'visible') return null;
            const status = visits.get(page);
            // 처음 실패한 방문은 사용자가 직접 재시도할 때만 갱신한다.
            const visit = !status || (status === 'failed' && manual);
            try {
                // 화면이 바뀌더라도 다른 탭의 요청은 서버의 쿠키 설정이 끝난 뒤 시작한다.
                const result = await getGuest(undefined, visit);
                if (visit) visits.set(page, 'complete');
                return result;
            } catch (error) {
                if (visit) visits.set(page, 'failed');
                throw error;
            }
        });
        signal.throwIfAborted();
        if (guest) return guest;
    }
}
