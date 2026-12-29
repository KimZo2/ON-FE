import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    WIDTH, HEIGHT, DOOR, advance, camera, clearPath, mapPoint, nearDoor, pathTo, spawn, walkable
} from '../services/plaza/movement.js';

function follow(start, end) {
    const player = { ...start };
    const route = pathTo(player, end);
    const keys = new Set();
    assert.deepEqual(route.at(-1), end);
    while (route.length) {
        advance(player, keys, route, 3.91);
        assert.ok(walkable(player.x, player.y), JSON.stringify(player));
    }
    assert.deepEqual(player, end);
}

test('왼쪽 화단 모서리를 스치는 경로도 한 프레임도 화단 안으로 들어가지 않는다', () => {
    for (const start of [{ x: 175, y: 908 }, { x: 155, y: 928 }]) {
        follow(start, DOOR);
        follow(DOOR, start);
    }
});

test('분수 위로 지나가는 직선을 우회하고 화단, 벤치, 건물과 지도 밖의 클릭을 무시한다', () => {
    const from = { x: 520, y: 770 };
    const to = { x: 1100, y: 770 };
    assert.equal(clearPath(from, to), false);
    follow(from, to);
    follow(to, from);
    for (const [x, y] of [[813, 770], [890, 629], [1340, 760], [290, 720], [522, 510], [522, 1000]]) {
        assert.deepEqual(pathTo(from, { x, y }), []);
    }
    assert.equal(clearPath(DOOR, { x: 1225, y: 582 }), false);
    follow({ x: 1225, y: 582 }, DOOR);
});

test('걷는 도중 수동 조작으로 전환하면 경로가 취소되고 대각선에서도 속도가 같다', () => {
    const start = { x: 510, y: 730 };
    const player = { ...start };
    const route = pathTo(player, DOOR);
    advance(player, new Set(['KeyW', 'ArrowRight']), route, 30);
    assert.equal(route.length, 0);
    assert.ok(player.x > start.x && player.y < start.y);
    assert.ok(Math.abs(Math.hypot(player.x - start.x, player.y - start.y) - 30) < 1e-8);
    advance(player, new Set(['ArrowDown', 'KeyA']), route, 30);
    assert.ok(Math.hypot(player.x - start.x, player.y - start.y) < 1e-8);
    advance(player, new Set(['KeyD', 'ArrowLeft']), route, 10);
    advance(player, new Set(), route, 30);
    assert.ok(Math.hypot(player.x - start.x, player.y - start.y) < 1e-8);
});

test('키를 누르고 있어도 분수와 벽에서 멈추며 현관 바로 앞에서만 입장을 안내한다', () => {
    const player = { x: 522, y: 770 };
    assert.equal(nearDoor(player), false);
    advance(player, new Set(['KeyD']), [], 500);
    assert.ok(player.x <= 641 && player.x >= 639);
    advance(player, new Set(['ArrowLeft']), [], player.x - 522);
    advance(player, new Set(['ArrowUp']), [], 500);
    assert.equal(nearDoor(player), true);
    assert.equal(player.y, 568);
    advance(player, new Set(['KeyS']), [], 900);
    assert.equal(player.y, 968);
    assert.equal(nearDoor({ x: 1225, y: 582 }), false);
});

test('세로·가로 화면에서 처음 위치와 이동한 발이 보이고 탭 좌표를 원래 위치로 변환한다', () => {
    for (const [w, h] of [[1440, 846], [390, 790], [320, 568], [844, 390], [768, 1024], [2560, 1080]]) {
        const width = Math.max(w, h * 1.5);
        const height = h <= 580 ? h : Math.max(h, w * 0.49);
        const initial = spawn(w, h);
        assert.ok(walkable(initial.x, initial.y));
        follow(initial, DOOR);
        for (const player of [initial, DOOR, { x: 155, y: 968 }, { x: 1400, y: 880 }]) {
            const { left, top } = camera(player, w, h, width, height);
            const x = player.x * width / WIDTH + left;
            const y = player.y * height / HEIGHT + top;
            assert.ok(x > 0 && x < w && y > 0 && y < h);
            const result = mapPoint({ left, top, width, height }, x, y);
            assert.ok(Math.hypot(player.x - result.x, player.y - result.y) < 1e-8);
        }
    }
});
