const name = 'on-guest-session';

// Web Locks 미지원 환경에서는 IndexedDB 쓰기 트랜잭션으로 한 탭만 발급을 시작한다.
// 인증 정보 없이 잠금 기한만 기록한다. 탭이 사라지면 HTTP 제한 시간(10초) 이후 회수한다.
const leaseMs = 15000;

function openLockStore(signal) {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const open = indexedDB.open(name, 1);
        // open 자체는 취소할 수 없으므로 중단 후 늦게 열린 연결도 닫는다.
        const cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
        open.onupgradeneeded = () => open.result.createObjectStore('lock', { autoIncrement: true });
        open.onsuccess = () => {
            signal.removeEventListener('abort', cancel);
            if (signal.aborted) open.result.close();
            else resolve(open.result);
        };
        open.onerror = () => {
            signal.removeEventListener('abort', cancel);
            reject(open.error);
        };
    });
}

function claim(db) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction('lock', 'readwrite');
        const store = transaction.objectStore('lock');
        const read = store.openCursor();
        let key;
        read.onsuccess = () => {
            const cursor = read.result;
            if (cursor && cursor.value > Date.now()) return;
            cursor?.delete();
            const write = store.add(Date.now() + leaseMs);
            write.onsuccess = () => { key = write.result; };
        };
        transaction.oncomplete = () => resolve(key);
        transaction.onabort = () => reject(transaction.error);
    });
}

async function withStore(signal, task) {
    let db;
    try {
        db = await openLockStore(signal);
    } catch {
        signal.throwIfAborted();
        throw new Error('게스트 발급을 위해 브라우저의 사이트 데이터 사용을 허용해 주세요.');
    }
    try {
        for (;;) {
            signal.throwIfAborted();
            const key = await claim(db);
            if (key !== undefined) {
                try {
                    signal.throwIfAborted();
                    return await task();
                } finally {
                    // 늦게 복귀한 탭은 자기 잠금만 지울 수 있다.
                    db.transaction('lock', 'readwrite').objectStore('lock').delete(key);
                }
            }
            await new Promise(resolve => setTimeout(resolve, 60));
        }
    } finally {
        db.close();
    }
}

export async function withGuestLock(signal, task) {
    const waiting = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
    let started = false;
    try {
        if (navigator.locks?.request) {
            return await navigator.locks.request(name, { signal: waiting }, () => {
                started = true;
                return task();
            });
        }
    } catch (error) {
        // 잠금을 얻은 뒤 발생한 서버 오류는 다른 방식으로 재전송하지 않는다.
        if (started || error.name !== 'SecurityError') throw error;
    }
    return withStore(waiting, task);
}
