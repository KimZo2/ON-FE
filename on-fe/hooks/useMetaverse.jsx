import { useCallback, useEffect, useState } from 'react';
import { useMetaverseContext } from '../contexts/MetaverseContext';
import metaverseService from '../services/metaverseService';
import { InputEventBus } from '../phaser/game/InputEventBus';

export default function useMetaverse(userId, userNickname, roomId) {
    const { state, actions } = useMetaverseContext();
    const [attempt, setAttempt] = useState(0);
    const retry = () => setAttempt(value => value + 1);

    useEffect(() => {
        if (!userId || !userNickname || !roomId) return;
        let active = true;
        const failed = error => {
            if (!active) return;
            metaverseService.disconnect(false);
            actions.connectFailed(error.message || '방에 연결할 수 없어요.');
        };

        const connect = async () => {
            actions.connectRequest();
            await metaverseService.initialize(failed);
            if (!active) return;

            metaverseService.setOnlineCountCallback((count) => {
                actions.updateOnlineCount(count);
            });

            const chatCallback = (messageData) => {
                const displayName = messageData.nickname || messageData.playerName || messageData.nickName || '';
                const content = messageData.content || messageData.message || '';
                const timestamp = typeof messageData.timestamp === 'number'
                    ? messageData.timestamp
                    : Date.now();

                actions.addChatMessage({
                    text: content,
                    playerName: displayName,
                    isOwn: messageData.userId === userId,
                    timestamp
                });
            };

            metaverseService.setChatMessageCallback(chatCallback);

            // 방 알람 콜백 등록
            metaverseService.setRoomNotificationCallback((notification) => {
                actions.setRoomNotification(notification);
            });

            // 방 만료 콜백 등록
            metaverseService.setRoomExpirationCallback(() => {
                actions.setRoomExpired(true);
            });

            // 플레이어 데이터 설정
            const playerData = {
                id: userId,
                name: userNickname,
                nickname: userNickname
            };

            await metaverseService.joinRoom(roomId, playerData);
            if (active && metaverseService.isConnected()) actions.connectSuccess(playerData);
        };

        connect().catch(failed);
        const close = () => {
            active = false;
            metaverseService.disconnect(false);
        };
        const restore = event => {
            if (event.persisted) actions.connectFailed('방에 다시 연결해 주세요.');
        };
        window.addEventListener('pagehide', close);
        window.addEventListener('pageshow', restore);
        return () => {
            window.removeEventListener('pagehide', close);
            window.removeEventListener('pageshow', restore);
            if (active) metaverseService.disconnect();
            active = false;
            actions.disconnect();
        };
    }, [actions, roomId, userId, userNickname, attempt]);

    // 채팅 메시지 전송
    const sendChatMessage = useCallback((message) => {
        if (!message?.trim()) {
            return false;
        }

        try {
            metaverseService.sendChatMessage(message.trim());
            return true;
        } catch (error) {
            console.error('Failed to send chat message:', error);
            return false;
        }
    }, []);

    // InputEventBus 이벤트 리스너 설정 (Phaser → React)
    useEffect(() => {
        // 플레이어 이동 입력 처리
        const handlePlayerMove = (moveData) => {
            if (metaverseService.currentRoomId && state.connectionStatus === 'connected') {
                metaverseService.sendPlayerMove(moveData);
            }
        };

        // 채팅 메시지 입력 처리
        const handleChatSend = (chatData) => {
            if (metaverseService.currentRoomId && state.connectionStatus === 'connected') {
                const content = typeof chatData === 'string' ? chatData : chatData?.message || chatData?.content;
                if (content?.trim()) {
                    metaverseService.sendChatMessage(content.trim());
                }
            }
        };

        InputEventBus.onPlayerMove(handlePlayerMove);
        InputEventBus.onChatSend(handleChatSend);

        return () => {
            InputEventBus.offPlayerMove(handlePlayerMove);
            InputEventBus.offChatSend(handleChatSend);
        };
    }, [state.connectionStatus]);

    return {
        // 상태
        connectionStatus: state.connectionStatus,
        error: state.error,
        player: state.player,
        onlineCount: state.onlineCount,
        chatMessages: state.chatMessages,
        gameInstance: state.gameInstance,
        currentScene: state.currentScene,
        isGameReady: state.isGameReady,

        // 편의 상태
        isConnected: state.connectionStatus === 'connected',
        isConnecting: state.connectionStatus === 'connecting',
        userId: userId,
        playerName: userNickname,

        // 액션
        retry,
        prepareScene: scene => metaverseService.handleSceneReady(scene),
        sendChatMessage,
        
        // 게임 관련 액션
        setGameInstance: actions.setGameInstance,
        setCurrentScene: actions.setCurrentScene,
        setGameReady: actions.setGameReady,
        
        // 에러 관련
        clearError: actions.clearError
    };
}
