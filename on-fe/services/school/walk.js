import { movementCodes } from '../plaza/movement.js';
import { clickedSeat, nearestSeat, seated, withinSeat } from './study.js';
import { defaultPlan, passageTarget } from './plan.js';
import { camera, floorPoint, paint } from './view.js';
import { makeBackdrop } from './art.js';
import {
    advanceWithCollision,
    collectSolidBlockers,
    isGracePlayer,
    planPathWithBlockers
} from './collision.js';

const CORRECTION_MS = 85;
const REROUTE_COOLDOWN_MS = 250;
const MAX_REROUTES = 3;

export function mountSchool(canvas, positions, assets, name, onChange, study, plan = defaultPlan) {
    const { desks, loungeSpawn: LOUNGE, studySpawn: STUDY, wallX: WALL, width: WIDTH, height: HEIGHT, walkable, sitRange } = plan;
    const hero = { ...positions.players.get(positions.userId), me: true, isMoving: false, jumping: false };
    if (!walkable(hero.x, hero.y)) throw new Error('복원된 위치를 확인할 수 없어요.');
    const background = makeBackdrop(assets, name, plan);
    const ctx = canvas.getContext('2d');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const keys = new Set();
    const others = new Map();
    let path = [];
    let pathGoal = null;
    let reroutes = 0;
    let lastReroute = -Infinity;
    let correction = null;
    let frame, view, width, height, dpr;
    let previous = performance.now();
    let zoom = 1;
    let overview = false;
    let dirty = true;
    let lounge = hero.x < WALL;

    const currentBlockers = () => collectSolidBlockers(
        positions.players,
        hero.userId,
        study.snapshot().public?.seats ?? []
    );

    const visualHero = now => {
        if (!correction) return hero;
        const t = reduced.matches ? 1 : Math.min(1, (now - correction.start) / CORRECTION_MS);
        const x = correction.fromX + (hero.x - correction.fromX) * t;
        const y = correction.fromY + (hero.y - correction.fromY) * t;
        if (t >= 1) correction = null;
        return { ...hero, x, y };
    };

    const unsubscribeCollision = positions.onCollision?.(ack => {
        if (!Number.isFinite(ack?.x) || !Number.isFinite(ack?.y) || !walkable(ack.x, ack.y)) return;
        const now = performance.now();
        const drawn = visualHero(now);
        const dist = Math.hypot(drawn.x - ack.x, drawn.y - ack.y);
        hero.x = ack.x;
        hero.y = ack.y;
        path = [];
        pathGoal = null;
        reroutes = 0;
        if (!keys.size) {
            hero.isMoving = false;
            if (!locked()) positions.move(hero, now);
        }
        if (lounge !== (hero.x < WALL)) {
            lounge = !lounge;
            status();
        }
        correction = !reduced.matches && dist > 0.5 && dist <= 160
            ? { fromX: drawn.x, fromY: drawn.y, start: now }
            : null;
        dirty = true;
    });

    let lastStudy;
    let selected = null;
    let nearby = null;
    const nextSeat = () => {
        if (selected) {
            const seat = desks[selected - 1];
            return seat && withinSeat(hero, seat, sitRange) && available(seat.id) ? seat : null;
        }
        return nearestSeat(hero, sitRange, available, desks);
    };
    const available = id => {
        const { me, public: roomStudy } = study.snapshot();
        return (me?.state !== 'HELD' || id === me.seatId)
            && !roomStudy?.seats.some(seat => seat.seatId === id && seat.userId !== positions.userId);
    };
    const locked = () => {
        const { me, pending, needsSync } = study.snapshot();
        return seated(me?.state) || pending === 'SIT' || needsSync;
    };
    const status = () => onChange({ lounge, overview, zoom, selected, nearby, locked: locked() });
    const sit = () => {
        const seat = nextSeat();
        if (!seat || !withinSeat(hero, seat, sitRange) || locked()) return;
        stop();
        // 같은 소켓에서 마지막 위치를 착석 요청보다 먼저 보낸다.
        positions.move(hero);
        void study.send('SIT', { seatId: seat.id }).catch(() => {});
    };
    const resize = () => {
        width = canvas.clientWidth;
        height = canvas.clientHeight;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        dirty = true;
    };

    // 보간 좌표는 그림에만 사용한다. 서버가 보내 온 좌표와 순번은 원본 그대로 유지한다.
    function interpolate(now) {
        for (const id of others.keys()) {
            if (!positions.players.has(id)) {
                others.delete(id);
                dirty = true;
            }
        }
        for (const [id, target] of positions.players) {
            if (id === hero.userId) continue;
            let actor = others.get(id);
            if (target !== actor?.target) {
                actor = {
                    ...target, target, start: now,
                    fromX: actor?.x ?? target.x, fromY: actor?.y ?? target.y,
                    jumpStart: target.jumping ? actor?.jumpStart ?? now : null,
                    settled: false
                };
                others.set(id, actor);
            }
            if (actor.settled && !actor.jumping && !actor.isMoving) continue;
            const t = reduced.matches ? 1 : Math.min(1, (now - actor.start) / 95);
            actor.x = actor.fromX + (target.x - actor.fromX) * t;
            actor.y = actor.fromY + (target.y - actor.fromY) * t;
            actor.settled = t === 1;
            dirty = true;
        }
    }

    function tick(now) {
        const dt = Math.max(0, Math.min(50, now - previous)) / 1000;
        previous = now;
        const currentStudy = study.snapshot();
        if (currentStudy !== lastStudy) {
            lastStudy = currentStudy;
            if (locked()) stop();
            status();
            dirty = true;
        }
        const { x, y, direction: prevDirection, isMoving, jumping } = hero;
        if (jumping && now - hero.jumpStart >= 480) {
            hero.jumping = false;
            hero.jumpStart = null;
        }
        const seats = currentStudy.public?.seats ?? [];
        if (!locked() && (path.length || keys.size)) {
            const blockers = collectSolidBlockers(positions.players, hero.userId, seats);
            const step = advanceWithCollision(hero, keys, path, dt * 258, walkable, blockers);
            if (step.blocked && !keys.size && path.length) {
                if (pathGoal && reroutes < MAX_REROUTES && now - lastReroute >= REROUTE_COOLDOWN_MS) {
                    lastReroute = now;
                    reroutes++;
                    const rerouted = planPathWithBlockers(plan, hero, pathGoal, blockers);
                    if (rerouted.length) {
                        path = rerouted;
                    } else {
                        path = [];
                        pathGoal = null;
                    }
                } else {
                    path = [];
                    pathGoal = null;
                }
                dirty = true;
            }
            if (!path.length && !keys.size) pathGoal = null;
            if (keys.size && hero.x === x && hero.y === y && (step.intendedX || step.intendedY)) {
                hero.direction = Math.abs(step.intendedX) > Math.abs(step.intendedY)
                    ? (step.intendedX > 0 ? 'right' : 'left')
                    : (step.intendedY > 0 ? 'down' : 'up');
            }
        }
        const dx = hero.x - x, dy = hero.y - y;
        if (dx || dy) {
            hero.direction = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
            if (lounge !== (hero.x < WALL)) {
                lounge = !lounge;
                status();
            }
        }
        const turned = hero.direction !== prevDirection;
        hero.isMoving = Boolean((dx || dy) && (keys.size || path.length));
        if (dx || dy || turned || isMoving || jumping !== hero.jumping) positions.move(hero, now);
        const target = !lounge && !locked() && nextSeat();
        if ((target?.id ?? null) !== nearby) {
            nearby = target?.id ?? null;
            status();
        }
        interpolate(now);
        const smoothing = correction !== null;
        if (dirty || smoothing || dx || dy || turned || isMoving || jumping) {
            const occupied = new Map(seats.filter(seat => seat.userId !== hero.userId).map(seat => [seat.userId, seat]));
            occupied.set(hero.userId, currentStudy.me);
            const drawnHero = visualHero(now);
            const actors = [drawnHero, ...others.values()].map(actor => {
                const seat = occupied.get(actor.userId);
                const desk = desks[seat?.seatId - 1];
                const grace = isGracePlayer(actor);
                if (!desk || !seated(seat.state)) return { ...actor, grace };
                return { ...actor, grace, x: desk.x, y: desk.coverY,
                    direction: desk.facing, isMoving: false, jumpStart: null, seat: seat.state };
            });
            view = camera(actors[0], width, height, zoom, overview, plan);
            paint(ctx, background, assets, view, dpr, actors, path, overview, now, reduced.matches,
                seats, selected ?? nearby, plan);
            dirty = correction !== null;
        }
        frame = requestAnimationFrame(tick);
    }

    const stop = () => {
        keys.clear();
        path = [];
        pathGoal = null;
        reroutes = 0;
        if (hero.isMoving || hero.jumping) {
            hero.isMoving = hero.jumping = false;
            hero.jumpStart = null;
            positions.move(hero);
        }
        dirty = true;
    };
    const focus = () => canvas.focus({ preventScroll: true });
    const go = (target, seatId = null) => {
        if (locked()) return;
        selected = seatId;
        focus();
        keys.clear();
        pathGoal = { x: target.x, y: target.y };
        reroutes = 0;
        lastReroute = -Infinity;
        path = planPathWithBlockers(plan, hero, pathGoal, currentBlockers());
        if (!path.length) pathGoal = null;
        overview = false;
        dirty = true;
        status();
    };
    const tap = event => {
        if (!view) return;
        const rect = canvas.getBoundingClientRect();
        const point = floorPoint(view, event.clientX - rect.left, event.clientY - rect.top);
        if (point.x < 0 || point.y < 0 || point.x >= WIDTH || point.y >= HEIGHT) return;
        const seat = !overview && clickedSeat(point, plan);
        if (seat) {
            selected = seat.id;
            dirty = true;
            status();
            if (!available(seat.id) || locked()) return;
            if (withinSeat(hero, seat, sitRange) && !hero.isMoving) sit();
            else go(seat, seat.id);
        } else go(passageTarget(plan, point) ?? point);
    };
    const jump = () => {
        focus();
        if (hero.jumping || overview || locked()) return;
        hero.jumpStart = performance.now();
        hero.jumping = true;
        positions.move(hero);
        dirty = true;
    };
    const toggleMap = () => {
        focus();
        stop();
        overview = !overview;
        status();
    };
    const keyDown = event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
        if (event.isComposing || event.target.closest?.('input, textarea, select, [contenteditable], [data-study-panel], dialog, [role="dialog"]')) return;
        const code = event.code;
        if (code === 'KeyM' || (code === 'Escape' && overview)) {
            if (!event.repeat) toggleMap();
        } else if (!overview && code === 'KeyE' && !locked() && !event.target.closest?.('a,button')) {
            event.preventDefault();
            if (!event.repeat) sit();
        } else if (!overview && code === 'Space' && !event.target.closest?.('a,button')) {
            event.preventDefault();
            if (!event.repeat) jump();
        } else if (!overview && !locked() && movementCodes.has(code)) {
            event.preventDefault();
            if (event.repeat) return;
            focus();
            keys.add(code);
            selected = null;
            status();
            path = [];
            pathGoal = null;
            reroutes = 0;
            dirty = true;
        }
    };
    const keyUp = event => {
        if (keys.delete(event.code) && !keys.size && hero.isMoving) {
            hero.isMoving = false;
            positions.move(hero);
            dirty = true;
        }
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    status();
    canvas.addEventListener('click', tap);
    window.addEventListener('keydown', keyDown);
    window.addEventListener('keyup', keyUp);
    window.addEventListener('blur', stop);
    document.addEventListener('visibilitychange', stop);
    tick(previous);
    return {
        jump, toggleMap, sit,
        approach: id => { if (desks[id - 1]) go(desks[id - 1], id); },
        cross: () => go(lounge ? STUDY : LOUNGE),
        scale(delta) {
            focus();
            zoom = Math.min(2, Math.max(1, zoom + delta));
            dirty = true;
            status();
        },
        destroy() {
            unsubscribeCollision?.();
            cancelAnimationFrame(frame);
            observer.disconnect();
            canvas.removeEventListener('click', tap);
            window.removeEventListener('keydown', keyDown);
            window.removeEventListener('keyup', keyUp);
            window.removeEventListener('blur', stop);
            document.removeEventListener('visibilitychange', stop);
        }
    };
}
