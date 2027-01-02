import { seated } from './study.js';

// 발 기준 소형 타원 충돌 영역 (FE·BE 공통 계약 시작값)
export const COLLISION_DX = 36;
export const COLLISION_DY = 20;

const CELL = 8;
const EPS = 1e-6;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

export function ellipseDistSq(a, b, dx = COLLISION_DX, dy = COLLISION_DY) {
    const nx = (a.x - b.x) / dx;
    const ny = (a.y - b.y) / dy;
    return nx * nx + ny * ny;
}

export function overlapsActor(a, b, dx = COLLISION_DX, dy = COLLISION_DY) {
    return ellipseDistSq(a, b, dx, dy) < 1 - EPS;
}

// 서버가 확인한 일시 단절 유예 상태인지 판별한다(누락 시 false).
export function isGracePlayer(player) {
    return player?.grace === true;
}

// 착석자(FOCUS/PAUSED)와 서버 확인 유예 참가자, 본인은 바닥 통행 장애물에서 제외한다.
export function collectSolidBlockers(players, selfId, seats = []) {
    const seatedIds = new Set();
    for (const seat of seats) {
        if (seat?.userId && seated(seat.state)) seatedIds.add(seat.userId);
    }
    const blockers = [];
    const list = players instanceof Map ? players.values() : players;
    for (const player of list) {
        if (!player?.userId || player.userId === selfId) continue;
        if (seatedIds.has(player.userId)) continue;
        if (isGracePlayer(player)) continue;
        if (!Number.isFinite(player.x) || !Number.isFinite(player.y)) continue;
        blockers.push({ userId: player.userId, x: player.x, y: player.y });
    }
    return blockers;
}

// 기존에 겹치지 않았던 상대에게는 새로 진입할 수 없고,
// 이미 겹쳐 있던 상대(동시 스폰·기립·재접속)에게서는 거리가 늘어나는 이동만 허용한다.
export function canStepTo(from, to, blockers, walkable, dx = COLLISION_DX, dy = COLLISION_DY) {
    if (!walkable(to.x, to.y)) return false;
    for (const blocker of blockers) {
        const nextDist = ellipseDistSq(to, blocker, dx, dy);
        if (nextDist >= 1 - EPS) continue;
        const currDist = ellipseDistSq(from, blocker, dx, dy);
        if (currDist >= 1 - EPS) return false;
        if (nextDist <= currDist + 1e-9) return false;
    }
    return true;
}

// 선분 a->b가 어떤 장애물 타원도 새로 침범하지 않는지 검사한다.
// a가 이미 특정 장애물과 겹쳐 있으면 그 장애물에서 멀어지는 방향의 선분만 허용한다.
export function segmentClearOfBlockers(a, b, blockers, dx = COLLISION_DX, dy = COLLISION_DY) {
    const ux = (b.x - a.x) / dx;
    const uy = (b.y - a.y) / dy;
    const lenSq = ux * ux + uy * uy;
    for (const blocker of blockers) {
        const ax = (a.x - blocker.x) / dx;
        const ay = (a.y - blocker.y) / dy;
        const startDist = ax * ax + ay * ay;
        if (!lenSq) {
            if (startDist < 1 - EPS) return false;
            continue;
        }
        const dot = ax * ux + ay * uy;
        const t = clamp(-dot / lenSq, 0, 1);
        const cx = ax + ux * t;
        const cy = ay + uy * t;
        const minDist = cx * cx + cy * cy;
        if (minDist >= 1 - EPS) continue;
        if (startDist >= 1 - EPS) return false;
        // 이미 겹쳐 있던 경우에도 첫 스텝부터 거리가 줄지 않고 실제로 멀어지는 선분만 허용한다.
        if (startDist > EPS && dot < 0) return false;
        const endDist = (ax + ux) ** 2 + (ay + uy) ** 2;
        if (endDist <= startDist + EPS) return false;
    }
    return true;
}

// 키보드 이동: 한 프레임 안에서도 짧게 나눠 벽·정지 캐릭터를 통과하지 않고 미끄러진다.
// 기존 겹침에서는 더 멀어지는 이동을 허용하며, 막히면 제자리에 정지한다.
export function advanceWithCollision(player, keys, route, distance, walkable, blockers = [], dx = COLLISION_DX, dy = COLLISION_DY) {
    const kx = Number(keys.has('KeyD') || keys.has('ArrowRight')) - Number(keys.has('KeyA') || keys.has('ArrowLeft'));
    const ky = Number(keys.has('KeyS') || keys.has('ArrowDown')) - Number(keys.has('KeyW') || keys.has('ArrowUp'));
    const klen = Math.hypot(kx, ky);
    if (keys.size) route.length = 0;

    if (klen) {
        const nx = kx / klen;
        const ny = ky / klen;
        let blocked = false;
        while (distance > 0) {
            const step = Math.min(distance, 2);
            const prevX = player.x;
            const prevY = player.y;
            const tx = prevX + nx * step;
            const ty = prevY + ny * step;
            let moved = false;
            if (kx && ky && canStepTo(player, { x: tx, y: ty }, blockers, walkable, dx, dy)) {
                player.x = tx;
                player.y = ty;
                moved = true;
            } else {
                if (kx && canStepTo(player, { x: tx, y: player.y }, blockers, walkable, dx, dy)) {
                    player.x = tx;
                    moved = true;
                }
                if (ky && canStepTo(player, { x: player.x, y: ty }, blockers, walkable, dx, dy)) {
                    player.y = ty;
                    moved = true;
                }
            }
            if (!moved) {
                blocked = true;
                break;
            }
            distance -= step;
        }
        return { blocked, intendedX: kx, intendedY: ky };
    }

    let blocked = false;
    while (distance > 0 && route.length) {
        const target = route[0];
        const rx = target.x - player.x;
        const ry = target.y - player.y;
        const rlen = Math.hypot(rx, ry);
        if (rlen <= EPS) {
            route.shift();
            continue;
        }
        const chunk = Math.min(distance, rlen);
        const nx = rx / rlen;
        const ny = ry / rlen;
        let remaining = chunk;
        while (remaining > EPS) {
            const step = Math.min(remaining, 2);
            const next = step >= remaining && chunk === rlen
                ? { x: target.x, y: target.y }
                : { x: player.x + nx * step, y: player.y + ny * step };
            if (!canStepTo(player, next, blockers, walkable, dx, dy)) {
                blocked = true;
                break;
            }
            player.x = next.x;
            player.y = next.y;
            remaining -= step;
        }
        if (blocked) break;
        if (chunk === rlen) route.shift();
        distance -= chunk;
    }
    return { blocked, intendedX: 0, intendedY: 0 };
}

function findDirectEscape(plan, from, target, blockers, dx, dy) {
    const dirs = [
        [1, 0], [-1, 0], [0, 1], [0, -1],
        [1, 1], [1, -1], [-1, 1], [-1, -1]
    ];
    for (const b of blockers) {
        if (!overlapsActor(from, b, dx, dy)) continue;
        const ox = from.x - b.x;
        const oy = from.y - b.y;
        const len = Math.hypot(ox, oy);
        if (len > EPS) dirs.push([ox / len, oy / len]);
    }
    const maxDist = Math.max(dx, dy) * 2 + CELL;
    let bestClear = null;
    let bestClearScore = Infinity;
    let bestPartial = null;
    let bestPartialDist = -Infinity;

    for (const [rx, ry] of dirs) {
        const len = Math.hypot(rx, ry);
        const ux = rx / len;
        const uy = ry / len;
        let lastValid = null;
        for (let step = 4; step <= maxDist; step += 4) {
            const pt = { x: from.x + ux * step, y: from.y + uy * step };
            if (!plan.walkable(pt.x, pt.y)
                || !plan.clear(from, pt)
                || !segmentClearOfBlockers(from, pt, blockers, dx, dy)) {
                break;
            }
            lastValid = pt;
            if (!blockers.some(b => overlapsActor(pt, b, dx, dy))) {
                const score = (pt.x - target.x) ** 2 + (pt.y - target.y) ** 2;
                if (score < bestClearScore) {
                    bestClear = pt;
                    bestClearScore = score;
                }
                break;
            }
        }
        if (lastValid && !bestClear) {
            const minD = Math.min(...blockers.map(b => ellipseDistSq(lastValid, b, dx, dy)));
            if (minD > bestPartialDist) {
                bestPartial = lastValid;
                bestPartialDist = minD;
            }
        }
    }
    return { clear: bestClear, partial: bestPartial };
}

// 정적 맵 장애물과 현재 서 있는 다른 캐릭터를 함께 회피하는 경로를 계산한다.
// 목표 지점이 다른 캐릭터로 막혀 있으면 닿을 수 있는 가장 가까운 비겹침 바닥까지 안내한다.
export function planPathWithBlockers(plan, from, target, blockers = [], dx = COLLISION_DX, dy = COLLISION_DY, allowEscapeFallback = true) {
    if (!plan.walkable(from.x, from.y)) return [];
    if (!blockers.length) return plan.pathTo(from, target);

    const targetWalkable = plan.walkable(target.x, target.y);
    const targetBlocked = blockers.some(b => overlapsActor(target, b, dx, dy));
    if (targetWalkable && !targetBlocked
        && plan.clear(from, target)
        && segmentClearOfBlockers(from, target, blockers, dx, dy)) {
        return [target];
    }

    const cols = Math.floor(plan.width / CELL);
    const rows = Math.floor(plan.height / CELL);
    const index = (x, y) => Math.floor(y / CELL) * cols + Math.floor(x / CELL);
    const center = n => ({ x: (n % cols + 0.5) * CELL, y: (Math.floor(n / cols) + 0.5) * CELL });

    // 출발 시 겹침 탈출을 포함해 실제 2px 스텝 이동(canStepTo)이 통과할 수 있는 선분만 허용한다.
    const stepPassable = (curr, next) =>
        plan.walkable(next.x, next.y)
        && plan.clear(curr, next)
        && segmentClearOfBlockers(curr, next, blockers, dx, dy);

    const start = index(from.x, from.y);
    const goal = targetWalkable && !targetBlocked ? index(target.x, target.y) : -1;
    const via = new Int32Array(cols * rows).fill(-1);
    const queue = [start];
    via[start] = start;

    const startOverlapsAny = blockers.some(b => overlapsActor(from, b, dx, dy));
    let best = start;
    let bestScore = startOverlapsAny ? Infinity : (from.x - target.x) ** 2 + (from.y - target.y) ** 2;
    let bestEscaping = start;
    let bestEscapingScore = Infinity;

    for (let i = 0; i < queue.length; i++) {
        const n = queue[i];
        const p = n === start ? from : center(n);
        const overlapsAny = n === start ? startOverlapsAny : blockers.some(b => overlapsActor(p, b, dx, dy));
        if (n !== start) {
            const distSq = (p.x - target.x) ** 2 + (p.y - target.y) ** 2;
            if (!overlapsAny && distSq < bestScore) {
                best = n;
                bestScore = distSq;
            } else if (overlapsAny && distSq < bestEscapingScore) {
                bestEscaping = n;
                bestEscapingScore = distSq;
            }
        }
        if (n === goal) {
            best = goal;
            break;
        }
        const r = Math.floor(n / cols);
        const c = n % cols;
        const neighbors = [];
        if (c > 0) neighbors.push(n - 1);
        if (c + 1 < cols) neighbors.push(n + 1);
        if (r > 0) neighbors.push(n - cols);
        if (r + 1 < rows) neighbors.push(n + cols);
        if (overlapsAny) {
            if (c > 0 && r > 0) neighbors.push(n - cols - 1);
            if (c + 1 < cols && r > 0) neighbors.push(n - cols + 1);
            if (c > 0 && r + 1 < rows) neighbors.push(n + cols - 1);
            if (c + 1 < cols && r + 1 < rows) neighbors.push(n + cols + 1);
        }
        for (const next of neighbors) {
            if (via[next] !== -1) continue;
            const np = center(next);
            if (!stepPassable(p, np)) continue;
            via[next] = n;
            queue.push(next);
        }
    }

    if (best === start && startOverlapsAny && allowEscapeFallback) {
        const { clear, partial } = findDirectEscape(plan, from, target, blockers, dx, dy);
        if (clear) {
            const rest = planPathWithBlockers(plan, clear, target, blockers, dx, dy, false);
            return rest.length ? [clear, ...rest] : [clear];
        }
        if (partial && bestEscaping === start) return [partial];
    }

    const chosen = best !== start ? best : (startOverlapsAny && bestEscaping !== start ? bestEscaping : start);
    if (chosen === start) return [];

    const chain = [];
    if (chosen === goal && !targetBlocked
        && plan.clear(center(chosen), target)
        && segmentClearOfBlockers(center(chosen), target, blockers, dx, dy)) {
        chain.push(target);
    }
    for (let n = chosen; n !== start; n = via[n]) chain.push(center(n));

    const route = [];
    let point = from;
    while (chain.length) {
        let next = chain.pop();
        while (chain.length
            && plan.clear(point, chain.at(-1))
            && segmentClearOfBlockers(point, chain.at(-1), blockers, dx, dy)) {
            next = chain.pop();
        }
        route.push(next);
        point = next;
    }
    return route;
}
