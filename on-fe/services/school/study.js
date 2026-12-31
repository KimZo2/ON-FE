import { desks } from './plan.js';

export const SIT_RANGE = 80;
const DAY = 86400000;
const KST = 9 * 3600000;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const seated = state => state === 'FOCUS' || state === 'PAUSED';
export const shouldPromptSeatKeep = (me, isFriendRoom = false) => Boolean(!isFriendRoom && me?.confirmUntil != null);
export const withinSeat = (point, seat, range = SIT_RANGE) => distance(point, seat) <= range;

export function clickedSeat(point, plan) {
    if (plan.kind !== 'club') return nearestSeat(point, 47, () => true, plan.desks);
    return plan.desks.find(seat => {
        const [l, t, r, b] = seat.bounds;
        return (point.x >= l && point.x < r && point.y >= t && point.y < b)
            || (Math.abs(point.x - seat.x) <= 20 && point.y >= b && point.y <= seat.y + 12);
    }) ?? null;
}

export function nearestSeat(point, radius, available = () => true, seatList = desks) {
    let best = null;
    let nearest = radius;
    for (const seat of seatList) {
        const d = distance(point, seat);
        if (d <= nearest && available(seat.id)) {
            best = seat;
            nearest = d;
        }
    }
    return best;
}

export function studyTimes(me, now) {
    const elapsed = Math.max(0, now - me.received);
    const serverNow = me.serverNow + elapsed;
    const midnight = Math.floor((serverNow + KST) / DAY) * DAY - KST;
    const focusing = me.state === 'FOCUS';
    return {
        serverNow,
        room: me.roomMs + (focusing ? elapsed : 0),
        today: (midnight <= me.serverNow ? me.todayMs : 0)
            + (focusing ? serverNow - Math.max(midnight, me.serverNow) : 0)
    };
}

export function duration(ms) {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(seconds / 60);
    const ss = String(seconds % 60).padStart(2, '0');
    if (minutes < 60) return String(minutes).padStart(2, '0') + ':' + ss;
    return Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0') + ':' + ss;
}

export const studyTimerKey = (roomId, userId) => 'on-study-timer:' + roomId + ':' + userId;

export function clearStudyTimer(key) {
    try { sessionStorage.removeItem(key); } catch {}
}

export function remainingStudyTimer(timer, roomMs) {
    if (!timer) return null;
    const length = timer.minutes * 60000;
    if (roomMs < Math.floor(timer.end - length)) return null;
    return Math.min(length, Math.max(0, timer.end - roomMs));
}
