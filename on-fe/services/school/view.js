import { defaultPlan } from './plan.js';

const colors = { 1: 'yellow', 2: 'red', 3: 'blue' };
const rows = { down: 0, left: 1, up: 2, right: 3 };
const ink = '#183f35';
const gold = '#ffdc61';
const cream = '#fffdf4';
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

export function camera(hero, width, height, zoom, overview, plan = defaultPlan) {
    const { width: W, height: H } = plan;
    const fit = Math.min((width - 16) / W, (height - 120) / H);
    const scale = overview ? fit : Math.max(height / H, width / W, Math.max(
        height / H, width / 1930, Math.min(0.58, width / 685)
    ) * zoom);
    const rx = width / (2 * scale);
    const ry = height / (2 * scale);
    const x = overview ? W / 2 : clamp(hero.x, rx, W - rx);
    const y = overview ? H / 2 : clamp(hero.y - 48, ry, H - ry);
    return { scale, left: width / 2 - x * scale, top: height / 2 - y * scale };
}

export function floorPoint(view, x, y) {
    return { x: (x - view.left) / view.scale, y: (y - view.top) / view.scale };
}

// 모든 캐릭터는 서버·권위 좌표 그대로 그린다. 화면에서만 다른 캐릭터를 옆으로 밀지 않는다.
export function orderPeople(people) {
    return [...people].sort((a, b) => (a.y - b.y) || (a.me ? 1 : b.me ? -1 : 0));
}

function drawPerson(ctx, assets, person, scale, now, reduced) {
    const { x, y, me, avatar, nickname, direction, isMoving, jumpStart, grace } = person;
    const t = jumpStart == null ? 0 : clamp((now - jumpStart) / 480, 0, 1);
    const lift = 4 * t * (1 - t);
    const w = 56, h = w * 344 / 304;
    // 착석 시 y는 가구 윗선이다. 등받이는 허리까지, 상판은 발만 가린다.
    const visibleHeight = person.seat ? h - (direction === 'up' ? 16 : 12) : h;
    const moving = isMoving && !reduced;
    const frame = lift && !reduced ? 1 : moving ? [1, 0, 2, 0][Math.floor(now / 90) % 4] : 0;
    const sprite = assets[colors[avatar] || 'yellow'];
    const top = y + (person.seat ? 0 : 3) - visibleHeight - lift * (reduced ? 14 : 48) - (moving ? Math.abs(Math.sin(now / 57)) * 3 : 0);
    ctx.save();
    if (grace && !me) ctx.globalAlpha = 0.55;
    if (!person.seat) {
        ctx.fillStyle = '#38241455';
        ctx.beginPath();
        ctx.ellipse(x, y, w * (0.36 - lift * 0.13), 6, 0, 0, 2 * Math.PI);
        ctx.fill();
    }
    ctx.drawImage(sprite, frame * 304, rows[direction] * 344, 304, 344 * visibleHeight / h,
        x - w / 2, top, w, visibleHeight);
    ctx.save();
    ctx.translate(x, top - 7 / scale);
    ctx.scale(1 / scale, 1 / scale);
    ctx.font = 'bold 13px Pretendard, sans-serif';
    ctx.textAlign = 'center';
    const label = nickname || '감자';
    const width = Math.min(112, ctx.measureText(label).width) + 14;
    ctx.fillStyle = me ? gold : ink;
    ctx.beginPath();
    ctx.roundRect(-width / 2, -24, width, 22, 7);
    ctx.fill();
    if (me) {
        ctx.beginPath();
        ctx.moveTo(-5, -3);
        ctx.lineTo(0, 2);
        ctx.lineTo(5, -3);
        ctx.fill();
    }
    if (person.seat) {
        ctx.fillStyle = ink;
        ctx.fillRect(-11, -4, 22, 4);
        ctx.fillStyle = person.seat === 'FOCUS' ? gold : '#dbecde';
        ctx.fillRect(-10, -3, 20, 2);
    }
    ctx.fillStyle = me ? ink : cream;
    ctx.fillText(label, 0, -8.5, 112);
    ctx.restore();
    ctx.restore();
}

function drawRoute(ctx, hero, path, scale) {
    ctx.save();
    ctx.strokeStyle = '#fffbdf';
    ctx.lineWidth = 3 / scale;
    ctx.setLineDash([3 / scale, 8 / scale]);
    ctx.beginPath();
    ctx.moveTo(hero.x, hero.y);
    for (const p of path) ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ctx.setLineDash([]);
    const aim = path.at(-1);
    ctx.strokeStyle = gold;
    ctx.beginPath();
    ctx.ellipse(aim.x, aim.y, 12 / scale, 7 / scale, 0, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.restore();
}

export function paint(ctx, background, assets, view, dpr, people, path, overview, now, reduced, seats = [], selected, plan = defaultPlan) {
    const { desks, wallX: WALL, width: WIDTH } = plan;
    const { scale, left, top } = view;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = ink;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * left, dpr * top);
    ctx.drawImage(background, 0, 0);
    if (!overview) {
        const taken = new Map(seats.map(seat => [seat.seatId, seat.state]));
        for (const desk of desks) {
            const state = taken.get(desk.id);
            if (state === 'HELD') {
                ctx.fillStyle = '#fff2c4';
                ctx.strokeStyle = ink;
                ctx.lineWidth = 1.5;
                ctx.strokeRect(desk.x + 6, desk.y - 7, 5, 5);
                ctx.beginPath();
                ctx.roundRect(desk.x - 7, desk.y - 10, 14, 12, 3);
                ctx.fill();
                ctx.stroke();
                continue;
            }
            if (state) continue;
            ctx.fillStyle = desk.id === selected ? gold : '#edf4d0';
            ctx.strokeStyle = ink;
            ctx.lineWidth = desk.id === selected ? 2 : 1;
            ctx.beginPath();
            ctx.arc(desk.x, desk.y, desk.id === selected ? 9 : 5, 0, 2 * Math.PI);
            ctx.fill();
            ctx.stroke();
        }
    }
    if (path.length) drawRoute(ctx, people[0], path, scale);
    if (overview) {
        ctx.fillStyle = cream;
        ctx.textAlign = 'center';
        ctx.font = 'bold ' + 14 / scale + 'px Pretendard, sans-serif';
        ctx.fillText('휴게실', WALL / 2, -10 / scale);
        ctx.fillText('자습실', WALL + (WIDTH - WALL) / 2, -10 / scale);
        for (const person of [...people].reverse()) {
            ctx.save();
            if (person.grace && !person.me) ctx.globalAlpha = 0.55;
            ctx.beginPath();
            ctx.arc(person.x, person.y, (person.me ? 6 : 4) / scale, 0, Math.PI * 2);
            ctx.strokeStyle = ink;
            ctx.lineWidth = 2 / scale;
            ctx.fillStyle = person.me ? gold : cream;
            ctx.fill();
            ctx.stroke();
            ctx.restore();
        }
    } else {
        const visible = orderPeople(people);
        for (const person of visible) drawPerson(ctx, assets, person, scale, now, reduced);
    }
}
