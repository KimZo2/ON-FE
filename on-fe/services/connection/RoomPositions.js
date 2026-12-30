import API from '../../constants/API.js';

const { METAVERSE } = API;
const validVersion = n => Number.isSafeInteger(n) && n >= 0;
const directions = new Set(['up', 'down', 'left', 'right']);

// 같은 방에서도 연결마다 새로 만든다. 퇴장 버전을 유지해 늦은 위치로 되살아나지 않게 한다.
export class RoomPositions {
    constructor(connection, userId, onError, { canRetryMove = () => true, onSeated } = {}) {
        this.connection = connection;
        this.owner = connection.getClient();
        this.roomId = connection.roomId;
        this.userId = userId;
        this.onError = onError;
        this.canRetryMove = canRetryMove;
        this.onSeated = onSeated;
        this.players = new Map();
        this.versions = new Map();
        this.ready = false;
        this.lastSent = -Infinity;
        this.seq = 0;
        this.ack = 0;
        this.lastMove = null;
        this.retryTimer = null;
        this.retries = 0;
        connection.session.signal.addEventListener('abort', () => {
            this.ready = false;
            clearTimeout(this.retryTimer);
        }, { once: true });
    }

    apply(position, left = false) {
        if (!position?.userId || !validVersion(position.version)) return false;
        const { userId, version } = position;
        if (version <= (this.versions.get(userId) ?? -1)) return false;
        if (left) {
            this.players.delete(userId);
        } else {
            if (!validVersion(position.seq) || !directions.has(position.direction)
                || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return false;
            this.players.set(userId, position);
        }
        this.versions.set(userId, version);
        return true;
    }

    async sync({ message, update, leave }) {
        const { connection, roomId } = this;
        if (!roomId || connection.cancelPending) throw new Error('먼저 방에 입장해 주세요.');
        const inRoom = data => data && (!data.roomId || data.roomId === roomId);
        connection.subscribe(METAVERSE.TOPIC_POS(roomId), data => {
            if (data?.roomId !== roomId || !Array.isArray(data.updates)) return;
            const changes = data.updates.filter(p => this.apply(p));
            if (this.ready && changes.length) update(changes);
        });
        connection.subscribe(METAVERSE.TOPIC_MSG(roomId), data => {
            if (inRoom(data)) message(data);
        });
        connection.subscribe(METAVERSE.TOPIC_LEAVE(roomId), data => {
            if (!inRoom(data) || !this.apply(data, true)) return;
            if (data.userId === this.userId) this.fail();
            else leave(data);
        });
        connection.subscribe(METAVERSE.QUEUE_MOVE_ACK, data => {
            if (!inRoom(data) || !this.ready) return;
            // 거절 응답에는 실패한 요청 번호 대신 마지막 성공 순번이 담긴다.
            if (data.ok === false) {
                if (data.code === 'SEATED') {
                    this.clearMoveRetry();
                    this.onSeated?.();
                } else if (data.code === 'RATE_LIMIT') this.retryLatest();
                else this.fail();
                return;
            }
            if (validVersion(data.appliedSeq) && data.appliedSeq <= this.seq) {
                this.ack = Math.max(this.ack, data.appliedSeq);
                if (this.ack === this.seq && this.retryTimer === null) this.retries = 0;
            }
        });
        const positions = await connection.waitForResponse(finish => {
            connection.subscribe(METAVERSE.QUEUE_POS_SNAPSHOT, data => {
                if (data?.roomId !== roomId || !Array.isArray(data.positions)) return;
                finish(null, data.positions);
            });
            connection.publish(METAVERSE.SYNC(roomId), {});
        }, '위치를 불러오는 시간이 길어지고 있어요. 다시 연결해 주세요.');
        if (connection.getClient() !== this.owner) throw new Error('연결이 종료됐어요.');
        connection.unsubscribe(METAVERSE.QUEUE_POS_SNAPSHOT);
        for (const p of positions) this.apply(p);
        const me = this.players.get(this.userId);
        if (!me && (connection.guest || positions.some(p => p?.userId === this.userId))) {
            throw new Error('내 위치를 확인하지 못했어요. 다시 입장해 주세요.');
        }
        this.seq = this.ack = me?.seq ?? 0;
        this.ready = true;
    }

    // 착석 전에 보낸 위치만 버린다. 일어난 뒤에는 새 순번으로 다시 이동한다.
    clearMoveRetry() {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
        this.lastMove = null;
        this.retries = 0;
    }

    // 제한 중에는 프레임을 쌓지 않는다. 그 사이 멈췄다면 마지막 정지 좌표만 보낸다.
    retryLatest() {
        if (!this.canRetryMove()) {
            this.clearMoveRetry();
            return;
        }
        if (this.retryTimer !== null || !this.lastMove || this.ack === this.seq) return;
        const delay = [160, 400, 800][this.retries++];
        if (!delay) return this.fail();
        this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            if (this.canRetryMove()) this.send(this.lastMove, performance.now());
            else this.clearMoveRetry();
        }, delay);
    }

    fail() {
        this.ready = false;
        clearTimeout(this.retryTimer);
        this.onError(new Error('위치를 동기화할 수 없어요. 다시 연결해 주세요.'));
    }

    move({ x, y, direction, isMoving, jumping = false }, now = performance.now()) {
        if (!this.ready || this.connection.getClient() !== this.owner || !this.connection.isStompConnected()) return;
        const next = { x, y, direction, isMoving, jumping };
        if (this.retryTimer !== null) {
            this.lastMove = next;
            return;
        }
        // 연속 이동만 초당 10회로 제한한다. 정지·점프·착지는 즉시 전송한다.
        const last = this.lastMove;
        if (last?.isMoving && isMoving && jumping === last.jumping && now - this.lastSent < 100) return;
        if (last && !isMoving && !last.isMoving && last.jumping === jumping
            && x === last.x && y === last.y && direction === last.direction) return;
        this.send(next, now);
    }

    send(next, now) {
        if (!this.ready || this.connection.getClient() !== this.owner) return;
        this.lastSent = now;
        this.lastMove = next;
        try {
            this.connection.publish(METAVERSE.MOVE(this.roomId), { ...next, seq: ++this.seq });
        } catch {
            this.fail();
        }
    }
}
