// 원본 광장 그림의 좌표계다. 모든 위치와 충돌 판정의 기준점은 감자의 발이다.
export const WIDTH = 1568;
export const HEIGHT = 1003;
export const DOOR = { x: 522, y: 582 };
const CELL = 8;
const COLS = WIDTH / CELL;
const ROWS = Math.ceil(HEIGHT / CELL);

export const nearDoor = ({ x, y }) => Math.abs(x - DOOR.x) < 96 && y < 655;

const STEPS_END = 668;
const LEFT_END = 887;
const RIGHT_END = 880;
const fountainX = x => (x - 813) / 172;
const fountainY = y => (y - 770) / 76;
const leftEdge = y => Math.max(208, 405 - (y - STEPS_END) * 0.93);
const rightEdge = y => Math.min(1340, 1245 + (y - STEPS_END) * 0.58);

function onSteps(x, y) {
    const width = 70 + (y - 568) * 0.22;
    return Math.abs(x - DOOR.x) <= width || Math.abs(x - 1225) <= width - 22;
}

export function walkable(x, y) {
    if (y < 568 || y > 968 || x < 155 || x > 1400) return false;
    if (y < STEPS_END) return onSteps(x, y);
    if (y < LEFT_END && x < leftEdge(y)) return false;
    if (y < RIGHT_END && x > rightEdge(y)) return false;
    return fountainX(x) ** 2 + fountainY(y) ** 2 >= 1;
}

const cellAt = (x, y) => Math.floor(x / CELL) + Math.floor(y / CELL) * COLS;
const center = index => ({
    x: (index % COLS + 0.5) * CELL,
    y: (Math.floor(index / COLS) + 0.5) * CELL
});

// 양 끝과 장애물 경계가 바뀌는 곳에서 선분을 검사해 짧게 스치는 모서리도 막는다.
export function clearPath(from, to) {
    if (!walkable(from.x, from.y) || !walkable(to.x, to.y)) return false;
    const [top, bottom] = from.y < to.y ? [from, to] : [to, from];
    const xAt = y => top.x + (bottom.x - top.x) * (y - top.y) / (bottom.y - top.y);
    if (top.y < STEPS_END) {
        const exitX = bottom.y < STEPS_END ? bottom.x : xAt(STEPS_END);
        if (!onSteps(exitX, STEPS_END) || !onSteps((top.x + exitX) / 2, STEPS_END)) return false;
        if (bottom.y >= STEPS_END && !walkable(exitX, STEPS_END)) return false;
    }
    if (top.y < LEFT_END && bottom.y >= LEFT_END && xAt(LEFT_END) < leftEdge(LEFT_END)) return false;
    if (top.y < RIGHT_END && bottom.y >= RIGHT_END && xAt(RIGHT_END) > rightEdge(RIGHT_END)) return false;

    // 분수의 타원을 단위원으로 바꿔 선분에서 중심에 가장 가까운 지점을 확인한다.
    const x = fountainX(from.x);
    const y = fountainY(from.y);
    const dx = fountainX(to.x) - x;
    const dy = fountainY(to.y) - y;
    const lengthSquared = dx * dx + dy * dy;
    if (!lengthSquared) return true;
    const t = clamp(-(x * dx + y * dy) / lengthSquared, 0, 1);
    return (x + dx * t) ** 2 + (y + dy * t) ** 2 >= 1;
}

// 직선으로 갈 수 없으면 걷는 칸을 너비 우선 탐색하고 직선으로 이어지는 구간을 합친다.
export function pathTo(from, to) {
    if (!walkable(to.x, to.y)) return [];
    if (clearPath(from, to)) return [to];
    const via = new Int32Array(COLS * ROWS).fill(-1);
    const queue = [cellAt(from.x, from.y)];
    const start = queue[0];
    via[start] = start;
    let end = null;
    for (let i = 0; i < queue.length; i++) {
        const index = queue[i];
        const point = index === start ? from : center(index);
        if (Math.hypot(point.x - to.x, point.y - to.y) <= CELL * 2 && clearPath(point, to)) {
            end = index;
            break;
        }
        for (const next of [index - 1, index + 1, index - COLS, index + COLS]) {
            if (via[next] !== -1) continue;
            const cell = center(next);
            if (!clearPath(point, cell)) continue;
            queue.push(next);
            via[next] = index;
        }
    }
    if (end === null) return [];
    const chain = [to];
    while (end !== start) {
        chain.push(center(end));
        end = via[end];
    }
    const path = [];
    let point = from;
    for (let i = chain.length - 1; i >= 0; i--) {
        while (i > 0 && clearPath(point, chain[i - 1])) i--;
        point = chain[i];
        path.push(point);
    }
    return path;
}

export const movementCodes = new Set([
    'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'
]);

// 한 프레임 안에서도 짧게 나눠 이동해 경계를 건너뛰지 않고 벽을 따라 미끄러진다.
export function advance(player, keys, route, distance, canWalk = walkable) {
    const dx = Number(keys.has('KeyD') || keys.has('ArrowRight')) - Number(keys.has('KeyA') || keys.has('ArrowLeft'));
    const dy = Number(keys.has('KeyS') || keys.has('ArrowDown')) - Number(keys.has('KeyW') || keys.has('ArrowUp'));
    const length = Math.hypot(dx, dy);
    if (keys.size) route.length = 0;
    if (length) {
        while (distance > 0) {
            const step = Math.min(distance, 2);
            const x = player.x + dx / length * step;
            const y = player.y + dy / length * step;
            if (canWalk(x, player.y)) player.x = x;
            if (canWalk(player.x, y)) player.y = y;
            distance -= step;
        }
    } else {
        while (distance > 0 && route.length) {
            const target = route[0];
            const length = Math.hypot(target.x - player.x, target.y - player.y);
            if (length <= distance) {
                Object.assign(player, route.shift());
                distance -= length;
            } else {
                player.x += (target.x - player.x) * distance / length;
                player.y += (target.y - player.y) * distance / length;
                break;
            }
        }
    }
}

export function mapPoint(rect, clientX, clientY) {
    return { x: (clientX - rect.left) * WIDTH / rect.width, y: (clientY - rect.top) * HEIGHT / rect.height };
}

export function spawn(width, height) {
    const narrow = width / height <= 1.2;
    const x = width <= 570 ? 0.343 : narrow ? 0.33 : 0.37;
    const y = height <= 410 ? 0.9 : height <= 580 ? 0.87 : width <= 570 ? 0.8 : narrow ? 0.81 : 0.805;
    return { x: WIDTH * x, y: HEIGHT * y };
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// 처음에는 현관을 시안의 위치에 두고, 감자가 가장자리에 가까워질 때만 배경을 옮긴다.
export function camera(player, width, height, worldWidth, worldHeight) {
    const x = player.x * worldWidth / WIDTH;
    const y = player.y * worldHeight / HEIGHT;
    const origin = (width <= 570 ? 0.5 : 0.333) * width - 0.333 * worldWidth;
    const margin = Math.min(width * 0.28, 140);
    return {
        left: clamp(clamp(origin, margin - x, width - margin - x), width - worldWidth, 0),
        top: clamp(Math.min((height - worldHeight) / 2, height - 12 - y), height - worldHeight, 0)
    };
}
