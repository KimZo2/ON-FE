import API from '../../constants/API.js';

const { METAVERSE } = API;
const validVersion = n => Number.isSafeInteger(n) && n >= 0;
const directions = new Set(['up', 'down', 'left', 'right']);

function parseCollisionAck(data) {
    const appliedSeq = validVersion(data.appliedSeq) ? data.appliedSeq : null;
    const requestedSeq = validVersion(data.requestedSeq) ? data.requestedSeq : null;
    const x = Number.isFinite(data.x) ? data.x : null;
    const y = Number.isFinite(data.y) ? data.y : null;
    const version = validVersion(data.version) ? data.version : null;
    return { appliedSeq, requestedSeq, x, y, version };
}

// 같은 방에서도 연결마다 새로 만든다. 퇴장 버전을 유지해 늦은 위치로 되살아나지 않게 한다.
export class RoomPositions {
    constructor(connection, userId, onError, { canRetryMove = () => true, onSeated, onCollision } = {}) {
        this.connection = connection;
        this.owner = connection.getClient();
        this.roomId = connection.roomId;
        this.userId = userId;
        this.onError = onError;
        this.canRetryMove = canRetryMove;
        this.onSeated = onSeated;
        this.collisionListeners = new Set();
        if (typeof onCollision === 'function') this.collisionListeners.add(onCollision);
        this.players = new Map();
        this.versions = new Map();
        this.ready = false;
        this.lastSent = -Infinity;
        this.seq = 0;
        this.ack = 0;
        this.lastCollisionSeq = 0;
        this.rolledBackThroughSeq = 0;
        this.inFlight = new Map();
        this.appliedMove = null;
        this.lastMove = null;
        this.retryTimer = null;
        this.retries = 0;
        connection.session.signal.addEventListener('abort', () => {
            this.ready = false;
            clearTimeout(this.retryTimer);
            this.inFlight.clear();
            this.appliedMove = null;
            this.rolledBackThroughSeq = 0;
            this.collisionListeners.clear();
        }, { once: true });
    }

    onCollision(listener) {
        if (typeof listener !== 'function') return () => {};
        this.collisionListeners.add(listener);
        return () => this.collisionListeners.delete(listener);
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
            if (userId === this.userId) this.recordAppliedMove(position.seq, position);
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
                } else if (data.code === 'COLLISION') {
                    this.handleCollisionAck(data);
                } else if (data.code === 'RATE_LIMIT') this.retryLatest();
                else this.fail();
                return;
            }
            if (validVersion(data.appliedSeq) && data.appliedSeq <= this.seq) {
                const prevAck = this.ack;
                this.ack = Math.max(this.ack, data.appliedSeq);
                const approved = this.inFlight.get(data.appliedSeq);
                if (approved) this.recordAppliedMove(data.appliedSeq, approved);
                this.pruneInFlight(this.ack);
                if (this.ack === this.seq && this.retryTimer === null) this.retries = 0;
                if (this.ack > prevAck
                    && this.ack > this.lastCollisionSeq
                    && this.ack <= this.rolledBackThroughSeq
                    && this.ack === this.seq) {
                    this.rolledBackThroughSeq = 0;
                    this.reconcileApprovedMove(this.ack, approved);
                } else if (this.ack >= this.rolledBackThroughSeq) {
                    this.rolledBackThroughSeq = 0;
                }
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

    pruneInFlight(upToSeq) {
        for (const seq of this.inFlight.keys()) {
            if (seq <= upToSeq) this.inFlight.delete(seq);
        }
    }

    recordAppliedMove(seq, move) {
        if (!move || !validVersion(seq)) return;
        if (this.appliedMove && seq < this.appliedMove.seq) return;
        this.appliedMove = {
            seq,
            x: move.x,
            y: move.y,
            direction: move.direction,
            isMoving: Boolean(move.isMoving),
            jumping: Boolean(move.jumping)
        };
    }

    // 충돌 직전에 이미 전송된 후속 이동이 서버에서 승인됐고 그 이후 새 이동이 없다면 승인 좌표로 맞춘다.
    reconcileApprovedMove(appliedSeq, approved) {
        const current = this.players.get(this.userId);
        const auth = current?.seq === appliedSeq ? current : approved;
        if (!auth || !Number.isFinite(auth.x) || !Number.isFinite(auth.y)) return;
        const nextDirection = auth.direction ?? current?.direction ?? this.lastMove?.direction ?? 'down';
        const nextVersion = current?.version ?? 0;
        if (current && current.seq !== appliedSeq) {
            this.players.set(this.userId, {
                ...current,
                x: auth.x,
                y: auth.y,
                direction: nextDirection,
                seq: appliedSeq,
                isMoving: Boolean(auth.isMoving),
                jumping: Boolean(auth.jumping)
            });
        }
        this.lastMove = {
            x: auth.x,
            y: auth.y,
            direction: nextDirection,
            isMoving: Boolean(auth.isMoving),
            jumping: Boolean(auth.jumping)
        };
        const event = {
            roomId: this.roomId,
            x: auth.x,
            y: auth.y,
            direction: nextDirection,
            appliedSeq,
            requestedSeq: null,
            version: nextVersion
        };
        for (const listener of this.collisionListeners) listener(event);
    }

    // 일반 충돌 거절은 비치명 처리하고 미승인 최신 충돌 응답의 서버 권위 좌표를 반영한다.
    handleCollisionAck(data) {
        const { appliedSeq, requestedSeq, x, y, version } = parseCollisionAck(data);
        if (appliedSeq !== null && appliedSeq > this.seq) return;
        if (requestedSeq !== null && requestedSeq > this.seq) return;
        if (appliedSeq !== null) {
            const approved = this.inFlight.get(appliedSeq);
            if (approved) this.recordAppliedMove(appliedSeq, approved);
            this.ack = Math.max(this.ack, appliedSeq);
            this.pruneInFlight(this.ack);
        }

        // 이미 더 최신 이동이 승인됐거나, 이전 충돌 응답이면 무시한다.
        // RTT > 100ms 연속 이동에서는 후속 seq가 전송 중이어도(requestedSeq < this.seq)
        // 아직 승인되지 않았으므로(requestedSeq > this.ack) 즉시 보정을 적용한다.
        if (requestedSeq !== null) {
            if (requestedSeq <= this.ack || requestedSeq <= this.lastCollisionSeq) return;
        } else if (appliedSeq !== null && appliedSeq < this.ack) {
            return;
        }

        const currentVersion = this.versions.get(this.userId) ?? -1;
        if (version !== null && version < currentVersion) return;
        if (requestedSeq !== null) {
            this.lastCollisionSeq = requestedSeq;
            if (requestedSeq < this.seq) {
                this.rolledBackThroughSeq = Math.max(this.rolledBackThroughSeq, this.seq);
            } else {
                this.rolledBackThroughSeq = 0;
            }
        } else if (this.ack < this.seq) {
            this.rolledBackThroughSeq = Math.max(this.rolledBackThroughSeq, this.seq);
        }

        clearTimeout(this.retryTimer);
        this.retryTimer = null;
        this.retries = 0;

        const current = this.players.get(this.userId);
        const serverState = (this.appliedMove && (appliedSeq === null || this.appliedMove.seq === appliedSeq))
            ? this.appliedMove
            : (current && (appliedSeq === null || current.seq === appliedSeq))
                ? current
                : (this.appliedMove ?? current);
        const authX = x ?? current?.x ?? serverState?.x;
        const authY = y ?? current?.y ?? serverState?.y;
        if (!Number.isFinite(authX) || !Number.isFinite(authY)) return;

        const nextDirection = serverState?.direction ?? current?.direction ?? this.lastMove?.direction ?? 'down';
        const serverIsMoving = Boolean(serverState?.isMoving);
        const serverJumping = Boolean(serverState?.jumping);
        const nextVersion = version !== null ? Math.max(version, currentVersion) : (current?.version ?? 0);
        if (current) {
            this.players.set(this.userId, {
                ...current,
                x: authX,
                y: authY,
                direction: nextDirection,
                seq: appliedSeq ?? current.seq,
                version: nextVersion,
                isMoving: serverIsMoving,
                jumping: serverJumping
            });
        }
        if (version !== null && version > currentVersion) this.versions.set(this.userId, version);
        const latestInFlight = this.inFlight.get(this.seq);
        const stopAlreadyInFlight = Boolean(
            latestInFlight
            && (requestedSeq === null || this.seq > requestedSeq)
            && !latestInFlight.isMoving
            && latestInFlight.x === authX
            && latestInFlight.y === authY
        );
        this.lastMove = stopAlreadyInFlight
            ? latestInFlight
            : { x: authX, y: authY, direction: nextDirection, isMoving: serverIsMoving, jumping: serverJumping };

        const event = {
            roomId: this.roomId,
            x: authX,
            y: authY,
            direction: nextDirection,
            appliedSeq: appliedSeq ?? this.ack,
            requestedSeq,
            version: nextVersion
        };
        for (const listener of this.collisionListeners) listener(event);
    }

    // 착석 전에 보낸 위치만 버린다. 일어난 뒤에는 새 순번으로 다시 이동한다.
    clearMoveRetry() {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
        this.lastMove = null;
        this.retries = 0;
        this.inFlight.clear();
        this.rolledBackThroughSeq = 0;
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
        this.inFlight.clear();
        this.appliedMove = null;
        this.rolledBackThroughSeq = 0;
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
        const seq = ++this.seq;
        this.inFlight.set(seq, next);
        try {
            this.connection.publish(METAVERSE.MOVE(this.roomId), { ...next, seq });
        } catch {
            this.inFlight.delete(seq);
            this.fail();
        }
    }
}
