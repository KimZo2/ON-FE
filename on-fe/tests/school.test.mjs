import test from 'node:test';
import assert from 'node:assert/strict';
import { advance } from '../services/plaza/movement.js';
import { clickedSeat } from '../services/school/study.js';
import { passageGeometry, passageTarget, getRoomPlan, listClubLayoutIds, WIDTH, WALL, STUDY, LOUNGE, desks, cushions, furniture, walkable, pathTo } from '../services/school/plan.js';
import { camera, floorPoint, orderPeople } from '../services/school/view.js';
import { mountSchool } from '../services/school/walk.js';
import { RoomPositions } from '../services/connection/RoomPositions.js';
import { StompConnectionManager } from '../services/connection/StompConnectionManager.js';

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

test('같은 좌표에 여러 감자가 있어도 화면에서 임의로 옆으로 밀지 않고 본인만 위에 그린다', () => {
    const people = [
        { userId: 'other-1', x: STUDY.x, y: STUDY.y, me: false },
        { userId: 'me', x: STUDY.x, y: STUDY.y, me: true },
        { userId: 'other-2', x: STUDY.x, y: STUDY.y - 20, me: false },
        { userId: 'other-3', x: STUDY.x, y: STUDY.y + 20, me: false }
    ];
    const ordered = orderPeople(people);
    assert.deepEqual(ordered.map(p => p.userId), ['other-2', 'other-1', 'me', 'other-3']);
    for (const p of ordered) {
        const orig = people.find(o => o.userId === p.userId);
        assert.equal(p.x, orig.x);
        assert.equal(p.y, orig.y);
    }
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

function createMockCtx(canvas) {
    const gradient = { addColorStop() {} };
    return new Proxy({ canvas }, {
        get(target, prop) {
            if (prop in target) return target[prop];
            if (prop === 'measureText') return () => ({ width: 24 });
            if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => gradient;
            return () => {};
        },
        set(target, prop, value) {
            target[prop] = value;
            return true;
        }
    });
}

async function mountSchoolHarness(t, { me, others = [], initialStudy } = {}) {
    const winListeners = new Map();
    const docListeners = new Map();
    const canvasListeners = new Map();
    const addListener = (map, type, fn) => {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(fn);
    };
    const removeListener = (map, type, fn) => map.get(type)?.delete(fn);
    const emit = (map, type, event) => {
        for (const fn of [...(map.get(type) ?? [])]) fn(event);
    };

    let now = 1000;
    const rafQueue = new Map();
    let nextRafId = 1;
    const orig = {
        window: globalThis.window,
        document: globalThis.document,
        ResizeObserver: globalThis.ResizeObserver,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
        perfNow: performance.now
    };

    const makeCanvas = () => {
        const c = {
            clientWidth: 1200,
            clientHeight: 800,
            width: 1200,
            height: 800,
            focus() {},
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 800 }),
            addEventListener: (type, fn) => addListener(canvasListeners, type, fn),
            removeEventListener: (type, fn) => removeListener(canvasListeners, type, fn),
            getContext() { return createMockCtx(c); }
        };
        return c;
    };

    globalThis.window = {
        devicePixelRatio: 1,
        matchMedia: () => ({ matches: false }),
        addEventListener: (type, fn) => addListener(winListeners, type, fn),
        removeEventListener: (type, fn) => removeListener(winListeners, type, fn)
    };
    globalThis.document = {
        createElement: () => makeCanvas(),
        addEventListener: (type, fn) => addListener(docListeners, type, fn),
        removeEventListener: (type, fn) => removeListener(docListeners, type, fn)
    };
    globalThis.ResizeObserver = class {
        observe() {}
        disconnect() {}
    };
    globalThis.requestAnimationFrame = fn => {
        const id = nextRafId++;
        rafQueue.set(id, fn);
        return id;
    };
    globalThis.cancelAnimationFrame = id => rafQueue.delete(id);
    performance.now = () => now;

    const handlers = new Map();
    const sends = [];
    const errors = [];
    const connection = new StompConnectionManager({
        guest: true,
        createClient: () => ({
            connected: false,
            activate() { this.connected = true; this.onConnect(); },
            deactivate() { this.connected = false; },
            subscribe(topic, handler) {
                handlers.set(topic, handler);
                return { unsubscribe: () => handlers.delete(topic) };
            },
            publish(frame) {
                sends.push({ to: frame.destination, body: JSON.parse(frame.body) });
            }
        })
    });
    const send = (topic, data) => handlers.get(topic)?.({ body: JSON.stringify(data) });
    const fail = err => { errors.push(err); connection.detach(); };
    await connection.connect(fail);
    const joining = connection.joinRoom('A', me.userId);
    send('/user/queue/join', { roomId: 'A', userId: me.userId, message: 'OK' });
    await joining;

    const positions = new RoomPositions(connection, me.userId, fail);
    const ready = positions.sync({ update() {}, message() {}, leave() {} });
    send('/user/queue/pos-snapshot', { roomId: 'A', positions: [me, ...others] });
    await ready;

    let studySnap = initialStudy ?? { me: { state: 'FREE', seatId: null }, pending: null, needsSync: false, public: { seats: [] } };
    const study = {
        snapshot: () => studySnap,
        setSnapshot(next) { studySnap = next; },
        send: async () => {}
    };

    const canvas = makeCanvas();
    const assets = { yellow: {}, red: {}, blue: {}, 'public-study': {}, hall: {}, desks: {}, tables: {}, tv: {}, garden: {} };
    const controls = mountSchool(canvas, positions, assets, '자습실', () => {}, study);

    t.after(() => {
        controls.destroy();
        connection.detach();
        globalThis.window = orig.window;
        globalThis.document = orig.document;
        globalThis.ResizeObserver = orig.ResizeObserver;
        globalThis.requestAnimationFrame = orig.requestAnimationFrame;
        globalThis.cancelAnimationFrame = orig.cancelAnimationFrame;
        performance.now = orig.perfNow;
    });

    const stepFrame = (dtMs = 50) => {
        now += dtMs;
        const pending = [...rafQueue.entries()];
        rafQueue.clear();
        for (const [, fn] of pending) fn(now);
    };
    const moves = () => sends.filter(s => s.to === '/app/room/A/move').map(s => s.body);
    const keyEvent = code => ({
        code, altKey: false, ctrlKey: false, metaKey: false, defaultPrevented: false,
        isComposing: false, repeat: false, target: {}, preventDefault() {}
    });

    return {
        controls, positions, connection, study, sends, moves, errors, send, stepFrame,
        keyDown: code => emit(winListeners, 'keydown', keyEvent(code)),
        keyUp: code => emit(winListeners, 'keyup', keyEvent(code))
    };
}

test('클릭 경로 이동 중 서버 COLLISION ACK를 받으면 경로를 중단하고 정지 패킷을 1회 전송하며 이동 재개가 된다', async t => {
    const me = {
        userId: 'me', nickname: '나', avatar: 1, x: STUDY.x, y: STUDY.y,
        direction: 'left', seq: 62, isMoving: false, jumping: false, version: 10
    };
    const h = await mountSchoolHarness(t, { me });

    // 클릭 경로(휴게실 이동) 시작 후 연속 이동 패킷 3건 전송(고지연 인플라이트 시뮬레이션)
    h.controls.cross();
    h.stepFrame(50); // seq 63
    h.stepFrame(50);
    h.stepFrame(50); // seq 64 (100ms 경과)
    h.stepFrame(50);
    h.stepFrame(50); // seq 65 (100ms 경과)

    const sentBefore = h.moves();
    assert.equal(sentBefore.length, 3);
    assert.ok(sentBefore.every(m => m.isMoving === true));
    const [m63, m64, m65] = sentBefore;

    // 63은 서버 승인(isMoving: true), 64와 65는 충돌 거절(appliedSeq: 63)
    h.send('/user/queue/move-ack', { roomId: 'A', ok: true, appliedSeq: m63.seq });
    h.send('/user/queue/move-ack', {
        roomId: 'A', ok: false, code: 'COLLISION',
        appliedSeq: m63.seq, requestedSeq: m64.seq, x: m63.x, y: m63.y, version: 11
    });

    const afterFirstCollision = h.moves();
    assert.equal(afterFirstCollision.length, 4);
    assert.equal(afterFirstCollision[3].isMoving, false);
    assert.equal(afterFirstCollision[3].x, m63.x);
    assert.equal(afterFirstCollision[3].y, m63.y);

    // 연이어 도착한 65 COLLISION은 중복 정지 패킷을 보내지 않는다.
    h.send('/user/queue/move-ack', {
        roomId: 'A', ok: false, code: 'COLLISION',
        appliedSeq: m63.seq, requestedSeq: m65.seq, x: m63.x, y: m63.y, version: 11
    });
    assert.equal(h.moves().length, 4);

    // 정지 패킷 승인 후 추가 프레임이 흘러도 경로가 재개되거나 추가 패킷이 나가지 않는다.
    h.send('/user/queue/move-ack', { roomId: 'A', ok: true, appliedSeq: afterFirstCollision[3].seq });
    h.stepFrame(50);
    h.stepFrame(50);
    assert.equal(h.moves().length, 4);

    // 새 클릭 경로로 이동을 재개하면 즉시 isMoving: true를 전송한다.
    h.controls.approach(1);
    h.stepFrame(50);
    assert.equal(h.moves().length, 5);
    assert.equal(h.moves().at(-1).isMoving, true);
    assert.equal(h.errors.length, 0);
});

test('키보드 유지·늦은 ACK·로컬 정지 직후 충돌·좌석 착석·방 전환/재접속에서 충돌 정지 회귀가 없다', async t => {
    const me = {
        userId: 'me', nickname: '나', avatar: 1, x: STUDY.x, y: STUDY.y,
        direction: 'left', seq: 10, isMoving: false, jumping: false, version: 1
    };
    const h = await mountSchoolHarness(t, { me });

    // 1. 키보드 유지 중 COLLISION은 정지 패킷을 강제하지 않고 키를 뗄 때 정지한다.
    h.keyDown('KeyA');
    h.stepFrame(50); // seq 11
    h.stepFrame(50);
    h.stepFrame(50); // seq 12
    const [k11, k12] = h.moves();
    h.send('/user/queue/move-ack', { roomId: 'A', ok: true, appliedSeq: k11.seq });
    h.send('/user/queue/move-ack', {
        roomId: 'A', ok: false, code: 'COLLISION',
        appliedSeq: k11.seq, requestedSeq: k12.seq, x: k11.x, y: k11.y, version: 2
    });
    assert.equal(h.moves().length, 2);
    h.keyUp('KeyA');
    assert.equal(h.moves().length, 3);
    assert.equal(h.moves().at(-1).isMoving, false);
    h.send('/user/queue/move-ack', { roomId: 'A', ok: true, appliedSeq: h.moves().at(-1).seq });

    // 2. 이미 승인된 순번 이전의 늦은 COLLISION은 무시한다.
    const countAfterApproved = h.moves().length;
    h.send('/user/queue/move-ack', {
        roomId: 'A', ok: false, code: 'COLLISION',
        appliedSeq: k11.seq, requestedSeq: k12.seq, x: k11.x, y: k11.y, version: 2
    });
    assert.equal(h.moves().length, countAfterApproved);

    // 3. 로컬 정지(blur 등)가 충돌 좌표로 전송된 직후 이전 이동의 늦은 COLLISION이 오면 권위 좌표 정지를 1회 전송한다.
    h.controls.cross();
    h.stepFrame(50); // approved moving
    h.stepFrame(50);
    h.stepFrame(50); // colliding moving
    const beforeBlur = h.moves();
    const okMove = beforeBlur.at(-2);
    const badMove = beforeBlur.at(-1);
    h.send('/user/queue/move-ack', { roomId: 'A', ok: true, appliedSeq: okMove.seq });
    h.controls.toggleMap(); // 내부 stop()으로 충돌 좌표 정지 전송(hero.isMoving = false)
    h.controls.toggleMap(); // 지도 닫기
    const countAfterLocalStop = h.moves().length;
    assert.equal(h.moves().at(-1).isMoving, false);
    h.send('/user/queue/move-ack', {
        roomId: 'A', ok: false, code: 'COLLISION',
        appliedSeq: okMove.seq, requestedSeq: badMove.seq, x: okMove.x, y: okMove.y, version: 3
    });
    assert.equal(h.moves().length, countAfterLocalStop + 1);
    assert.equal(h.moves().at(-1).isMoving, false);
    assert.equal(h.moves().at(-1).x, okMove.x);
    assert.equal(h.moves().at(-1).y, okMove.y);
    h.send('/user/queue/move-ack', { roomId: 'A', ok: true, appliedSeq: h.moves().at(-1).seq });

    // 4. 착석 요청 대기(pending: SIT)와 착석(FOCUS) 상태에서는 늦은 COLLISION이 와도 positions.move를 보내지 않는다.
    h.controls.cross();
    h.stepFrame(50); // moving 1 (approved)
    h.stepFrame(50);
    h.stepFrame(50); // moving 2 (colliding 1)
    h.stepFrame(50);
    h.stepFrame(50); // moving 3 (colliding 2)
    const beforeSeat = h.moves();
    const prevMove = beforeSeat.at(-3);
    const collidingMove1 = beforeSeat.at(-2);
    const collidingMove2 = beforeSeat.at(-1);
    h.send('/user/queue/move-ack', { roomId: 'A', ok: true, appliedSeq: prevMove.seq });
    h.study.setSnapshot({ me: { state: 'FREE', seatId: null }, pending: 'SIT', needsSync: false, public: { seats: [] } });
    const countBeforeSeatedCollision = h.moves().length;
    h.send('/user/queue/move-ack', {
        roomId: 'A', ok: false, code: 'COLLISION',
        appliedSeq: prevMove.seq, requestedSeq: collidingMove1.seq, x: prevMove.x, y: prevMove.y, version: 4
    });
    assert.equal(h.moves().length, countBeforeSeatedCollision);
    h.study.setSnapshot({ me: { state: 'FOCUS', seatId: 1 }, pending: null, needsSync: false, public: { seats: [{ seatId: 1, userId: 'me', state: 'FOCUS' }] } });
    h.send('/user/queue/move-ack', {
        roomId: 'A', ok: false, code: 'COLLISION',
        appliedSeq: prevMove.seq, requestedSeq: collidingMove2.seq, x: prevMove.x, y: prevMove.y, version: 5
    });
    assert.equal(h.moves().length, countBeforeSeatedCollision);

    // 5. 방 전환/재접속(destroy + detach) 후 지연 COLLISION은 아무 패킷도 보내지 않는다.
    h.study.setSnapshot({ me: { state: 'FREE', seatId: null }, pending: null, needsSync: false, public: { seats: [] } });
    h.controls.destroy();
    h.connection.detach();
    h.send('/user/queue/move-ack', {
        roomId: 'A', ok: false, code: 'COLLISION',
        appliedSeq: prevMove.seq, requestedSeq: collidingMove2.seq + 1, x: prevMove.x, y: prevMove.y, version: 6
    });
    assert.equal(h.moves().length, countBeforeSeatedCollision);
    assert.equal(h.errors.length, 0);
});
