import test from 'node:test';
import assert from 'node:assert/strict';
import {
    COLLISION_DX,
    COLLISION_DY,
    advanceWithCollision,
    canStepTo,
    collectSolidBlockers,
    ellipseDistSq,
    overlapsActor,
    planPathWithBlockers
} from '../services/school/collision.js';
import {
    LOUNGE,
    STUDY,
    WALL,
    defaultPlan,
    getRoomPlan,
    listClubLayoutIds
} from '../services/school/plan.js';

test('서 있는 다른 캐릭터에게 키보드로 정면 접근하면 막히고 상대를 밀지 않는다', () => {
    const blocker = { userId: 'other', x: STUDY.x + 60, y: STUDY.y };
    const hero = { userId: 'me', x: STUDY.x, y: STUDY.y };
    const keys = new Set(['KeyD']);
    const result = advanceWithCollision(hero, keys, [], 200, defaultPlan.walkable, [blocker]);
    assert.equal(result.blocked, true);
    assert.equal(blocker.x, STUDY.x + 60);
    assert.equal(blocker.y, STUDY.y);
    assert.equal(overlapsActor(hero, blocker), false);
    assert.ok(hero.x <= blocker.x - COLLISION_DX + 2);
});

test('착석자(FOCUS/PAUSED)와 서버 확인 유예 참가자는 바닥 통행을 막지 않고 HELD·접속 중 상대를 막는다', () => {
    const players = new Map([
        ['me', { userId: 'me', x: STUDY.x, y: STUDY.y }],
        ['focus', { userId: 'focus', x: STUDY.x + 30, y: STUDY.y }],
        ['paused', { userId: 'paused', x: STUDY.x + 40, y: STUDY.y }],
        ['held', { userId: 'held', x: STUDY.x + 50, y: STUDY.y }],
        ['grace', { userId: 'grace', x: STUDY.x + 60, y: STUDY.y, grace: true }],
        ['standing', { userId: 'standing', x: STUDY.x + 70, y: STUDY.y, grace: false }]
    ]);
    const seats = [
        { userId: 'focus', seatId: 1, state: 'FOCUS' },
        { userId: 'paused', seatId: 2, state: 'PAUSED' },
        { userId: 'held', seatId: 3, state: 'HELD' }
    ];
    const blockers = collectSolidBlockers(players, 'me', seats);
    assert.deepEqual(blockers.map(b => b.userId).sort(), ['held', 'standing']);
});

test('동시 스폰·기존 겹침에서는 더 멀어지는 이동만 허용하고 다른 상대에게 새로 겹치지 않는다', () => {
    const sameSpot = { userId: 'other-a', x: STUDY.x, y: STUDY.y };
    const nearby = { userId: 'other-b', x: STUDY.x + 50, y: STUDY.y };
    const hero = { x: STUDY.x, y: STUDY.y };

    // 같은 좌표에서 왼쪽으로 탈출은 허용된다.
    assert.equal(canStepTo(hero, { x: STUDY.x - 4, y: STUDY.y }, [sameSpot, nearby], defaultPlan.walkable), true);

    // 이미 부분 겹침 상태(10px 떨어짐)에서 더 가까워지는 이동은 차단되고 멀어지는 이동은 허용된다.
    const partial = { x: STUDY.x + 10, y: STUDY.y };
    assert.equal(canStepTo(partial, { x: STUDY.x + 8, y: STUDY.y }, [sameSpot], defaultPlan.walkable), false);
    assert.equal(canStepTo(partial, { x: STUDY.x + 12, y: STUDY.y }, [sameSpot], defaultPlan.walkable), true);

    // 탈출 중 겹치지 않았던 제2의 상대(nearby, x+50) 타원(Dx=36 -> x+14 경계) 안으로 진입하는 이동은 차단된다.
    const edge = { x: STUDY.x + 14, y: STUDY.y };
    assert.equal(overlapsActor(edge, nearby), false);
    assert.equal(overlapsActor({ x: STUDY.x + 16, y: STUDY.y }, nearby), true);
    assert.equal(canStepTo(edge, { x: STUDY.x + 16, y: STUDY.y }, [sameSpot, nearby], defaultPlan.walkable), false);
});

test('클릭·탭 경로가 정지 상대로 막히면 안전하게 우회하거나 가장 가까운 비겹침 바닥에서 멈춘다', () => {
    const blocker = { userId: 'other', x: STUDY.x + 80, y: STUDY.y };
    const from = { x: STUDY.x, y: STUDY.y };
    const target = { x: STUDY.x + 160, y: STUDY.y };
    const route = planPathWithBlockers(defaultPlan, from, target, [blocker]);
    assert.ok(route.length >= 2, '직선 경로가 막혀 우회 경유지가 필요하다');

    const hero = { ...from };
    const keys = new Set();
    let steps = 0;
    while (route.length && steps < 500) {
        const res = advanceWithCollision(hero, keys, route, 4, defaultPlan.walkable, [blocker]);
        assert.equal(res.blocked, false);
        assert.equal(overlapsActor(hero, blocker), false);
        assert.equal(defaultPlan.walkable(hero.x, hero.y), true);
        steps++;
    }
    assert.equal(route.length, 0);
    assert.ok(Math.hypot(hero.x - target.x, hero.y - target.y) < 1);

    // 목표 지점 자체에 상대가 서 있으면 겹치지 않는 가장 가까운 위치까지 걷고 멈춘다.
    const toBlocker = planPathWithBlockers(defaultPlan, from, blocker, [blocker]);
    assert.ok(toBlocker.length >= 1);
    const dest = toBlocker.at(-1);
    assert.equal(overlapsActor(dest, blocker), false);
    assert.ok(ellipseDistSq(dest, blocker) >= 1 - 1e-6);
});

test('동시 스폰 겹침 상태에서 클릭 경로로 안전하게 탈출할 수 있다', () => {
    const blocker = { userId: 'other', x: STUDY.x, y: STUDY.y };
    const from = { x: STUDY.x, y: STUDY.y };
    const target = { x: STUDY.x + 120, y: STUDY.y };
    const route = planPathWithBlockers(defaultPlan, from, target, [blocker]);
    assert.ok(route.length >= 1);
    const hero = { ...from };
    let steps = 0;
    while (route.length && steps < 500) {
        const res = advanceWithCollision(hero, new Set(), route, 4, defaultPlan.walkable, [blocker]);
        assert.equal(res.blocked, false);
        steps++;
    }
    assert.equal(overlapsActor(hero, blocker), false);
    assert.ok(Math.hypot(hero.x - target.x, hero.y - target.y) < 1);
});

test('공개방과 모든 친구 방 옆문(112px)에서 한 명이 서 있어도 다른 참가자가 통과할 수 있다', () => {
    const plans = [defaultPlan, ...listClubLayoutIds().map(getRoomPlan)];
    for (const plan of plans) {
        const doorBlocker = { userId: 'guard', x: plan.wallX, y: 504 };
        const route = planPathWithBlockers(plan, plan.loungeSpawn, plan.studySpawn, [doorBlocker]);
        assert.ok(route.length >= 1, `${plan.layoutId}: 옆문 우회 경로가 있어야 한다`);
        const hero = { ...plan.loungeSpawn };
        let steps = 0;
        while (route.length && steps < 2000) {
            const res = advanceWithCollision(hero, new Set(), route, 6, plan.walkable, [doorBlocker]);
            assert.equal(res.blocked, false, `${plan.layoutId}: 옆문 우회 중 막히지 않아야 한다`);
            assert.equal(overlapsActor(hero, doorBlocker), false);
            steps++;
        }
        assert.ok(hero.x > plan.wallX, `${plan.layoutId}: 자습실로 넘어와야 한다`);
    }
});

test('부분 겹침 좌표 격자에서 4방향 클릭·탭 탈출 경로가 차단 없이 비겹침 바닥까지 벗어난다', () => {
    const blocker = { userId: 'other', x: STUDY.x, y: STUDY.y };
    const targets = [
        { x: STUDY.x - 150, y: STUDY.y },
        { x: STUDY.x + 150, y: STUDY.y },
        { x: STUDY.x, y: STUDY.y - 100 },
        { x: STUDY.x, y: STUDY.y + 100 }
    ];
    let checked = 0;
    for (let dx = -34; dx <= 34; dx += 4) {
        for (let dy = -18; dy <= 18; dy += 4) {
            const from = { x: blocker.x + dx, y: blocker.y + dy };
            if (!overlapsActor(from, blocker) || !defaultPlan.walkable(from.x, from.y)) continue;
            for (const target of targets) {
                checked++;
                const route = planPathWithBlockers(defaultPlan, from, target, [blocker]);
                assert.ok(route.length >= 1, `탈출 경로 필요: ${JSON.stringify({ from, target })}`);
                const hero = { ...from };
                let steps = 0;
                while (route.length && steps < 1000) {
                    const res = advanceWithCollision(hero, new Set(), route, 4, defaultPlan.walkable, [blocker]);
                    assert.equal(res.blocked, false, `차단 발생: ${JSON.stringify({ from, target, hero })}`);
                    assert.equal(defaultPlan.walkable(hero.x, hero.y), true);
                    steps++;
                }
                assert.equal(route.length, 0);
                assert.equal(overlapsActor(hero, blocker), false);
            }
        }
    }
    assert.ok(checked >= 300);
});

test('벽 인접·다수 상대·계단식 이동 상황에서도 기존 부분 겹침 탈출이 차단되지 않는다', () => {
    // 왼쪽 벽(x=32) 바로 옆에서 부분 겹침 탈출
    const wallBlocker = { userId: 'wall-b', x: 62, y: 536 };
    for (const from of [{ x: 32, y: 536 }, { x: 34, y: 536 }, { x: 38, y: 530 }]) {
        assert.equal(overlapsActor(from, wallBlocker), true);
        for (const target of [{ x: 160, y: 536 }, { x: 40, y: 450 }, { x: 40, y: 620 }]) {
            const route = planPathWithBlockers(defaultPlan, from, target, [wallBlocker]);
            assert.ok(route.length >= 1);
            const hero = { ...from };
            let steps = 0;
            while (route.length && steps < 1000) {
                const res = advanceWithCollision(hero, new Set(), route, 3, defaultPlan.walkable, [wallBlocker]);
                assert.equal(res.blocked, false);
                steps++;
            }
            assert.equal(overlapsActor(hero, wallBlocker), false);
        }
    }

    // 다수 상대 주변에서 부분 겹침 탈출 및 계단식 대각 목표 이동
    const blockers = [
        { userId: 'a', x: STUDY.x, y: STUDY.y },
        { userId: 'b', x: STUDY.x + 60, y: STUDY.y },
        { userId: 'c', x: STUDY.x - 60, y: STUDY.y }
    ];
    for (const from of [{ x: STUDY.x + 3, y: STUDY.y + 3 }, { x: STUDY.x - 30, y: STUDY.y }]) {
        const target = { x: STUDY.x + 140, y: STUDY.y - 80 };
        const route = planPathWithBlockers(defaultPlan, from, target, blockers);
        assert.ok(route.length >= 1);
        const hero = { ...from };
        let steps = 0;
        while (route.length && steps < 1500) {
            const res = advanceWithCollision(hero, new Set(), route, 1.5, defaultPlan.walkable, blockers);
            assert.equal(res.blocked, false);
            assert.equal(defaultPlan.walkable(hero.x, hero.y), true);
            steps++;
        }
        assert.equal(route.length, 0);
        for (const b of blockers) assert.equal(overlapsActor(hero, b), false);
    }
});

test('공개방과 모든 친구 방 좌석 접근점은 Dx=36, Dy=20 타원에서 서로 겹치지 않는다', () => {
    const plans = [defaultPlan, ...listClubLayoutIds().map(getRoomPlan)];
    for (const plan of plans) {
        for (let i = 0; i < plan.desks.length; i++) {
            for (let j = i + 1; j < plan.desks.length; j++) {
                assert.equal(
                    overlapsActor(plan.desks[i], plan.desks[j], COLLISION_DX, COLLISION_DY),
                    false,
                    `${plan.layoutId}: 좌석 ${plan.desks[i].id}와 ${plan.desks[j].id} 겹침`
                );
            }
        }
    }
});
