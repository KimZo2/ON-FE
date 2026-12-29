import { WIDTH as W, HEIGHT as H, WALL as roomW, classroom, lounge, furniture, cushions } from './plan.js';
const studyW = classroom.w;
export async function loadArt() {
    const assets = {};
    const files = ['public-study', 'hall', 'desks', 'tables', 'tv', 'garden'];
    const colors = ['yellow', 'red', 'blue'];
    await Promise.all([...files, ...colors].map(async (key) => {
        const image = new Image();
        image.src = colors.includes(key) ? '/plaza/walk-' + key + '.webp' : '/school/' + key + '.webp';
        await image.decode();
        assets[key] = image;
    }));
    return assets;
}
// 학교 산책 시안의 원본 크기에 맞춰 가구와 출입구를 배치하고 정적인 배경은 한 번만 그린다.
export function makeBackdrop(assets, roomName) {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    function oval(x, y, w, h, color) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.ellipse(x, y, w, h, 0, 0, Math.PI * 2);
        ctx.fill();
    }
    function schoolExterior(g) {
        const garden = assets.garden, u = garden.width / 2172, v = garden.height / 724;
        const patch = (sx, sy, sw, sh, x, y, w, h) => g.drawImage(garden, sx * u, sy * v, sw * u, sh * v, x, y, w, h);
        const depth = Math.max(lounge.top, classroom.top);
        g.save();
        g.beginPath();
        const rooms = [[0, lounge], [roomW, classroom]];
        for (const [x, room] of rooms) {
            g.rect(x, 0, room.w, room.top);
            g.rect(x, room.bottom, room.w, H - room.bottom);
        }
        g.clip();
        const turf = [[416, 228, 512, 276], [1250, 238, 532, 269], [438, 210, 462, 292], [1320, 232, 452, 274]];
        for (let x = 0, i = 0; x < W; i++) {
            const a = turf[i % turf.length], b = turf[(i + 1) % turf.length], w = Math.round(a[2] * .57);
            patch(...a, x, 0, w, depth);
            patch(...b, x, H - depth, w, depth);
            x += w;
        }
        patch(0, 0, 430, 269, 0, 0, 129, 81);
        patch(422, 492, 318, 232, 285, H - 72, 99, 72);
        patch(1832, 0, 340, 168, W - 102, 0, 102, 50);
        const fill = (x, y, w, h, col) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
        for (const [x, room] of rooms) {
            const { w, top, bottom } = room;
            const center = x + Math.round(w * (x === 0 ? .497 : .5));
            const half = Math.round(w * (x === 0 ? .06 : .08));
            const pathHalf = Math.min(half, 78);
            patch(944, 240, 284, top * 2, center - pathHalf, bottom, 2 * pathHalf, top);
            fill(x, top - 16, w, 16, '#334b3340');
            fill(x, bottom, w, 23, '#24371e44');
            fill(x, top - 9, w, 9, '#503d32');
            fill(x, top - 7, w, 6, '#c7b49b');
            fill(x, top - 7, w, 2, '#efe1c7');
            fill(x, bottom, w, 12, '#49382d');
            fill(x, bottom, w, 9, '#a18a74');
            fill(x, bottom, w, 3, '#c3ac91');
            for (let i = x + 36; i < x + w; i += 72) {
                fill(i, top - 7, 2, 6, '#8d7965');
                fill(i, bottom, 2, 9, '#74604e');
            }
            fill(center - half - 3, bottom, 2 * half + 6, 14, '#685544');
            fill(center - half, bottom, 2 * half, 11, '#baa38b');
            fill(center - half, bottom, 2 * half, 7, '#ecddc4');
        }
        const rise = lounge.top - classroom.top;
        for (const y of [classroom.top - 9, lounge.bottom + 12]) {
            fill(roomW - 16, y, 16, rise, '#34452e36');
            fill(roomW - 9, y, 9, rise, '#503d32');
            fill(roomW - 7, y, 6, rise, '#c7b49b');
        }
        g.restore();
    }
    function grounds(g) {
        const lib = assets['public-study'];
        schoolExterior(g);
        g.drawImage(assets.hall, 0, lounge.top, roomW, lounge.h);
        g.drawImage(lib, roomW, classroom.top, studyW, classroom.h);
        const u = lib.width / studyW, v = lib.height / classroom.h;
        const tile = (sx, sy, sw, sh, x, y, w, h) => g.drawImage(lib, sx * u, sy * v, sw * u, sh * v, x, y, w, h);
        const fill = (x, y, w, h, col) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
        g.save();
        g.translate(roomW + 17, 0);
        tile(studyW / 2, 404 - classroom.top, 64, 164, -32, 404, 64, 164);
        fill(-12, 404, 23, 164, '#45271a18');
        fill(-6, 404, 11, 164, '#9b6b47');
        fill(-4, 404, 7, 164, '#f4d39c');
        fill(-3, 404, 5, 164, '#d9a879');
        for (const y of [377, 561]) {
            fill(-34, y + 6, 71, 39, '#50392b55');
            fill(-34, y, 68, 39, '#3f3026');
            fill(-31, y + 3, 62, 32, '#927054');
            fill(-31, y + 3, 62, 24, '#e9ceae');
            fill(-30, y + 3, 59, 5, '#fff2ce');
            fill(-17, y - 31, 34, 70, '#332920');
            fill(-14, y - 28, 28, 65, '#155454');
            fill(-14, y - 28, 28, 10, '#63b8ad');
            fill(-14, y - 28, 28, 3, '#fff5da');
        }
        g.translate(-17, 0);
        for (const x of [-63, 63]) {
            fill(x - 2, 185, 5, 31, '#443d2e');
            fill(x, 185, 2, 28, '#ca9b58');
        }
        fill(-77, 178, 154, 8, '#63402d');
        fill(-76, 176, 152, 5, '#d39f61');
        g.restore();
        for (const item of furniture)
            drawUnit(g, item);
    }
    function prop(g, a, x, y, w, h) {
        const im = assets.tables, u = im.width / 1536, v = im.height / 1024;
        const [l, t, r, b] = a;
        g.drawImage(im, l * u, t * v, (r - l) * u, (b - t) * v, x - w / 2, y - h / 2, w, h);
    }
    const tableArt = [49, 112, 1489, 484], southChair = [98, 609, 303, 914], northChair = [420, 609, 632, 914], ficus = [1177, 573, 1455, 915];
    function groupChair(g, p, tableX) {
        const x = p.x - tableX;
        if (p.d < 0)
            prop(g, southChair, x, -62, 54, 64);
        else
            prop(g, northChair, x, 76, 54, 56);
    }
    function deskArt(g, o) {
        const im = assets.desks, u = im.width / 1254, v = im.height / 1254;
        const dx = o.i % 2 ? 938 : 314, dy = o.i < 2 ? 401 : 1023, s = o.span / 462;
        const [l, t, r, b] = [-246, -348, 246, 187];
        g.drawImage(im, (dx + l) * u, (dy + t) * v, (r - l) * u, (b - t) * v, o.x + l * s, o.y + t * s, (r - l) * s, (b - t) * s);
    }
    function drawUnit(g, o) {
        const { kind, x, y, span } = o;
        if (kind === 'desk') {
            deskArt(g, o);
            return;
        }
        g.save();
        g.translate(x, y);
        function rect(l, t, w, h, r, color) {
            g.fillStyle = color;
            g.beginPath();
            g.roundRect(l, t, w, h, r);
            g.fill();
        }
        if (kind === 'divider') {
            rect(-23, -95, 46, 205, 4, '#452f2652');
            rect(-23, -101, 46, 203, 4, '#5c3d30');
            rect(-20, -99, 40, 190, 3, '#ae7251');
            rect(-18, -95, 36, 177, 2, '#4d7467');
            for (let i = -76; i <= 62; i += 34)
                rect(-19, i, 38, 4, 1, '#304934');
            for (const d of [-1, 1])
                prop(g, ficus, 0, d * 70 - 15, 64, 76);
            const groupNo = o.id;
            rect(-41, -21, 82, 43, 4, '#503e31');
            rect(-38, -18, 76, 36, 3, '#ffe4ae');
            g.fillStyle = '#423025';
            g.font = '800 19px Pretendard,sans-serif';
            g.textAlign = 'center';
            g.fillText(groupNo + '모둠', 0, 6);
        }
        else {
            const rw = span + 72, rh = 224;
            const colors = [['#476c72', '#75a9ae', '#afd3ca'], ['#55755c', '#8caf83', '#dae3a9'],
                ['#90624b', '#c48b70', '#f4d6a7'], ['#536988', '#849dbc', '#d4dfec']][o.id - 1];
            rect(-rw / 2, -rh / 2, rw, rh, 14, colors[0]);
            rect(3 - rw / 2, 3 - rh / 2, rw - 6, rh - 7, 11, colors[1]);
            rect(9 - rw / 2, 9 - rh / 2, rw - 18, rh - 20, 8, colors[2]);
            rect(12 - rw / 2, 12 - rh / 2, rw - 24, rh - 26, 6, colors[1]);
            for (const p of o.places)
                if (p.d < 0)
                    groupChair(g, p, x);
            rect(-span / 2, -15, span, 71, 4, '#432b2444');
            prop(g, tableArt, 0, 0, span, 99);
            if (o.places.some(p => p.d > 0 && p.x === x)) {
                const dx = -39;
                prop(g, [408, 174, 550, 332], -9 * span / 1440, -12, 142 * span / 1440, 42);
                prop(g, [689, 174, 831, 332], dx, -12, 142 * span / 1440, 42);
            }
            for (const p of o.places)
                if (p.d > 0)
                    groupChair(g, p, x);
        }
        g.restore();
    }
    function pillows() {
        for (const p of cushions) {
            const x = p.x, y = p.y;
            const colors = p.gold ? ['#ac612e', '#eaa145', '#ffda79', '#fff0af'] : ['#ab4c38', '#cd6746', '#f09068', '#ffbf8b'];
            ctx.save();
            ctx.translate(x, y);
            ctx.scale(.76, .76);
            oval(0, 7, 41, 26, '#193c3549');
            oval(0, 1, 38, 26, '#634335');
            oval(0, 2, 35, 23, colors[0]);
            oval(0, 0, 35, 22, colors[1]);
            oval(0, -4, 35, 21, colors[2]);
            ctx.strokeStyle = colors[0];
            ctx.lineWidth = 1.6;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.ellipse(0, -4, 30, 17, 0, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
            oval(0, -4, 4.5, 3, colors[1]);
            oval(-1, -5, 2.7, 1.4, colors[3]);
            ctx.restore();
        }
    }
    function television() {
        ctx.save();
        ctx.translate(lounge.tvX, 489);
        ctx.scale(lounge.tvScale, lounge.tvScale);
        oval(0, 70, 82, 17, '#18352961');
        ctx.drawImage(assets.tv, -88, -102, 176, 176);
        ctx.restore();
    }
    function passageSign() {
        const x = roomW, y = 225;
        ctx.save();
        ctx.translate(x, y);
        const scale = 1.16;
        ctx.scale(scale, scale);
        ctx.fillStyle = '#32261952';
        ctx.beginPath();
        ctx.roundRect(-92, -14, 184, 40, 5);
        ctx.fill();
        ctx.fillStyle = '#774930';
        ctx.beginPath();
        ctx.roundRect(-92, -20, 184, 41, 5);
        ctx.fill();
        ctx.fillStyle = '#efca8c';
        ctx.fillRect(-89, -17, 178, 34);
        ctx.fillStyle = ink;
        ctx.fillRect(-86, -15, 172, 30);
        ctx.fillStyle = milk;
        ctx.font = '700 14px Pretendard,"Apple SD Gothic Neo",sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('휴게실', -34, 1);
        ctx.fillText('자습실', 34, 1);
        ctx.fillStyle = '#759280';
        ctx.fillRect(-1, -10, 2, 20);
        for (const d of [-1, 1]) {
            ctx.fillStyle = gold;
            ctx.beginPath();
            ctx.moveTo(d * 76, 0);
            ctx.lineTo(d * 66, -6);
            ctx.lineTo(d * 66, 6);
            ctx.fill();
        }
        ctx.restore();
    }
    const ink = '#183f35', milk = '#fffdf4', gold = '#ffdc61';
    grounds(ctx);
    pillows();
    television();
    passageSign();
    ctx.fillStyle = milk;
    ctx.textAlign = 'center';
    ctx.font = 'bold 24px Pretendard, sans-serif';
    ctx.fillText(roomName, roomW + studyW * .45, classroom.y(115), 328);
    return canvas;
}
