import { useEffect, useState, useSyncExternalStore } from 'react';
import { defaultPlan } from '@/services/school/plan';
import { clearStudyTimer, duration, remainingStudyTimer, seated, shouldPromptSeatKeep, studyTimes } from '@/services/school/study';
import s from './school.module.css';

const stateLabel = {
    FREE: '이동 중',
    FOCUS: '집중 중',
    PAUSED: '쉬는 중',
    HELD: '자리 보관 중'
};

function readTimer(key) {
    try {
        const timer = JSON.parse(sessionStorage.getItem(key));
        if (Number.isFinite(timer?.end) && Number.isFinite(timer?.minutes)) return timer;
    } catch {
        // 사이트 저장소를 사용할 수 없어도 열린 화면의 타이머는 작동한다.
    }
    return null;
}

function settingsFrom(me) {
    return {
        settingsVersion: me.settingsVersion,
        goal: me.goal ?? '',
        showTime: me.showTime === true,
        showGoal: me.showGoal === true
    };
}

function StudySettings({ study, me, busy, close, setMinutes, timer }) {
    const [draft, setDraft] = useState(() => settingsFrom(me));
    const change = patch => setDraft(current => ({ ...current, ...patch }));

    const save = async event => {
        event.preventDefault();
        if (busy) return;
        try {
            await study.send('SETTINGS', draft);
            close();
        } catch (error) {
            if (error.code === 'STALE') setDraft(settingsFrom(study.snapshot().me));
        }
    };

    return (
        <div className={s.studyOptions}>
            <form onSubmit={save}>
                <label className={s.goal}>공부 목표
                    <input value={draft.goal} onChange={event => change({ goal: event.target.value })} maxLength={80}
                        placeholder="오늘 하고 싶은 공부" />
                </label>
                <label><input type="checkbox" checked={draft.showTime} onChange={event => change({ showTime: event.target.checked })} />공부 시간 공개</label>
                <label><input type="checkbox" checked={draft.showGoal} onChange={event => change({ showGoal: event.target.checked })} />공부 목표 공개</label>
                <p>공개한 항목은 지금 방에서만 보여요.</p>
                <button type="submit" disabled={busy}>목표와 공개 설정 저장</button>
            </form>
            <div className={s.studyActions} aria-label="타이머">
                <button onClick={() => setMinutes(25)}>25분 타이머</button>
                <button onClick={() => setMinutes(50)}>50분 타이머</button>
                {timer && <button onClick={() => setMinutes(0)}>타이머 끄기</button>}
            </div>
        </div>
    );
}

export default function StudyPanel({ study, view, controls, timerKey, plan = defaultPlan, isFriendRoom = false }) {
    const desks = plan.desks;
    const { me, public: publicStudy, pending, error, needsSync } = useSyncExternalStore(study.subscribe, study.snapshot);
    const [now, setNow] = useState(() => performance.now());
    const [options, setOptions] = useState(false);
    const [timer, setTimer] = useState(() => readTimer(timerKey));

    useEffect(() => {
        const refresh = () => setNow(performance.now());
        const timer = setInterval(refresh, 500);
        document.addEventListener('visibilitychange', refresh);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, []);

    const times = me ? studyTimes(me, now) : null;
    const remaining = times ? remainingStudyTimer(timer, times.room) : null;
    const resetTimer = Boolean(times && timer && remaining === null);
    useEffect(() => {
        if (resetTimer) {
            clearStudyTimer(timerKey);
            setTimer(null);
        }
    }, [resetTimer, timerKey]);

    if (!me) return null;
    const busy = Boolean(pending || needsSync);
    const { room, today, serverNow } = times;
    const occupied = publicStudy?.seats ?? [];
    const holdingAnother = me.state === 'HELD' && view.selected && view.selected !== me.seatId;
    const selected = occupied.find(seat => seat.seatId === view.selected && seat.userId !== me.userId);
    const sitLabel = me.state === 'HELD' && view.nearby === me.seatId ? '앉아서 이어가기' : '앉기';
    const act = (action, fields) => { void study.send(action, fields).catch(() => {}); };
    const setMinutes = minutes => {
        const current = Math.floor(studyTimes(me, performance.now()).room);
        const next = minutes ? { minutes, end: current + minutes * 60000 } : null;
        if (next) {
            try { sessionStorage.setItem(timerKey, JSON.stringify(next)); } catch {}
        } else clearStudyTimer(timerKey);
        setTimer(next);
        setNow(performance.now());
    };
    const publicState = selected && (selected.state === 'HELD' ? '잠시 비움' : stateLabel[selected.state]);

    return (
        <section data-study-panel className={s.studyPanel} aria-label="공부 자리와 시간">
            <div className={s.studySummary}>
                <div>
                    <strong>{me.seatId ? me.seatId + '번 자리 · ' : ''}{stateLabel[me.state]}</strong>
                    <p>오늘 <b>{duration(today)}</b> · 이 방 <b>{duration(room)}</b></p>
                </div>
                <button aria-expanded={options} onClick={() => setOptions(open => !open)}>공부 설정</button>
            </div>
            {me.goal && <p className={s.goalText}>{me.goal}</p>}
            {timer && remaining !== null && (remaining > 0
                ? <p>타이머 {duration(Math.ceil(remaining / 1000) * 1000)} 남음</p>
                : <div className={s.studyActions}>
                    <span role="status">{timer.minutes}분을 채웠어요</span>
                    <button onClick={() => setMinutes(5)}>5분 더</button>
                    <button onClick={() => setMinutes(0)}>타이머 닫기</button>
                </div>)}
            {options && <StudySettings study={study} me={me} busy={busy} timer={remaining !== null ? timer : null}
                setMinutes={setMinutes} close={() => setOptions(false)} />}
            <div className={s.studyActions}>
                {me.state === 'FOCUS' && <button disabled={busy} onClick={() => act('PAUSE')}>잠깐 쉬기</button>}
                {me.state === 'PAUSED' && <button disabled={busy} onClick={() => act('RESUME')}>공부 이어가기</button>}
                {seated(me.state) && <button disabled={busy} onClick={() => act('STAND')}>일어나기</button>}
                {me.state === 'HELD' && <>
                    <button disabled={busy} onClick={() => controls.current.approach(me.seatId)}>내 자리로</button>
                    <button disabled={busy} onClick={() => act('RELEASE')}>보관 자리 비우기</button>
                </>}
                {!seated(me.state) && view.nearby && !view.overview &&
                    <button disabled={busy} aria-keyshortcuts="E" onClick={() => controls.current.sit()}>{view.nearby}번 {sitLabel}</button>}
            </div>
            {me.state === 'FREE' && !view.lounge && <details className={s.seatPicker}>
                <summary>빈자리 찾기 · {desks.length - occupied.length}석</summary>
                <label>걸어갈 자리 <select value="" disabled={busy} onChange={event => controls.current.approach(Number(event.target.value))}>
                    <option value="" disabled>빈자리 선택</option>
                    {desks.filter(desk => !occupied.some(seat => seat.seatId === desk.id && seat.userId !== me.userId))
                        .map(desk => <option key={desk.id} value={desk.id}>{desk.id}번 자리</option>)}
                </select></label>
            </details>}
            {holdingAnother && <p role="status">다른 자리에 앉으려면 보관 중인 자리를 먼저 비워 주세요.</p>}
            {selected && (
                <div className={s.seatDetail} role="status">
                    <strong>{selected.seatId}번 자리 · {publicState}</strong>
                    {Number.isFinite(selected.roomMs) && <p>공부 {duration(selected.roomMs +
                        (selected.state === 'FOCUS' ? Math.max(0, now - publicStudy.received) : 0))}</p>}
                    {selected.goal && <p className={s.goalText}>{selected.goal}</p>}
                </div>
            )}
            {me.state === 'HELD' && Number.isFinite(me.holdUntil) && <p>보관 {duration(Math.ceil((me.holdUntil - serverNow) / 1000) * 1000)} 남음</p>}
            {me.state === 'PAUSED' && Number.isFinite(me.pausedAt) && <p>쉬는 시간 {duration(serverNow - me.pausedAt)}</p>}
            {shouldPromptSeatKeep(me, isFriendRoom) && <div className={s.seatDetail} role="region" aria-label="자리 유지 확인">
                <strong>자습실이 만석이에요. 이 자리를 계속 사용할까요?</strong>
                <p>{duration(Math.ceil((me.confirmUntil - serverNow) / 1000) * 1000)} 안에 응답해 주세요.</p>
                <div className={s.studyActions}>
                    <button disabled={busy || me.confirmUntil <= serverNow} onClick={() => act('KEEP')}>계속 사용할게요</button>
                    <button disabled={busy} onClick={() => act('RELEASE')}>자리 비울게요</button>
                </div>
            </div>}
            {pending && <p role="status">공부 상태를 확인 중이에요…</p>}
            {error && <p role="alert">{error}</p>}
            {needsSync && <button disabled={Boolean(pending)} onClick={() => act('SYNC')}>공부 상태 다시 확인</button>}
        </section>
    );
}
