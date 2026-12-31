import clubManifest from './club-solo-v1.json' with { type: 'json' };

// 좌표는 감자의 발 기준이다. 옆문 너머도 같은 방 안의 같은 좌표계를 쓴다.
export const WIDTH = 3120;
export const HEIGHT = 992;
export const WALL = 1280;
export const STUDY = { x: 2200, y: 536 };
export const LOUNGE = { x: 864, y: 504 };
export const PUBLIC_LAYOUT_ID = 'school-public-v1';

const CELL = 8;

function makeRoomBox(w, h, totalHeight = HEIGHT) {
    const top = (totalHeight - h) / 2;
    return { w, h, top, bottom: top + h, y: v => top + Math.round(v * h / totalHeight) };
}

function buildNav(width, height, cell, walls) {
    const cols = width / cell;
    const rows = height / cell;
    const ground = new Uint8Array(cols * rows).fill(1);
    for (const [l, t, r, b] of walls) {
        const cl = Math.max(0, Math.floor(l / cell));
        const cr = Math.min(cols, Math.ceil(r / cell));
        const ct = Math.max(0, Math.floor(t / cell));
        const cb = Math.min(rows, Math.ceil(b / cell));
        for (let row = ct; row < cb; row++) ground.fill(0, row * cols + cl, row * cols + cr);
    }
    const index = (x, y) => Math.floor(y / cell) * cols + Math.floor(x / cell);
    const center = n => ({ x: (n % cols + 0.5) * cell, y: (Math.floor(n / cols) + 0.5) * cell });
    const walkable = (x, y) => x >= 0 && y >= 0 && x < width && y < height && ground[index(x, y)] === 1;

    // 경로를 합칠 때 두 축에서 장애물 안에 있는 시간 구간이 겹치면 모서리도 통과하지 않는다.
    function clear(a, b) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        for (const [l, t, r, bottom] of walls) {
            if (Math.max(a.x, b.x) < l || Math.min(a.x, b.x) >= r
                || Math.max(a.y, b.y) < t || Math.min(a.y, b.y) >= bottom) continue;
            if (!dx || !dy) return false;
            const x1 = (l - a.x) / dx, x2 = (r - a.x) / dx;
            const y1 = (t - a.y) / dy, y2 = (bottom - a.y) / dy;
            if (Math.max(Math.min(x1, x2), Math.min(y1, y2)) <= Math.min(Math.max(x1, x2), Math.max(y1, y2))) return false;
        }
        return true;
    }

    // 책상·벽을 누르면 닿을 수 있는 가장 가까운 바닥까지 걷는다.
    function pathTo(from, target) {
        if (!walkable(from.x, from.y)) return [];
        const valid = walkable(target.x, target.y);
        if (valid && clear(from, target)) return [target];
        const start = index(from.x, from.y);
        const goal = valid ? index(target.x, target.y) : -1;
        const via = new Int32Array(ground.length).fill(-1);
        const queue = [start];
        via[start] = start;
        let best = start, score = Infinity;
        for (let i = 0; i < queue.length; i++) {
            const n = queue[i];
            const p = center(n);
            const distance = (p.x - target.x) ** 2 + (p.y - target.y) ** 2;
            if (distance < score) {
                best = n;
                score = distance;
            }
            if (n === goal) {
                best = goal;
                break;
            }
            const r = Math.floor(n / cols);
            const c = n % cols;
            if (c > 0 && ground[n - 1] && via[n - 1] === -1) { via[n - 1] = n; queue.push(n - 1); }
            if (c + 1 < cols && ground[n + 1] && via[n + 1] === -1) { via[n + 1] = n; queue.push(n + 1); }
            if (r > 0 && ground[n - cols] && via[n - cols] === -1) { via[n - cols] = n; queue.push(n - cols); }
            if (r + 1 < rows && ground[n + cols] && via[n + cols] === -1) { via[n + cols] = n; queue.push(n + cols); }
        }
        const chain = [];
        if (best === goal) chain.push(target);
        for (let n = best; n !== start; n = via[n]) chain.push(center(n));
        const route = [];
        let point = from;
        while (chain.length) {
            let next = chain.pop();
            while (chain.length && clear(point, chain.at(-1))) next = chain.pop();
            route.push(next);
            point = next;
        }
        return route;
    }

    return { walkable, clear, pathTo };
}

// 개인 책상 그림은 폭 103일 때 중심보다 11px 위에서 등받이가 시작된다.
// 좌석 접근점과 충돌 범위는 매니페스트를 따르고 그림과 가림선만 공용 개인석에 맞춘다.
const clubDeskSpan = 103;
const deskCoverY = (y, span) => y - 11 * span / 103;

function createPublicPlan() {
    const classroomBox = makeRoomBox(WIDTH - WALL, 864);
    const loungeBox = {
        ...makeRoomBox(WALL, 800),
        x: u => Math.round(u * WALL / 1586),
        tvScale: 0.77,
        tvX: WALL / 2
    };
    const items = [];
    const pillows = [];
    const seats = [];
    const walls = [];

    function block(left, top, right, bottom) {
        const l = Math.floor(left / CELL);
        const r = Math.ceil(right / CELL);
        const t = Math.floor(top / CELL);
        const b = Math.ceil(bottom / CELL);
        walls.push([l * CELL, t * CELL, r * CELL, b * CELL]);
    }

    block(0, 0, 32, HEIGHT);
    block(WIDTH - 40, 0, WIDTH, HEIGHT);
    block(WALL - 28, 0, WALL + 41, 448);
    block(WALL - 28, 560, WALL + 41, HEIGHT);
    block(0, HEIGHT - 26, WIDTH, HEIGHT);

    const { x, y, tvX, tvScale } = loungeBox;
    const rect = (l, t, r, b) => block(x(l), y(t), x(r), y(b));
    block(0, 0, WALL, y(155));
    block(0, y(893), x(785) - 57, HEIGHT);
    block(x(785) + 57, y(893), WALL, HEIGHT);
    block(tvX - 88 * tvScale, 489 - 64 * tvScale, tvX + 88 * tvScale, 489 + 85 * tvScale);
    rect(0, 137, 424, 309);
    rect(0, 309, 372, 417);
    rect(53, 483, 381, 580);
    rect(25, 619, 344, 756);
    rect(0, 744, 286, 870);
    rect(1171, 256, 1537, 390);
    rect(1245, 360, 1414, 437);
    rect(1422, 365, 1542, 444);
    rect(1134, 628, 1540, 756);
    rect(1260, 596, 1498, 752);
    for (const u of [739, 847]) {
        for (const v of [353, 652]) pillows.push({ x: x(u), y: y(v), gold: true });
    }
    for (const u of [609, 977]) {
        for (const v of [441, 549]) pillows.push({ x: x(u), y: y(v), gold: false });
    }

    const { w, y: sy } = classroomBox;
    const middle = STUDY.x;
    block(WALL, sy(875), middle - w * 0.065, HEIGHT);
    block(middle + w * 0.065, sy(875), WIDTH, HEIGHT);
    block(WALL, 0, WIDTH, sy(205));
    block(WALL, sy(180), WALL + w * 0.157, sy(249));
    block(WIDTH - w * 0.153, sy(180), WIDTH, sy(251));
    // 네 모둠마다 6인 탁자 하나와 개인 책상 네 개를 놓는다.
    for (let row = 0; row < 2; row++) {
        for (const side of [-1, 1]) {
            const cy = sy(378 + row * 316);
            const id = 1 + 2 * row + (side > 0 ? 1 : 0);
            const cx = middle + side * 256;
            const span = 314;
            const places = [];
            items.push({ kind: 'table', x: cx, y: cy, span, id, places });
            block(cx - span / 2 - 14, cy - 54, cx + span / 2 + 14, cy + 57);
            for (const d of [-1, 1]) {
                for (const offset of [-1, 0, 1]) {
                    const px = cx + offset * span * 0.32;
                    block(px - 26, cy + 66 * d - 24, px + 26, cy + 66 * d + 24);
                    places.push({ x: px, d });
                    seats.push({ id: seats.length + 1, x: px, y: cy + d * 109, facing: d < 0 ? 'down' : 'up',
                        coverY: cy + (d < 0 ? -47 : 49) });
                }
            }
            for (let j = 0; j < 4; j++) {
                const px = middle + side * 672 + (j % 2 ? 73 : -73);
                const py = cy + (j < 2 ? -28 : 94);
                items.push({ kind: 'desk', x: px, y: py, i: (j + row + (side > 0 ? 1 : 0)) % 4, span: 103 });
                block(px - 57, py - 47.38, px + 57, py + 29.87);
                seats.push({ id: seats.length + 1, x: px, y: py + 44, facing: 'up', coverY: deskCoverY(py, 103), span: 103 });
            }
            const sx = middle + side * 486;
            items.push({ kind: 'divider', x: sx, y: cy, id });
            block(sx - 34, cy - 112, sx + 34, cy + 108);
        }
    }

    const nav = buildNav(WIDTH, HEIGHT, CELL, walls);
    return {
        layoutId: PUBLIC_LAYOUT_ID,
        kind: 'public',
        capacity: 40,
        width: WIDTH,
        height: HEIGHT,
        wallX: WALL,
        studySpawn: STUDY,
        loungeSpawn: LOUNGE,
        classroom: classroomBox,
        lounge: loungeBox,
        furniture: items,
        cushions: pillows,
        desks: seats,
        sitRange: 80,
        ...nav
    };
}

// 같은 지붕 높이로 외벽, 간판 걸이, 클릭 영역을 결정한다.
export function passageGeometry(plan) {
    const { classroom } = plan;
    const wallHeight = Math.round(classroom.h * 225 / 600);
    const inset = plan.kind === 'club' ? Math.round(wallHeight / 4) : 0;
    const top = classroom.top + inset;
    const signY = plan.kind === 'club' ? Math.max(225, top + 53) : 225;
    return { wallHeight, inset, top, signY };
}

export function passageTarget(plan, point) {
    const { signY } = passageGeometry(plan);
    const dx = Math.abs(point.x - plan.wallX), dy = Math.abs(point.y - signY);
    if (plan.kind === 'club' ? dx > 107 || dy > 24 : dx >= 100 || dy >= 28) return null;
    return point.x < plan.wallX ? plan.loungeSpawn : plan.studySpawn;
}

function createClubPlan(spec) {
    const classroomBox = makeRoomBox(spec.classroom.w, spec.classroom.h, spec.height);
    const loungeBox = {
        ...makeRoomBox(spec.lounge.w, spec.lounge.h, spec.height),
        x: u => Math.round(u * spec.lounge.w / 1586),
        tvScale: spec.lounge.tvScale,
        tvX: spec.lounge.tvX,
        exitX: spec.lounge.exitX
    };
    // 실제 통행 금지 사각형을 개인석 상판 너비와 클릭 영역에 함께 쓴다.
    // 의자 하단과 접근점 사이에 공용 개인석과 같은 간격을 남긴다.
    const items = spec.seats.map(seat => ({
        kind: 'desk',
        x: seat.x,
        y: seat.ay - 44,
        i: seat.style,
        span: clubDeskSpan,
        bounds: spec.blockedRects.find(([l, t, r, b]) =>
            seat.x >= l && seat.x < r && seat.y >= t && seat.y < b)
    }));
    const seats = spec.seats.map((seat, index) => ({
        id: seat.id,
        x: seat.ax,
        y: seat.ay,
        deskX: items[index].x,
        deskY: items[index].y,
        bounds: items[index].bounds,
        coverY: deskCoverY(items[index].y, clubDeskSpan),
        facing: seat.facing,
        span: clubDeskSpan
    }));
    for (const shelf of spec.shelves || []) {
        items.push({ kind: 'shelf', x: shelf.x, y: shelf.y });
    }
    const nav = buildNav(spec.width, spec.height, clubManifest.cell, spec.blockedRects);
    return {
        layoutId: spec.layoutId,
        kind: 'club',
        capacity: spec.capacity,
        width: spec.width,
        height: spec.height,
        wallX: spec.wallX,
        studySpawn: spec.spawn,
        loungeSpawn: spec.loungeSpawn,
        classroom: classroomBox,
        lounge: loungeBox,
        furniture: items,
        cushions: spec.cushions,
        desks: seats,
        sitRange: spec.sitRange ?? clubManifest.sitRange,
        ...nav
    };
}

export const defaultPlan = createPublicPlan();
export const classroom = defaultPlan.classroom;
export const lounge = defaultPlan.lounge;
export const furniture = defaultPlan.furniture;
export const cushions = defaultPlan.cushions;
export const desks = defaultPlan.desks;
export const walkable = defaultPlan.walkable;
export const clear = defaultPlan.clear;
export const pathTo = defaultPlan.pathTo;

const cache = new Map([[PUBLIC_LAYOUT_ID, defaultPlan]]);

export function listClubLayoutIds() {
    return Object.keys(clubManifest.layouts);
}

export function getRoomPlan(layoutId) {
    if (!layoutId || layoutId === PUBLIC_LAYOUT_ID) return defaultPlan;
    if (cache.has(layoutId)) return cache.get(layoutId);
    const spec = clubManifest.layouts[layoutId];
    if (!spec) throw new Error('지원하지 않는 방 배치예요.');
    const plan = createClubPlan(spec);
    cache.set(layoutId, plan);
    return plan;
}
