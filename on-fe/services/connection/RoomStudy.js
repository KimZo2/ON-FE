import API from '../../constants/API.js';

const { METAVERSE } = API;
const stale = (incoming, current) => current && (
    incoming.version < current.version
    || (incoming.version === current.version && incoming.serverNow < current.serverNow)
);
const errors = {
    TAKEN: '이미 사용 중인 자리예요. 다른 빈자리를 골라 주세요.',
    TOO_FAR: '자리 가까이 걸어간 뒤 다시 시도해 주세요.',
    INVALID: '현재 상태에서 할 수 없는 동작이에요.',
    STALE: '최신 설정을 불러왔어요. 내용을 확인한 뒤 다시 저장해 주세요.',
    NOT_MEMBER: '방 연결을 확인해 주세요.'
};

// 개인 상태와 공개 목록은 다른 채널에서 오므로 각각 수신 순서를 검증한다.
export class RoomStudy {
    constructor(connection, userId) {
        this.connection = connection;
        this.roomId = connection.roomId;
        this.userId = userId;
        this.signal = connection.session.signal;
        this.listeners = new Set();
        this.state = { me: null, public: null, pending: null, error: '', needsSync: false };
        this.signal.addEventListener('abort', () => {
            this.finish(new DOMException('연결이 종료됐어요.', 'AbortError'));
            this.listeners.clear();
        }, { once: true });
    }

    subscribe = listener => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    snapshot = () => this.state;

    update(patch) {
        this.state = { ...this.state, ...patch };
        for (const listener of this.listeners) listener();
    }

    listen() {
        this.connection.subscribe(METAVERSE.QUEUE_STUDY, data => this.receive(data, true));
        this.connection.subscribe(METAVERSE.TOPIC_STUDY(this.roomId), data => this.receive(data, false));
    }

    receive(data, personal) {
        if (this.signal.aborted || data?.roomId !== this.roomId) return;
        const match = personal && this.request && data.requestId === this.request.id;
        const patch = {};
        const personalState = personal && data.me?.userId === this.userId;
        if (Number.isSafeInteger(data.version) && Number.isFinite(data.serverNow)) {
            const stamp = { version: data.version, serverNow: data.serverNow, received: performance.now() };
            if (Array.isArray(data.seats) && !stale(data, this.state.public)) {
                patch.public = { ...stamp, seats: data.seats };
            }
            if (personalState && !stale(data, this.state.me)) {
                patch.me = { ...data.me, ...stamp };
            }
        }
        if (Object.keys(patch).length) this.update(patch);
        if (!match) return;
        if (data.code === 'OK' && personalState && this.state.me) {
            this.finish(null);
        } else {
            const error = new Error(errors[data.code] || '공부 상태를 확인할 수 없어요. 다시 시도해 주세요.');
            error.code = data.code;
            this.finish(error, this.state.needsSync || data.code === 'NOT_MEMBER' || data.code === 'OK');
        }
    }

    finish(error, needsSync = false) {
        const request = this.request;
        if (!request) return;
        this.request = null;
        clearTimeout(request.timer);
        if (!this.signal.aborted) {
            this.update({ pending: null, error: error?.message || '', needsSync });
        }
        if (error) request.reject(error);
        else request.resolve();
    }

    send(action, fields = {}) {
        if (this.request || this.signal.aborted || (this.state.needsSync && action !== 'SYNC')) {
            return Promise.reject(new Error('공부 상태를 먼저 확인해 주세요.'));
        }
        return new Promise((resolve, reject) => {
            const id = crypto.randomUUID();
            const timer = setTimeout(() => {
                this.finish(new Error('응답이 늦어지고 있어요. 공부 상태를 확인해 주세요.'), true);
            }, 10000);
            this.request = { id, action, resolve, reject, timer };
            this.update({ pending: action, error: '' });
            try {
                this.connection.publish(METAVERSE.STUDY(this.roomId), { ...fields, action, requestId: id });
            } catch (error) {
                this.finish(error, true);
            }
        });
    }
}
