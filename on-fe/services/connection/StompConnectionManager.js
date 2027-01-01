import { Client } from '@stomp/stompjs';
import SockJS from 'sockjs-client';
import API from '../../constants/API.js';
import { SubscriptionManager } from './SubscriptionManager.js';

const STOMP_URL = process.env.NEXT_PUBLIC_BE_STOMP_SERVER_URL || 'http://localhost:3001/ws';
const { METAVERSE } = API;
const JOIN_ERRORS = {
    FULL: '자습실이 가득 찼어요. 잠시 후 다시 시도해 주세요.',
    INVALID_INVITE: '방이나 초대 링크를 찾을 수 없거나 만료되었어요.',
    CLOSED_OR_NOT_FOUND: '방을 찾을 수 없거나 만료되었어요.',
    TIMEOUT: '입장 응답이 늦어지고 있어요. 잠시 후 다시 시도해 주세요.',
    CANCELLED: '방 입장이 취소되었어요.',
    ERROR: '입장할 수 없어요. 다시 시도해 주세요.'
};

export class StompConnectionManager {
    constructor({ guest = false, createClient = config => new Client(config) } = {}) {
        this.guest = guest;
        this.createClient = createClient;
        this.client = null;
        this.subscriptionManager = new SubscriptionManager();
        this.roomId = null;
        this.cancelPending = null;
        this.ping = null;
    }

    authHeaders() {
        const token = !this.guest && localStorage.getItem('j');
        return token ? { Authorization: 'Bearer ' + token } : {};
    }

    // 한 연결에는 연결 대기 또는 입장 대기 중 하나만 존재한다.
    waitForResponse(start, timeoutMessage, timeoutMs = 10000) {
        return new Promise((resolve, reject) => {
            const finish = (error, value) => {
                if (this.cancelPending !== finish) return;
                clearTimeout(timer);
                this.cancelPending = null;
                if (error) reject(error);
                else resolve(value);
            };
            const timer = setTimeout(
                () => finish(Object.assign(new Error(timeoutMessage), { code: 'TIMEOUT' })),
                timeoutMs
            );
            this.cancelPending = finish;
            try {
                start(finish);
            } catch (error) {
                finish(error);
            }
        });
    }

    async connect(onClose) {
        if (this.client) throw new Error('이미 연결을 시작했어요.');
        const client = this.createClient({
            webSocketFactory: () => new SockJS(STOMP_URL),
            connectHeaders: this.authHeaders(),
            // 재시도마다 새 연결에서 신원 확인과 방 입장도 다시 진행한다.
            reconnectDelay: 0,
            heartbeatIncoming: 0,
            heartbeatOutgoing: 0
        });
        this.client = client;
        this.session = new AbortController();
        const fail = (message) => {
            if (this.client !== client) return;
            const error = new Error(message);
            const pending = this.cancelPending;
            this.disconnect(error);
            if (!pending) onClose?.(error);
        };
        client.onStompError = () => fail('접속 정보를 확인할 수 없어요. 다시 연결해 주세요.');
        client.onWebSocketClose = client.onWebSocketError = () => fail('연결이 끊어졌어요. 60초 안에 다시 연결하면 위치를 이어갈 수 있어요.');
        try {
            return await this.waitForResponse(finish => {
                client.onConnect = () => finish(null, client);
                client.activate();
            }, '연결이 지연되고 있어요.');
        } catch (error) {
            if (this.client === client) this.disconnect(error);
            throw error;
        }
    }

    async joinRoom(roomId, userId, payload = {}) {
        if (!this.isStompConnected() || this.cancelPending || this.roomId) {
            throw new Error('입장을 시작할 수 없어요.');
        }
        const client = this.client;
        try {
            const response = await this.waitForResponse(finish => {
                this.subscribe(METAVERSE.QUEUE_JOIN, data => {
                    if (data?.roomId && data.roomId !== roomId) return;
                    if (data?.userId != null && String(data.userId) !== String(userId)) return;
                    if (data?.roomId === roomId && data.userId != null && ['OK', 'ALREADY'].includes(data.message)) {
                        finish(null, data);
                    } else {
                        const code = data?.message;
                        const message = Object.hasOwn(JOIN_ERRORS, code) ? JOIN_ERRORS[code] : '입장 응답을 확인할 수 없어요.';
                        finish(Object.assign(new Error(message), { code }));
                    }
                });
                const body = this.guest
                    ? (typeof payload?.inviteToken === 'string' && payload.inviteToken
                        ? { inviteToken: payload.inviteToken }
                        : {})
                    : payload;
                this.publish(METAVERSE.JOIN(roomId), body);
            }, '입장 응답이 늦어지고 있어요.');
            if (this.client !== client || !this.isStompConnected()) throw new Error('연결이 끊어졌어요.');
            this.unsubscribe(METAVERSE.QUEUE_JOIN);
            this.roomId = roomId;
            this.ping = setInterval(() => {
                if (this.client === client && this.isStompConnected()) this.publish(METAVERSE.PING(roomId), {});
            }, 30000);
            return response;
        } catch (error) {
            if (this.client === client) this.disconnect(error);
            throw error;
        }
    }

    subscribe(topic, handler) {
        if (topic.startsWith('/topic/room/') && (!this.roomId || !topic.startsWith('/topic/room/' + this.roomId + '/'))) {
            throw new Error('승인된 방에서만 구독할 수 있어요.');
        }
        const owner = this.client;
        return this.subscriptionManager.subscribe(topic, data => {
            if (owner === this.client) handler(data);
        }, owner, this.authHeaders());
    }

    unsubscribe(topic) {
        this.subscriptionManager.unsubscribe(topic);
    }

    publish(destination, body) {
        if (!this.isStompConnected()) throw new Error('연결이 끊어졌어요.');
        this.client.publish({
            destination,
            body: JSON.stringify(body),
            headers: { 'content-type': 'application/json', ...this.authHeaders() }
        });
    }

    // 새로고침과 일시 단절은 서버의 복귀 유예를 사용한다.
    detach() {
        this.disconnect(new Error('연결을 종료했어요.'));
    }

    disconnect(error) {
        const client = this.client;
        if (!client) return;
        this.session.abort();
        this.cancelPending?.(error || new Error('입장을 취소했어요.'));
        clearInterval(this.ping);
        this.ping = null;
        if (!error && this.roomId && client.connected) {
            try {
                this.publish(METAVERSE.LEAVE(this.roomId), {});
            } catch {
                // 소켓이 먼저 닫혀도 로컬 구독은 정리한다.
            }
        }
        this.client = null;
        this.roomId = null;
        this.subscriptionManager.unsubscribeAll(client.connected);
        void client.deactivate();
    }

    isStompConnected() {
        return Boolean(this.client?.connected);
    }

    getClient() {
        return this.client;
    }

    getActiveSubscriptions() {
        return this.subscriptionManager.getActiveSubscriptions();
    }

    getConnectionStatus() {
        return {
            isConnected: this.isStompConnected(),
            subscriptionCount: this.subscriptionManager.getSubscriptionCount()
        };
    }
}
