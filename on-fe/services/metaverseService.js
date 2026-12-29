import { StompConnectionManager } from './connection/StompConnectionManager';
import { MetaverseEventManager } from './metaverse/MetaverseEventManager';
import { PlayerManager } from './metaverse/PlayerManager';
import { GameEventBus } from '../phaser/game/GameEventBus';
import API from '../constants/API';
import { RoomPositions } from './connection/RoomPositions';

class MetaverseService {
    constructor() {
        this.connectionManager = new StompConnectionManager();
        this.eventManager = new MetaverseEventManager(this.connectionManager);
        this.playerManager = new PlayerManager(this.eventManager);
        this.onlineCountCallback = null;
        this.chatMessageCallback = null;
        this.roomNotificationCallback = null;
        this.roomExpirationCallback = null;
        this.currentRoomId = null;
        this.positions = null;
        this.currentOnlineCount = 0;
        this.chatSubscriptionTopic = null;
        this.roomJoinTimestamp = null;
    }

    initialize(onClose) {
        this.onClose = onClose;
        return this.connectionManager.connect(onClose);
    }

    async joinRoom(roomId, playerData, roomPassword = null) {
        const response = await this.connectionManager.joinRoom(roomId, playerData.id, {
            nickname: playerData.nickname,
            password: roomPassword
        });
        if (this.connectionManager.roomId !== roomId) return;
        this.currentRoomId = roomId;
        this.roomJoinTimestamp = Date.now();
        this.playerManager.setCurrentPlayer(playerData.id, { ...playerData, userId: playerData.id });
        this._updateOnlineCount(this._normalizeCount(response.count) ?? 1);
        this.subscribeChatChannel();
        // 방 종료 10분전 알람 구독
        this.connectionManager.subscribe(API.METAVERSE.TOPIC_NOTIFICATION(this.currentRoomId), (notificationData) => {
            this._handleRoomNotification(notificationData);
        });

        // 방 종료 알람 구독
        this.connectionManager.subscribe(API.METAVERSE.TOPIC_EXPIRATION(this.currentRoomId), (expirationData) => {
            this._handleRoomExpiration(expirationData);
        });

        this.positions = new RoomPositions(this.connectionManager, playerData.id, this.onClose);
        await this.positions.sync({
            message: data => {
                const count = this._normalizeCount(data.count);
                if (count !== null) this._updateOnlineCount(count);
            },
            update: updates => GameEventBus.updateAllPlayers({ updates }),
            leave: data => {
                GameEventBus.removePlayer(data.userId);
                this._updateOnlineCount(this._normalizeCount(data.count) ?? Math.max(0, this.currentOnlineCount - 1));
            }
        });
    }

    subscribeChatChannel() {
        if (!this.currentRoomId || !this.connectionManager?.isStompConnected?.()) {
            return;
        }

        const topic = API.METAVERSE.TOPIC_CHAT(this.currentRoomId);

        if (this.chatSubscriptionTopic === topic) {
            return;
        }

        this.chatSubscriptionTopic = topic;

        this.connectionManager.subscribe(topic, (messageData) => {
            this.handleIncomingChatMessage(messageData);
        });
    }

    handleIncomingChatMessage(messageData = {}) {
        
        const { userId, nickname, content, timestamp } = messageData;

        if (!content) {
            return;
        }

        if (this.roomJoinTimestamp && timestamp) {
            const incomingTime = new Date(timestamp).getTime();
            if (!Number.isNaN(incomingTime) && incomingTime < this.roomJoinTimestamp) {
                return;
            }
        }

        const normalized = {
            userId,
            nickname: nickname || 'Anonymous',
            content,
            timestamp: typeof timestamp === 'number' ? timestamp : Date.now()
        };

        if (this.chatMessageCallback) {
            this.chatMessageCallback(normalized);
        }

            GameEventBus.displayChatMessage({
                playerName: normalized.nickname,
                message: normalized.content,
                timestamp: normalized.timestamp
            });
    }

    // 방 종료 10분전 알람 처리
    _handleRoomNotification(notificationData) {
        try {
            // UI 콜백 호출 (toast 표시)
            if (this.roomNotificationCallback) {
                this.roomNotificationCallback({
                    message: notificationData.message || '방이 10분 후 종료됩니다'
                });
            }

            if (GameEventBus && typeof GameEventBus.showRoomNotification === 'function') {
                GameEventBus.showRoomNotification(notificationData);
            }
            
            console.info('Room will close in 10 minutes', notificationData);
        } catch (error) {
            console.error('Failed to handle room notification:', error);
        }
    }

    // 방 종료 알람 처리
    _handleRoomExpiration(expirationData) {
        try {
            // UI 콜백 호출 (AlertModal 표시)
            if (this.roomExpirationCallback) {
                this.roomExpirationCallback();
            }

            if (GameEventBus && typeof GameEventBus.showRoomExpiration === 'function') {
                GameEventBus.showRoomExpiration(expirationData);
            }
            
            console.info('Room has expired', expirationData);
        } catch (error) {
            console.error('Failed to handle room expiration:', error);
        }
    }

    // 서버의 최초 위치 조회가 끝난 후에만 Phaser를 만든다.
    handleSceneReady(scene) {
        const positions = this.positions;
        if (!positions?.ready || scene.roomId !== this.currentRoomId || scene.userId !== positions.userId) return;
        const me = positions.players.get(scene.userId);
        const sprite = scene.currentPlayer;
        if (me) {
            sprite.body.reset(me.x, me.y);
            sprite.lastDirection = me.direction;
            sprite.play('idle-' + me.direction);
        } else {
            // 새 회원 방에서는 아직 서버에 좌표가 없을 수 있다.
            positions.move({ x: sprite.x, y: sprite.y, direction: 'down', isMoving: false });
        }
        GameEventBus.updateAllPlayers({ positions: [...positions.players.values()] });
        GameEventBus.updateOnlineCount(this.currentOnlineCount);
    }

    sendPlayerMove(playerData) {
        if (playerData.userId === this.positions?.userId) this.positions.move(playerData);
    }

    // 채팅 메시지 전송
    sendChatMessage(content) {
        if (!this.currentRoomId) {
            console.error('No active room for sending chat message');
            return;
        }

        if (!content || !content.trim()) {
            return;
        }

        try {
            const nickname = this._getNickname();
            const payload = {
                nickname: nickname || 'Anonymous',
                content: content.trim(),
                timestamp: Date.now()
            };

            this.connectionManager.publish(API.METAVERSE.CHAT(this.currentRoomId), payload);
        } catch (error) {
            console.error('Failed to send chat message:', error);
            throw error;
        }
    }

    // 연결 해제
    disconnect(leave = true) {
        try {
            this.clearUICallbacks();
            this.playerManager.clearAllPlayers();
            if (leave) this.connectionManager.disconnect();
            else this.connectionManager.detach();
        } catch (error) {
            console.error('Error during disconnect:', error);
        } finally {
            this.currentRoomId = null;
            this.positions = null;
            this.currentOnlineCount = 0;
            this.roomJoinTimestamp = null;
            this.chatSubscriptionTopic = null;
        }
    }

    // 연결 상태 확인
    isConnected() {
        return this.connectionManager.isStompConnected();
    }

    // STOMP 클라이언트 반환 (Phaser에서 직접 사용하기 위해)
    getClient() {
        return this.connectionManager.getClient();
    }

    // Player Manager 접근자
    getPlayerManager() {
        return this.playerManager;
    }

    // Connection Manager 접근자
    getConnectionManager() {
        return this.connectionManager;
    }

    // Event Manager 접근자  
    getEventManager() {
        return this.eventManager;
    }

    // 연결 상태 정보
    getConnectionStatus() {
        return this.connectionManager.getConnectionStatus();
    }

    // UI 콜백 등록 메서드
    setOnlineCountCallback(callback) {
        this.onlineCountCallback = callback;

        if (callback && typeof this.currentOnlineCount === 'number') {
            callback(this.currentOnlineCount);
        }
    }

    setChatMessageCallback(callback) {
        this.chatMessageCallback = callback;
    }

    setRoomNotificationCallback(callback) {
        this.roomNotificationCallback = callback;
    }

    setRoomExpirationCallback(callback) {
        this.roomExpirationCallback = callback;
    }

    // UI 콜백 해제 메서드
    clearUICallbacks() {
        this.onlineCountCallback = null;
        this.chatMessageCallback = null;
        this.roomNotificationCallback = null;
        this.roomExpirationCallback = null;
    }

    _updateOnlineCount(count) {
        if (typeof count !== 'number' || Number.isNaN(count)) {
            return;
        }

        this.currentOnlineCount = count;

        if (this.onlineCountCallback) {
            this.onlineCountCallback(count);
        }

        if (GameEventBus && typeof GameEventBus.updateOnlineCount === 'function') {
            GameEventBus.updateOnlineCount(count);
        }
    }

    _normalizeCount(value) {
        if (value === null || value === undefined) {
            return null;
        }

        if (typeof value === 'number' && Number.isFinite(value)) {
            return value;
        }

        const stringified = String(value).trim();
        if (stringified.length === 0) {
            return null;
        }

        const digitMatch = stringified.match(/-?\d+/);
        if (!digitMatch) {
            return null;
        }

        const numeric = Number(digitMatch[0]);
        return Number.isNaN(numeric) ? null : numeric;
    }

    _getNickname() {
        try {
            return localStorage.getItem('nickname') || localStorage.getItem('nickName') || 'Anonymous';
        } catch (error) {
            console.warn('Failed to get nickname from localStorage:', error);
            return 'Anonymous';
        }
    }
}

const metaverseService = new MetaverseService();
export default metaverseService;
