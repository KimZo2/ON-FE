// 좌표는 감자의 발 기준이다. 옆문 너머도 같은 방 안의 같은 좌표계를 쓴다.
export const WIDTH = 3120;
export const HEIGHT = 992;
export const WALL = 1280;
export const STUDY = { x: 2200, y: 536 };
export const LOUNGE = { x: 864, y: 504 };

function roomPlan(w, h) {
    const top = (HEIGHT - h) / 2;
    return { w, h, top, bottom: top + h, y: v => top + Math.round(v * h / HEIGHT) };
}

export const classroom = roomPlan(WIDTH - WALL, 864);
export const lounge = {
    ...roomPlan(WALL, 800), x: u => Math.round(u * WALL / 1586), tvScale: 0.77, tvX: WALL / 2
};
export const furniture = [];
export const cushions = [];
export const desks = [];

const cell = 8;
const cols = WIDTH / cell;
const rows = HEIGHT / cell;
const ground = new Uint8Array(cols * rows).fill(1);
const walls = [];

function block(left, top, right, bottom) {
    const l = Math.floor(left / cell);
    const r = Math.ceil(right / cell);
    const t = Math.floor(top / cell);
    const b = Math.ceil(bottom / cell);
    walls.push([l * cell, t * cell, r * cell, b * cell]);
    for (let row = t; row < b; row++) ground.fill(0, row * cols + l, row * cols + r);
}

function makeLounge() {
    const { x, y, tvX, tvScale } = lounge;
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
        for (const v of [353, 652]) cushions.push({ x: x(u), y: y(v), gold: true });
    }
    for (const u of [609, 977]) {
        for (const v of [441, 549]) cushions.push({ x: x(u), y: y(v), gold: false });
    }
}

function makeClassroom() {
    const { w, y: sy } = classroom;
    const middle = STUDY.x;
    block(WALL, sy(875), middle - w * 0.065, HEIGHT);
    block(middle + w * 0.065, sy(875), WIDTH, HEIGHT);
    block(WALL, 0, WIDTH, sy(205));
    block(WALL, sy(180), WALL + w * 0.157, sy(249));
    block(WIDTH - w * 0.153, sy(180), WIDTH, sy(251));
    // 네 모둠마다 6인 탁자 하나와 개인 책상 네 개를 놓는다.
    for (let row = 0; row < 2; row++) {
        for (const side of [-1, 1]) {
            const y = sy(378 + row * 316);
            const id = 1 + 2 * row + (side > 0 ? 1 : 0);
            const x = middle + side * 256;
            const span = 314;
            const places = [];
            furniture.push({ kind: 'table', x, y, span, id, places });
            block(x - span / 2 - 14, y - 54, x + span / 2 + 14, y + 57);
            for (const d of [-1, 1]) {
                for (const offset of [-1, 0, 1]) {
                    const px = x + offset * span * 0.32;
                    block(px - 26, y + 66 * d - 24, px + 26, y + 66 * d + 24);
                    places.push({ x: px, d });
                    desks.push({ id: desks.length + 1, x: px, y: y + d * 109, facing: d < 0 ? 'down' : 'up' });
                }
            }
            for (let j = 0; j < 4; j++) {
                const px = middle + side * 672 + (j % 2 ? 73 : -73);
                const py = y + (j < 2 ? -28 : 94);
                furniture.push({ kind: 'desk', x: px, y: py, i: (j + row + (side > 0 ? 1 : 0)) % 4, span: 103 });
                block(px - 57, py - 47.38, px + 57, py + 29.87);
                desks.push({ id: desks.length + 1, x: px, y: py + 44, facing: 'up' });
            }
            const sx = middle + side * 486;
            furniture.push({ kind: 'divider', x: sx, y, id });
            block(sx - 34, y - 112, sx + 34, y + 108);
        }
    }
}

block(0, 0, 32, HEIGHT);
block(WIDTH - 40, 0, WIDTH, HEIGHT);
block(WALL - 28, 0, WALL + 41, 448);
block(WALL - 28, 560, WALL + 41, HEIGHT);
block(0, HEIGHT - 26, WIDTH, HEIGHT);
makeLounge();
makeClassroom();

const index = (x, y) => Math.floor(y / cell) * cols + Math.floor(x / cell);
const center = n => ({ x: (n % cols + 0.5) * cell, y: (Math.floor(n / cols) + 0.5) * cell });
export const walkable = (x, y) => x >= 0 && y >= 0 && x < WIDTH && y < HEIGHT && ground[index(x, y)] === 1;

// 경로를 합칠 때 두 축에서 장애물 안에 있는 시간 구간이 겹치면 모서리도 통과하지 않는다.
export function clear(a, b) {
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
export function pathTo(from, target) {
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
        for (const next of [n - 1, n + 1, n - cols, n + cols]) {
            if (ground[next] && via[next] === -1) {
                via[next] = n;
                queue.push(next);
            }
        }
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
