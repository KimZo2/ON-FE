import { useLayoutEffect, useRef, useState } from 'react';
import {
    WIDTH, HEIGHT, DOOR, advance, camera, mapPoint, movementCodes, nearDoor, pathTo, spawn
} from '@/services/plaza/movement';

const frames = [1, 0, 2, 0];

export function usePlazaWalk(enter) {
    const world = useRef(null);
    const me = useRef(null);
    const board = useRef(null);
    const dialog = useRef(null);
    const controls = useRef(null);
    const [near, setNear] = useState(false);
    const [away, setAway] = useState(false);
    const [started, setStarted] = useState(false);

    useLayoutEffect(() => {
        const map = world.current;
        const viewport = map.parentElement;
        const button = me.current;
        const pass = dialog.current;
        const player = spawn(viewport.clientWidth, viewport.clientHeight);
        const keys = new Set();
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
        let route = [];
        let request = null;
        let previous = 0;
        let steps = 0;
        let direction = 0;
        let width, height, worldWidth, worldHeight, boardMargin;

        const draw = walking => {
            const view = camera(player, width, height, worldWidth, worldHeight);
            map.style.transform = 'translate3d(' + view.left + 'px,' + view.top + 'px,0)';
            button.style.left = player.x / WIDTH * 100 + '%';
            button.style.top = player.y / HEIGHT * 100 + '%';
            const frame = walking && !reducedMotion.matches ? frames[Math.floor(steps / 23) % 4] : 0;
            button.dataset.pose = walking || direction ? 'walk' : 'stand';
            button.style.setProperty('--pose', frame * 50 + '% ' + direction * 100 / 3 + '%');
            const doorX = view.left + DOOR.x / WIDTH * worldWidth;
            setAway(doorX < boardMargin || doorX > width - boardMargin);
            setNear(nearDoor(player));
        };

        const resize = () => {
            width = viewport.clientWidth;
            height = viewport.clientHeight;
            worldWidth = map.offsetWidth;
            worldHeight = map.offsetHeight;
            boardMargin = board.current.offsetWidth / 2;
            draw(false);
        };

        const tick = now => {
            const distance = Math.min(50, now - previous) * 0.258;
            previous = now;
            const { x, y } = player;
            advance(player, keys, route, distance);
            const dx = player.x - x;
            const dy = player.y - y;
            const moved = Math.hypot(dx, dy);
            const active = keys.size > 0 || route.length > 0;
            if (moved) {
                steps += moved;
                direction = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 3 : 1) : (dy > 0 ? 0 : 2);
            }
            draw(active && moved > 0);
            request = active ? requestAnimationFrame(tick) : null;
        };

        const run = () => {
            if (request !== null) return;
            setStarted(true);
            previous = performance.now();
            request = requestAnimationFrame(tick);
        };

        const stop = () => {
            keys.clear();
            route = [];
            cancelAnimationFrame(request);
            request = null;
            draw(false);
        };

        const walk = target => {
            if (pass.open) return;
            const next = pathTo(player, target);
            if (!next.length) return;
            keys.clear();
            route = next;
            run();
        };

        const keydown = event => {
            if (pass.open || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
            if (event.code === 'KeyE' && nearDoor(player) && !event.repeat) {
                event.preventDefault();
                stop();
                enter();
            } else if (movementCodes.has(event.code)) {
                event.preventDefault();
                if (event.repeat) return;
                keys.add(event.code);
                route = [];
                run();
            }
        };
        const keyup = event => keys.delete(event.code);

        controls.current = { walk, stop };
        resize();
        const observer = new ResizeObserver(resize);
        observer.observe(viewport);
        observer.observe(board.current);
        window.addEventListener('keydown', keydown);
        window.addEventListener('keyup', keyup);
        window.addEventListener('blur', stop);
        document.addEventListener('visibilitychange', stop);
        return () => {
            observer.disconnect();
            window.removeEventListener('keydown', keydown);
            window.removeEventListener('keyup', keyup);
            window.removeEventListener('blur', stop);
            document.removeEventListener('visibilitychange', stop);
            cancelAnimationFrame(request);
            controls.current = null;
        };
    }, [enter]);

    const clickFloor = event => {
        if (event.target !== event.currentTarget) return;
        const target = mapPoint(world.current.getBoundingClientRect(), event.clientX, event.clientY);
        controls.current.walk(target);
    };

    const openPass = () => {
        controls.current.stop();
        dialog.current.showModal();
    };

    return {
        world, board, me, dialog, near, away, started, clickFloor, openPass,
        approach: () => controls.current.walk(DOOR)
    };
}
