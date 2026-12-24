import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    WorkerUnavailable,
    backgroundSnapshot,
    callWorker,
    every,
    openWorker,
    runHeavy,
    stopEvery,
    withTabLock,
} from './background.js';

const flush = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
};
const setHidden = (v) => {
    Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => (v ? 'hidden' : 'visible'),
    });
    document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    stopEvery('t');
    delete document.visibilityState;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('периодические проверки', () => {
    it('не накладываются, а сбой не останавливает следующие', async () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        let release;
        const run = vi
            .fn()
            .mockImplementationOnce(() => new Promise((r) => (release = r)))
            .mockRejectedValueOnce(new Error('сбой'))
            .mockResolvedValue();
        every('t', run, { ms: 1000 });
        await vi.advanceTimersByTimeAsync(3500);
        expect(run).toHaveBeenCalledTimes(1);
        release();
        await vi.advanceTimersByTimeAsync(1000);
        expect(run).toHaveBeenCalledTimes(2);
        expect(err).toHaveBeenCalled();
        expect(backgroundSnapshot().periodic.find((p) => p.id === 't').error).toBe('сбой');
        await vi.advanceTimersByTimeAsync(1000);
        expect(run).toHaveBeenCalledTimes(3);
        expect(backgroundSnapshot().periodic.find((p) => p.id === 't').error).toBeUndefined();
    });

    it('скрытая вкладка: пауза и запуск при возврате', async () => {
        const run = vi.fn();
        every('t', run, { ms: 1000, skipHidden: true, onVisible: true });
        setHidden(true);
        await vi.advanceTimersByTimeAsync(5000);
        expect(run).not.toHaveBeenCalled();
        setHidden(false);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('первый запуск, замена и остановка', async () => {
        const a = vi.fn();
        const b = vi.fn();
        every('t', a, { ms: 1000, now: true });
        expect(a).toHaveBeenCalledTimes(1);
        const stop = every('t', b, { ms: 1000, delayMs: 100 });
        await vi.advanceTimersByTimeAsync(1000);
        expect(a).toHaveBeenCalledTimes(1);
        expect(b).toHaveBeenCalledTimes(2);
        stop();
        await vi.advanceTimersByTimeAsync(3000);
        expect(b).toHaveBeenCalledTimes(2);
    });
});

describe('тяжёлые задачи', () => {
    it('идут по одной; ошибка одной не мешает другой', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const log = [];
        let release;
        const a = runHeavy(
            'a',
            async () => {
                log.push('a+');
                await new Promise((r) => (release = r));
                log.push('a-');
                throw new Error('нет');
            },
            { idle: null },
        );
        const b = runHeavy('b', () => log.push('b'), { idle: null });
        await flush();
        expect(log).toEqual(['a+']);
        expect(backgroundSnapshot()).toMatchObject({ running: 'a', waiting: ['b'] });
        release();
        expect((await a).ok).toBe(false);
        expect((await b).ok).toBe(true);
        expect(log).toEqual(['a+', 'a-', 'b']);
        await flush();
        expect(backgroundSnapshot().running).toBeNull();
    });

    it('ждущая задача не дублируется, в том числе отложенная', async () => {
        let release;
        const hold = runHeavy('h', () => new Promise((r) => (release = r)), { idle: null });
        const run = vi.fn(() => 7);
        const late = runHeavy('x', run, { idle: null, delayMs: 50 });
        const first = runHeavy('x', run, { idle: null });
        await vi.advanceTimersByTimeAsync(60);
        release();
        await hold;
        expect((await first).value).toBe(7);
        expect((await late).value).toBe(7);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('зависшая задача не держит очередь вечно', async () => {
        void runHeavy('stuck', () => new Promise(() => {}), { idle: null });
        const next = vi.fn();
        void runHeavy('next', next, { idle: null });
        await vi.advanceTimersByTimeAsync(119000);
        expect(next).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(2000);
        expect(next).toHaveBeenCalled();
    });

    it('ждёт паузы в действиях пользователя', async () => {
        vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
        const run = vi.fn();
        void runHeavy('q', run, { idle: { quietMs: 1000, maxWaitMs: 60000 } });
        window.dispatchEvent(new Event('keydown'));
        await vi.advanceTimersByTimeAsync(500);
        window.dispatchEvent(new Event('keydown'));
        await vi.advanceTimersByTimeAsync(700);
        expect(run).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1200);
        expect(run).toHaveBeenCalledTimes(1);
    });
});

describe('вычислительные потоки', () => {
    let workers;
    beforeEach(() => {
        workers = [];
        vi.stubGlobal(
            'Worker',
            class {
                constructor() {
                    workers.push(this);
                    this.sent = [];
                    this.terminate = vi.fn();
                }
                postMessage(m) {
                    this.sent.push(m);
                }
                say(data) {
                    this.onmessage({ data });
                }
            },
        );
    });

    it('ход работы, ответ, освобождение памяти', async () => {
        const onProgress = vi.fn();
        const p = callWorker('w.js', { a: 1 }, { onProgress });
        await flush();
        const [w] = workers;
        w.say({ type: 'progress', pct: 5 });
        w.say({ type: 'done', result: 42 });
        expect((await p).result).toBe(42);
        expect(onProgress).toHaveBeenCalledWith({ type: 'progress', pct: 5 });
        expect(w.terminate).toHaveBeenCalledTimes(1);
    });

    it('ошибка расчёта и недоступность потока различаются', async () => {
        let p = callWorker('w.js', {});
        await flush();
        workers[0].say({ type: 'error', message: 'деление' });
        const e = await p.catch((x) => x);
        expect(e.message).toBe('деление');
        expect(e).not.toBeInstanceOf(WorkerUnavailable);

        p = callWorker('w.js', {});
        await flush();
        workers[1].onerror({ message: 'память', preventDefault() {} });
        await expect(p).rejects.toBeInstanceOf(WorkerUnavailable);

        p = callWorker('w.js', {}, { timeoutMs: 1000 });
        const late = expect(p).rejects.toThrow('вовремя');
        await vi.advanceTimersByTimeAsync(1100);
        await late;
        expect(workers[2].terminate).toHaveBeenCalled();

        vi.stubGlobal('Worker', undefined);
        await expect(callWorker('w.js', {})).rejects.toBeInstanceOf(WorkerUnavailable);
    });

    it('вызовы одного потока идут по очереди, остановка завершает ожидание', async () => {
        const w = openWorker('w.js');
        const a = w.call({ n: 1 });
        const b = w.call({ n: 2 });
        await flush();
        expect(workers[0].sent).toEqual([{ n: 1 }]);
        workers[0].say({ v: 'a' });
        expect((await a).v).toBe('a');
        await flush();
        expect(workers[0].sent).toEqual([{ n: 1 }, { n: 2 }]);
        w.stop();
        await expect(b).rejects.toBeInstanceOf(WorkerUnavailable);
        expect(w.alive).toBe(false);
    });
});

describe('несколько вкладок', () => {
    afterEach(() => delete navigator.locks);
    it('занято другой вкладкой — не выполняется', async () => {
        const run = vi.fn(() => 1);
        let free = true;
        Object.defineProperty(navigator, 'locks', {
            configurable: true,
            value: { request: async (_n, _o, cb) => cb(free ? {} : null) },
        });
        expect(await withTabLock('x', run)).toEqual({ busy: false, value: 1 });
        free = false;
        expect(await withTabLock('x', run)).toEqual({ busy: true });
        expect(run).toHaveBeenCalledTimes(1);
    });
    it('без поддержки браузером просто выполняется', async () => {
        expect(await withTabLock('x', () => 2)).toEqual({ busy: false, value: 2 });
    });
});
