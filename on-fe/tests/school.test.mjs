import test from 'node:test';
import assert from 'node:assert/strict';
import { advance } from '../services/plaza/movement.js';
import { clickedSeat } from '../services/school/study.js';
import { passageGeometry, passageTarget, getRoomPlan, listClubLayoutIds, WIDTH, WALL, STUDY, LOUNGE, desks, cushions, furniture, walkable, pathTo } from '../services/school/plan.js';
import { camera, floorPoint, spread } from '../services/school/view.js';

function walk(from, to) {
    const p = { ...from };
    const route = pathTo(p, to);
    const keys = new Set();
    while (route.length) {
        advance(p, keys, route, 3.91, walkable);
        assert.ok(walkable(p.x, p.y), JSON.stringify({ from, to, p }));
    }
    assert.deepEqual(p, to);
}

test('자습실 40석과 휴게실 방석의 접근 지점은 옆문으로 연결된다', () => {
    assert.equal(desks.length, 40);
    assert.equal(furniture.filter(p => p.kind === 'desk').length, 16);
    assert.equal(furniture.filter(p => p.kind === 'table').length, 4);
    for (const { x, y } of desks) {
        walk(LOUNGE, { x, y });
        walk({ x, y }, LOUNGE);
    }
    for (const { x, y } of cushions) walk(STUDY, { x, y });
});

test('정지와 점프에 관계없이 책상과 벽이 막고 옆문에서만 두 공간을 오간다', () => {
    for (const unit of furniture) assert.equal(walkable(unit.x, unit.y), false);
    assert.equal(walkable(640, 489), false);
    for (const jumping of [false, true]) {
        const p = { x: WALL + 88, y: 430, jumping };
        const keys = new Set(['KeyA']);
        advance(p, keys, [], 180, walkable);
        assert.ok(p.x > WALL);
        p.y = 504;
        advance(p, keys, [], 180, walkable);
        assert.ok(p.x < WALL);
        assert.equal(p.y, 504);
    }
});

test('세로·가로·확대 화면에서 바닥을 누르면 감자 발 좌표로 변환한다', () => {
    for (const [width, height] of [[390, 844], [844, 390], [1366, 840], [320, 568]]) {
        for (const point of [LOUNGE, STUDY, { x: WALL, y: 536 }, { x: WIDTH - 45, y: 480 }]) {
            for (const zoom of [1, 1.5, 2]) {
                const view = camera(point, width, height, zoom, false);
                const x = view.left + point.x * view.scale;
                const y = view.top + point.y * view.scale;
                assert.ok(x > 0 && x < width && y > 0 && y < height);
                const tap = floorPoint(view, x, y);
                assert.ok(Math.hypot(point.x - tap.x, point.y - tap.y) < 0.001);
            }
        }
    }
});

function crowd(n, point = STUDY, width = 1366, height = 840) {
    const people = Array.from({ length: n }, (_, i) => ({ ...point, userId: String(i), me: i === 0 }));
    const view = camera(point, width, height, 1, false);
    const visible = spread(people, view, width, height);
    assert.equal(visible[0].x, point.x);
    assert.equal(visible[0].y, point.y);
    assert.equal(visible.reduce((count, p) => count + 1 + (p.extra || 0), 0), n);
    for (const p of visible) {
        assert.ok(walkable(p.x, p.y));
        const screenX = p.x * view.scale + view.left;
        assert.ok(screenX >= 0 && screenX <= width);
        assert.equal(p.y, point.y);
        assert.ok(Math.abs(p.x - point.x) < 128);
    }
    assert.ok(people.every(p => p.x === point.x && p.y === point.y));
    return visible;
}

test('같은 입구의 2명과 3명은 따로 보이고 40명은 세 감자와 추가 인원으로 표시한다', () => {
    for (const n of [2, 3, 40]) {
        const result = crowd(n);
        assert.equal(new Set(result.map(p => p.x)).size, Math.min(n, 3));
        assert.equal(result[0].extra, Math.max(0, n - 3));
    }
});

test('휴대폰 가장자리와 가구 옆에서는 화면이나 통로를 벗어나는 감자를 합쳐 표시한다', () => {
    for (const point of [{ x: 35, y: 500 }, { x: 3078, y: 500 }, { x: 2200, y: 400 }]) {
        const visible = crowd(40, point, 390, 844);
        assert.ok(visible.length <= 2);
    }
    assert.equal(crowd(40, STUDY, 390, 844)[0].extra, 37);
});

test('착석 가림선은 접근 위치와 별개로 상판 또는 등받이에 맞는다', () => {
    for (const unit of furniture) {
        if (unit.kind === 'table') {
            for (const { x, d } of unit.places) {
                const seat = desks.find(s => s.x === x && s.y === unit.y + d * 109);
                assert.equal(seat.facing, d < 0 ? 'down' : 'up');
                const edge = unit.y + (d < 0 ? -99 / 2 : 76 - 56 / 2);
                assert.ok(Math.abs(seat.coverY - edge) <= 3);
            }
        } else if (unit.kind === 'desk') {
            const seat = desks.find(s => s.x === unit.x && s.y === unit.y + 44);
            assert.equal(seat.facing, 'up');
            assert.equal(seat.coverY, unit.y - 11);
        }
    }
});

test('친구 방 모든 좌석은 접근점 대신 개별 책상 그림의 등받이에 맞춘다', () => {
    for (const id of listClubLayoutIds()) {
        const plan = getRoomPlan(id);
        for (const seat of plan.desks) {
            const desk = plan.furniture.find(p => p.kind === 'desk' && p.x === seat.x && p.y === seat.deskY);
            assert.equal(seat.facing, 'up');
            assert.equal(desk.span, 103);
            assert.equal(seat.span, desk.span);
            assert.ok(Math.abs((desk.y - seat.coverY) / desk.span - 11 / 103) < 1e-6);
        }
    }
});

test('간판 양쪽과 아래 가장자리 클릭이 정원별 간판 높이를 따른다', () => {
    for (const id of [undefined, ...listClubLayoutIds()]) {
        const plan = getRoomPlan(id);
        const y = plan.capacity <= 4 ? 276 : plan.capacity <= 6 ? 250 : 225;
        assert.equal(passageGeometry(plan).signY, y);
        for (const dy of [-22, 0, 23]) {
            assert.equal(passageTarget(plan, { x: plan.wallX - 34, y: y + dy }), plan.loungeSpawn);
            assert.equal(passageTarget(plan, { x: plan.wallX + 34, y: y + dy }), plan.studySpawn);
        }
        assert.equal(passageTarget(plan, { x: plan.wallX + 34, y: y + 30 }), null);
    }
});

test('상판 양쪽 끝과 의자, 접근점은 같은 좌석이며 통로 바닥은 선택하지 않는다', () => {
    for (const id of listClubLayoutIds()) {
        const plan = getRoomPlan(id);
        for (const seat of plan.desks) {
            const [l, t, r, b] = seat.bounds;
            assert.equal(seat.y - seat.deskY, 44);
            assert.equal(plan.walkable(seat.x, seat.y), true);
            for (const x of [l, seat.x, r - 1]) {
                for (const y of [t, seat.deskY, b - 1]) {
                    assert.equal(plan.walkable(x, y), false);
                    assert.equal(clickedSeat({ x, y }, plan), seat);
                }
            }
            for (const y of [seat.coverY, seat.deskY + 20, seat.y]) {
                assert.equal(clickedSeat({ x: seat.x, y }, plan), seat);
            }
            for (const x of [l - 1, r]) {
                const p = { x, y: seat.deskY };
                if (plan.walkable(x, p.y)) assert.equal(clickedSeat(p, plan), null);
                else assert.ok(clickedSeat(p, plan));
            }
        }
    }
    const school = getRoomPlan();
    assert.equal(clickedSeat(school.desks[0], school), school.desks[0]);
});
