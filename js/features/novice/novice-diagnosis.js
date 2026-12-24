'use strict';

/**
 * Диагностика обращения: «что, скорее всего, случилось у клиента и о чём спросить дальше».
 *
 * Две части, как в decision-theoretic troubleshooting (Heckerman, Breese, Rommelse):
 *  1. Модель тем (TopicModel) — наивный Байес по словам и парам слов, обученный на ВСЕЙ базе:
 *     обращениях клиентов (аналитика, архив заметок), репликах клиентов из переписок, текстах
 *     алгоритмов и регламентов. Разметка — словарь тем аналитики (слабая разметка), затем
 *     один проход самообучения на неразмеченных текстах: модель узнаёт темы и по тем словам,
 *     которых нет в словаре (как выражаются именно ваши клиенты).
 *  2. Вопросы (QUESTIONS) — у каждого варианта ответа есть вес для каждой темы. После ответа
 *     вероятности тем пересчитываются по Байесу, а следующим предлагается вопрос с наибольшим
 *     ожидаемым приростом информации (снижением энтропии) — самый полезный именно сейчас.
 * Итог объясним: видно, какие слова и ответы повлияли на вывод.
 */

import { activeTopics, classifyText, TOPIC_LABELS } from '../client-analytics-text.js';
import { stems } from './novice-text.js';
import { readCase, caseAnswers, caseAsks, refineChecklist, AGENCY_LABELS } from './novice-case.js';
import { docOf } from './novice-solution.js';
import { runSync } from './novice-slice.js';

const NONE = '_none';
/** Слова, которые ничего не говорят о теме (не показываются в объяснении). */
const EXPLAIN_STOP = new Set(
    'может мож можн котор этот эт очен ест был буд над нужн пишет пиш говор сказа клиент звон звонит обращ вопрос проблем помог подскаж здравств спасиб пожалуйст сейчас тольк ещ уже тож опя снов'.split(
        ' ',
    ),
);

function features(text) {
    const st = stems(text).filter((s) => s.length > 2 && !/^\d+$/.test(s));
    const out = new Set(st);
    for (let i = 1; i < st.length; i++) out.add(`${st[i - 1]}_${st[i]}`);
    return out;
}

/** Сетка температур для калибровки (чем больше, тем осторожнее вероятности). */
const TAU_GRID = [0.5, 0.65, 0.8, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6];
/** Сетка показателя: как быстро растёт осторожность с длиной текста (0 — не растёт). */
const GAMMA_GRID = [0, 0.25, 0.5, 0.75, 1];

/**
 * Общий словарь признаков модели тем: признак → номер. Ведёт себя как Set (has, add, size,
 * перебор), но номер признака общий для всех тем — веса тем хранятся в числовых массивах.
 */
class FeatureSpace {
    constructor(list = []) {
        this.ids = new Map();
        this.names = [];
        for (const f of list) this.add(f);
    }

    id(f) {
        let i = this.ids.get(f);
        if (i === undefined) {
            i = this.names.length;
            this.ids.set(f, i);
            this.names.push(f);
        }
        return i;
    }

    add(f) {
        this.id(f);
        return this;
    }

    has(f) {
        return this.ids.has(f);
    }

    get size() {
        return this.names.length;
    }

    [Symbol.iterator]() {
        return this.names[Symbol.iterator]();
    }
}

/**
 * Веса признаков одной темы: как Map(признак → вес), но в Float64Array по номерам общего
 * словаря. На реальной базе (≈ 230 тыс. признаков, 900 тыс. весов) вдвое меньше памяти, чем
 * 15 словарей Map, при тех же числах (точность double сохраняется).
 */
class TopicColumn {
    constructor(space) {
        this.space = space;
        this.w = new Float64Array(Math.max(64, space.size));
    }

    get(f) {
        const i = this.space.ids.get(f);
        if (i === undefined || i >= this.w.length) return undefined;
        return this.w[i] || undefined;
    }

    set(f, v) {
        const i = this.space.id(f);
        if (i >= this.w.length) {
            const next = new Float64Array(Math.max(i + 1, this.w.length * 2));
            next.set(this.w);
            this.w = next;
        }
        this.w[i] = v;
        return this;
    }

    delete(f) {
        const i = this.space.ids.get(f);
        if (i !== undefined && i < this.w.length) this.w[i] = 0;
    }

    /** Признаки с ненулевым весом, в порядке словаря. */
    *[Symbol.iterator]() {
        const names = this.space.names;
        const n = Math.min(this.w.length, names.length);
        for (let i = 0; i < n; i++) if (this.w[i]) yield [names[i], this.w[i]];
    }
}

export class TopicModel {
    /**
     * @param {{ expand?: (text:string)=>string }} [opts] expand — дописывает полные формы
     *        сокращений («серт» → «сертификат»), чтобы модель понимала сленг
     */
    constructor(opts = {}) {
        this.expand = typeof opts.expand === 'function' ? opts.expand : (t) => t;
        /** Температура наивного Байеса, подбирается по отложенной части данных. */
        this.tau = 1;
        this.gamma = 0.5;
        /** Качество на отложенной части: точность, лог-потери, ошибка калибровки. */
        this.calibration = null;
        /** тема → веса признаков (TopicColumn: как Map признак → вес) */
        this.counts = new Map();
        /** тема → сумма весов признаков */
        this.totals = new Map();
        /** тема → число документов */
        this.docs = new Map();
        this.vocab = new FeatureSpace();
        this.trainedOn = 0;
    }

    /** Веса темы (создаются при первом обращении). */
    column(t) {
        let m = this.counts.get(t);
        if (!m) this.counts.set(t, (m = new TopicColumn(this.vocab)));
        return m;
    }

    topicIds() {
        return [...activeTopics().map((t) => t.id), NONE];
    }

    addDoc(topicsOfDoc, feats, weight) {
        for (const t of topicsOfDoc) {
            const m = this.column(t);
            for (const f of feats) {
                const v = (m.get(f) || 0) + weight;
                // Убранный текст (дообучение с минусом) не оставляет «пыли» от округления.
                if (weight < 0 && v <= 1e-9) m.delete(f);
                else m.set(f, v);
                this.vocab.add(f);
            }
            this.totals.set(t, (this.totals.get(t) || 0) + feats.size * weight);
            this.docs.set(t, (this.docs.get(t) || 0) + weight);
        }
    }

    feats(text) {
        return features(this.expand(String(text || '')));
    }

    topicsOf(text) {
        return classifyText(this.expand(String(text || ''))).topics;
    }

    /**
     * Обучение. Разметка — словарь тем (слабая); каждый седьмой размеченный текст сначала
     * откладывается: на нём подбирается температура (калибровка вероятностей), потом он тоже
     * идёт в модель.
     * @param {Array<string|{text:string, weight?:number}>} items тексты обращений и материалов
     * @param {{ selfTrain?: boolean, calibrate?: boolean, base?: object }} [opts] base — снимок
     *        встроенной модели (TopicModel#snapshot)
     */
    train(items, opts = {}) {
        for (const _ of this._trainSteps(items, opts));
        return this;
    }

    /**
     * То же обучение по частям: между частями (~10 мс) управление отдаётся браузеру, и ввод
     * не ждёт обучения на большой базе.
     * @param {() => Promise<void>} yieldFn
     */
    async trainAsync(items, opts = {}, yieldFn = null, sliceMs = 10) {
        if (!yieldFn) return this.train(items, opts);
        let t = performance.now();
        for (const _ of this._trainSteps(items, opts)) {
            if (performance.now() - t > sliceMs) {
                await yieldFn();
                t = performance.now();
            }
        }
        return this;
    }

    /**
     * Дообучение без полного обучения: тексты добавляются (sign = 1) или убираются (sign = −1)
     * из счётчиков. Наивный Байес аддитивен, поэтому итог почти тот же, что у обучения
     * заново; не пересчитываются только калибровка и самообучение (их обновит полное
     * обучение, когда изменений станет много).
     * @param {Array<string|{text:string, weight?:number}>} items
     */
    learnMore(items, sign = 1) {
        for (const item of items) {
            const s = String((typeof item === 'string' ? item : item?.text) || '');
            const weight = typeof item === 'object' && item?.weight > 0 ? item.weight : 1;
            if (s.length < 6) continue;
            const expanded = this.expand(s);
            const feats = features(expanded);
            if (!feats.size) continue;
            const topics = classifyText(expanded).topics;
            this.trainedOn += sign;
            if (topics.length) this.addDoc(topics, feats, (sign * weight) / topics.length);
            else this.addDoc([NONE], feats, sign * 0.3);
        }
        return this;
    }

    *_trainSteps(items, opts = {}) {
        // Встроенные знания — до калибровки: температура подбирается уже для общей модели.
        if (opts.base) this.absorb(opts.base);
        const unlabeled = [];
        const labeled = [];
        for (const item of items) {
            const s = String((typeof item === 'string' ? item : item?.text) || '');
            const weight = typeof item === 'object' && item?.weight > 0 ? item.weight : 1;
            if (s.length < 6) continue;
            // Сленг раскрывается один раз на текст (раскрытие — самая дорогая часть обучения).
            const expanded = this.expand(s);
            const feats = features(expanded);
            if (!feats.size) continue;
            const topics = classifyText(expanded).topics;
            this.trainedOn++;
            if (topics.length) labeled.push({ topics, feats, weight });
            else unlabeled.push(feats);
            yield;
        }
        const heldOut = [];
        for (let i = 0; i < labeled.length; i++) {
            const d = labeled[i];
            if (opts.calibrate !== false && labeled.length >= 140 && i % 7 === 3) heldOut.push(d);
            else this.addDoc(d.topics, d.feats, d.weight / d.topics.length);
            if (i % 50 === 49) yield;
        }
        if (heldOut.length) {
            const scored = [];
            for (const d of heldOut) {
                scored.push({ ...this.scores(d.feats), topics: d.topics });
                yield;
            }
            yield* this._calibrateSteps(heldOut, scored);
            for (const d of heldOut) this.addDoc(d.topics, d.feats, d.weight / d.topics.length);
        }
        // Немного «прочего», чтобы модель умела сказать «тема не ясна».
        for (const feats of unlabeled.slice(0, 2000)) {
            this.addDoc([NONE], feats, 0.3);
            yield;
        }
        if (opts.selfTrain !== false && this.vocab.size) {
            // Самообучение: уверенно распознанные неразмеченные тексты добавляются с весом 0,5.
            for (const feats of unlabeled.slice(0, 6000)) {
                const post = this.posteriorFromFeatures(feats);
                const top = post[0];
                if (top && top.id !== NONE && top.p >= 0.85) this.addDoc([top.id], feats, 0.5);
                yield;
            }
        }
    }

    /**
     * Подбор температуры по отложенным текстам: минимум лог-потерь, где верный ответ — любая
     * из тем словаря. Заодно считаются точность и ошибка калибровки (ECE, 10 корзин).
     */
    calibrate(heldOut, precomputed = null) {
        const g = this._calibrateSteps(heldOut, precomputed);
        let r = g.next();
        while (!r.done) r = g.next();
        return r.value;
    }

    /** Калибровка по шагам (точка сетки — шаг): при обучении частями не держит интерфейс. */
    *_calibrateSteps(heldOut, precomputed = null) {
        // Правдоподобия не зависят от температуры — считаются один раз, перебор дешёвый.
        const ids = this.topicIds();
        const scored =
            precomputed || heldOut.map((d) => ({ ...this.scores(d.feats), topics: d.topics }));
        const probs = (sc, tau, gamma) => {
            const temp = tau * Math.max(1, Math.pow(sc.known, gamma) / 1.5);
            const logits = sc.prior.map((lp, i) => lp + sc.ll[i] / temp);
            const max = Math.max(...logits);
            const exps = logits.map((x) => Math.exp(x - max));
            const sum = exps.reduce((a, b) => a + b, 0);
            return exps.map((e) => e / sum);
        };
        let best = null;
        for (const gamma of GAMMA_GRID)
            for (const tau of TAU_GRID) {
                let nll = 0;
                yield;
                for (const sc of scored) {
                    const p = probs(sc, tau, gamma);
                    let pt = 0;
                    ids.forEach((id, i) => {
                        if (sc.topics.includes(id)) pt += p[i];
                    });
                    nll -= Math.log(Math.max(1e-6, pt));
                }
                nll /= scored.length;
                if (!best || nll < best.nll - 1e-9) best = { tau, gamma, nll };
            }
        this.tau = best.tau;
        this.gamma = best.gamma;
        const bins = Array.from({ length: 10 }, () => ({ n: 0, conf: 0, ok: 0 }));
        let correct = 0;
        for (const sc of scored) {
            const p = probs(sc, best.tau, best.gamma);
            let ti = 0;
            for (let i = 1; i < p.length; i++) if (p[i] > p[ti]) ti = i;
            const ok = sc.topics.includes(ids[ti]) ? 1 : 0;
            correct += ok;
            const b = bins[Math.min(9, Math.floor(p[ti] * 10))];
            b.n++;
            b.conf += p[ti];
            b.ok += ok;
        }
        let ece = 0;
        for (const b of bins)
            if (b.n) ece += (b.n / scored.length) * Math.abs(b.conf / b.n - b.ok / b.n);
        this.calibration = {
            tau: best.tau,
            gamma: best.gamma,
            nll: best.nll,
            accuracy: correct / scored.length,
            ece,
            n: scored.length,
        };
        return this.calibration;
    }

    /**
     * Снимок модели для встроенных знаний приложения: только признаки из `keep` (слова,
     * встречавшиеся во многих обращениях, — без редких слов, имён и номеров), веса округлены.
     * @param {Set<string>} [keep]
     */
    snapshot(keep, { minWeight = 1 } = {}) {
        const round = (w) => Math.round(w * 10) / 10;
        // Компактно: общий словарь признаков и по темам пары «номер признака, вес».
        const index = new Map();
        const vocab = [];
        const counts = {};
        const totals = {};
        for (const [t, m] of this.counts) {
            const flat = [];
            let sum = 0;
            for (const [f, w] of m) {
                if ((keep && !keep.has(f)) || w < minWeight) continue;
                let i = index.get(f);
                if (i === undefined) {
                    i = vocab.length;
                    index.set(f, i);
                    vocab.push(f);
                }
                const r = round(w);
                flat.push(i, r);
                sum += r;
            }
            counts[t] = flat;
            totals[t] = Math.round(sum);
        }
        const docs = {};
        for (const [t, n] of this.docs) docs[t] = Math.round(n);
        return {
            tau: this.tau,
            gamma: this.gamma,
            calibration: this.calibration,
            trainedOn: this.trainedOn,
            vocab,
            counts,
            totals,
            docs,
        };
    }

    /**
     * Точный снимок обученной модели (без округлений) — чтобы не обучать модель заново при
     * каждом запуске, пока база не изменилась. Восстанавливается TopicModel.revive.
     */
    serialize() {
        return runSync(this.serializeSteps());
    }

    /** То же по частям (runSliced): снимок модели большой базы — сотни миллисекунд. */
    *serializeSteps() {
        const index = new Map();
        let n = 0;
        const vocab = [];
        const counts = {};
        for (const [t, m] of this.counts) {
            const flat = [];
            for (const [f, w] of m) {
                let i = index.get(f);
                if (i === undefined) {
                    i = vocab.length;
                    index.set(f, i);
                    vocab.push(f);
                }
                flat.push(i, w);
                if (++n % 2000 === 0) yield;
            }
            counts[t] = flat;
        }
        // Признаки без весов (встречаются только в словаре) тоже сохраняются.
        const extra = [];
        for (const f of this.vocab) if (!index.has(f)) extra.push(f);
        return {
            v: 1,
            tau: this.tau,
            gamma: this.gamma,
            calibration: this.calibration,
            trainedOn: this.trainedOn,
            absorbed: this.absorbed || 0,
            vocab,
            extra,
            counts,
            totals: Object.fromEntries(this.totals),
            docs: Object.fromEntries(this.docs),
        };
    }

    /**
     * @param {ReturnType<TopicModel['serialize']>} data
     * @param {{ expand?: (text:string)=>string }} [opts]
     * @returns {TopicModel|null}
     */
    static revive(data, opts = {}) {
        if (!data || data.v !== 1 || !Array.isArray(data.vocab) || !data.counts) return null;
        const m = new TopicModel(opts);
        m.tau = data.tau;
        m.gamma = data.gamma;
        m.calibration = data.calibration || null;
        m.trainedOn = data.trainedOn || 0;
        if (data.absorbed) m.absorbed = data.absorbed;
        const vocab = data.vocab;
        for (const f of vocab) m.vocab.add(f);
        for (const f of data.extra || []) m.vocab.add(f);
        for (const [t, flat] of Object.entries(data.counts)) {
            const col = m.column(t);
            for (let i = 0; i < flat.length; i += 2) col.set(vocab[flat[i]], flat[i + 1]);
        }
        m.totals = new Map(Object.entries(data.totals || {}));
        m.docs = new Map(Object.entries(data.docs || {}));
        return m;
    }

    /**
     * Добавить встроенные знания (снимок модели, обученной на эталонной базе): модель сразу
     * узнаёт темы и на новой пустой базе, а своя база пользователя дополняет её. Если своих
     * данных для калибровки мало — берётся калибровка из снимка.
     */
    absorb(snap) {
        if (!snap?.counts) return this;
        const vocab = Array.isArray(snap.vocab) ? snap.vocab : null;
        for (const [t, o] of Object.entries(snap.counts)) {
            const m = this.column(t);
            const add = (f, w) => {
                if (!f || !(w > 0)) return;
                m.set(f, (m.get(f) || 0) + w);
                this.vocab.add(f);
            };
            if (vocab && Array.isArray(o))
                for (let i = 0; i < o.length; i += 2) add(vocab[o[i]], o[i + 1]);
            else for (const [f, w] of Object.entries(o)) add(f, w);
        }
        for (const [t, n] of Object.entries(snap.totals || {}))
            this.totals.set(t, (this.totals.get(t) || 0) + n);
        for (const [t, n] of Object.entries(snap.docs || {}))
            this.docs.set(t, (this.docs.get(t) || 0) + n);
        if (!this.calibration && snap.calibration) {
            this.tau = snap.tau;
            this.gamma = snap.gamma;
            this.calibration = { ...snap.calibration, builtIn: true };
        }
        this.absorbed = (this.absorbed || 0) + (snap.trainedOn || 0);
        return this;
    }

    /** Априорные логарифмы и логарифмы правдоподобия по темам (без температуры). */
    scores(feats) {
        const ids = this.topicIds();
        const V = this.vocab.size + 1;
        let docTotal = 0;
        for (const id of ids) docTotal += this.docs.get(id) || 0;
        const known = [];
        for (const f of feats) if (this.vocab.has(f)) known.push(f);
        const prior = [];
        const ll = [];
        for (const id of ids) {
            const m = this.counts.get(id);
            const denom = Math.log((this.totals.get(id) || 0) + 0.1 * V);
            prior.push(Math.log(((this.docs.get(id) || 0) + 1) / (docTotal + ids.length)));
            let sum = 0;
            for (const f of known) sum += Math.log((m?.get(f) || 0) + 0.1) - denom;
            ll.push(sum);
        }
        return { prior, ll, known: known.length };
    }

    /** @returns {Array<{id:string, label:string, p:number}>} */
    posteriorFromFeatures(feats, extraLog = null) {
        const ids = this.topicIds();
        const sc = this.scores(feats);
        // Температура: наивный Байес переуверен на длинных текстах; tau и gamma — из калибровки.
        const temp = this.tau * Math.max(1, Math.pow(sc.known, this.gamma) / 1.5);
        const logits = ids.map((id, i) => sc.prior[i] + sc.ll[i] / temp + (extraLog?.[id] || 0));
        const max = Math.max(...logits);
        const exps = logits.map((x) => Math.exp(x - max));
        const sum = exps.reduce((a, b) => a + b, 0);
        return ids
            .map((id, i) => ({ id, label: TOPIC_LABELS[id] || labelOf(id), p: exps[i] / sum }))
            .sort((a, b) => b.p - a.p);
    }

    /**
     * Вероятности тем для текста. Совпадение со словарём тем — сильная улика (×8).
     * @param {string} text
     * @param {Record<string, number>} [priorBoost] выученные частоты подтверждённых тем
     */
    posterior(text, priorBoost = null) {
        const feats = this.feats(text);
        const extra = {};
        const hitTopics = this.topicsOf(text);
        // Слово из словаря темы — улика (×4); «Ошибки и сбои» — общая тема: если названа
        // и конкретная область, улика за общую слабее (×1,5).
        const specific = hitTopics.some((t) => t !== 'errors');
        for (const t of hitTopics) extra[t] = Math.log(t === 'errors' && specific ? 1.5 : 4);
        if (priorBoost)
            for (const [t, n] of Object.entries(priorBoost))
                extra[t] = (extra[t] || 0) + Math.log(1 + n / 20);
        if (!this.vocab.size) {
            // Модель ещё не обучена — только словарь тем.
            const ids = this.topicIds();
            const raw = ids.map((id) =>
                extra[id] ? Math.exp(extra[id]) * 2 : id === NONE ? 1.5 : 0.2,
            );
            const sum = raw.reduce((a, b) => a + b, 0);
            return ids
                .map((id, i) => ({ id, label: TOPIC_LABELS[id] || labelOf(id), p: raw[i] / sum }))
                .sort((a, b) => b.p - a.p);
        }
        return this.posteriorFromFeatures(feats, extra);
    }

    /** Слова, сильнее всего указывающие на тему (объяснение вывода). */
    explain(text, topicId, limit = 4) {
        const m = this.counts.get(topicId);
        if (!m) return [];
        const total = this.totals.get(topicId) || 1;
        let otherTotal = 0;
        for (const [id, t] of this.totals) if (id !== topicId) otherTotal += t;
        const scored = [];
        for (const f of this.feats(text)) {
            if (f.includes('_') || f.length < 4 || EXPLAIN_STOP.has(f)) continue;
            const pIn = ((m.get(f) || 0) + 0.1) / total;
            let outCount = 0;
            for (const [id, mm] of this.counts) if (id !== topicId) outCount += mm.get(f) || 0;
            const pOut = (outCount + 0.1) / (otherTotal || 1);
            if ((m.get(f) || 0) >= 1) scored.push([f, Math.log(pIn / pOut)]);
        }
        return scored
            .filter(([, s]) => s > 0.7)
            .sort((a, b) => b[1] - a[1])
            .slice(0, limit)
            .map(([f]) => f);
    }
}

function labelOf(id) {
    if (id === NONE) return 'Тема пока не ясна';
    return activeTopics().find((t) => t.id === id)?.label || id;
}

// ---------------------------------------------------------------------------
// Вопросы
// ---------------------------------------------------------------------------

/**
 * Вопрос: текст для клиента, варианты ответа, веса тем для каждого варианта
 * (1 — не влияет; >1 — за тему; <1 — против). tip — что сделать после ответа.
 */
export const QUESTIONS = Object.freeze([
    {
        id: 'goal',
        ask: 'Что вы пытаетесь сделать?',
        hint: 'Главный вопрос: от цели клиента зависит всё остальное.',
        options: [
            {
                id: 'send',
                label: 'Отправить отчёт или документ',
                w: { send: 3, fns: 1.6, sfr: 1.6, stat: 1.6, errors: 1.2 },
            },
            { id: 'sign', label: 'Подписать, выбрать сертификат', w: { sign: 4, mchd: 1.5 } },
            { id: 'login', label: 'Войти в программу или кабинет', w: { access: 4, '1c': 1.5 } },
            {
                id: 'status',
                label: 'Узнать статус, получить квитанцию',
                w: { send: 3, claims: 1.4 },
            },
            { id: 'pay', label: 'Подключиться, продлить, оплатить', w: { billing: 4, sign: 1.3 } },
            { id: 'edo', label: 'Обменяться документами с контрагентом', w: { edo: 4 } },
            {
                id: 'change',
                label: 'Изменить данные организации',
                w: { requisites: 4, mchd: 1.5, billing: 1.3 },
            },
            {
                id: 'letter',
                label: 'Ответить на требование или письмо',
                w: { claims: 4, fns: 1.6 },
            },
        ],
    },
    {
        id: 'error',
        ask: 'Есть ли на экране сообщение об ошибке? Прочитайте его, пожалуйста, дословно.',
        hint: 'Точный текст ошибки — самый быстрый путь к решению.',
        options: [
            {
                id: 'yes',
                label: 'Да, есть ошибка',
                w: { errors: 3, sign: 1.2, send: 1.2 },
                tip: 'Запишите текст ошибки в заметки дословно — по нему поиск найдёт решение.',
            },
            { id: 'no', label: 'Ошибки нет', w: { errors: 0.5 } },
        ],
    },
    {
        id: 'agency',
        ask: 'С каким ведомством связан вопрос: ФНС, СФР (ЕФС-1 или СЭДО), Росстат?',
        hint: 'У каждого ведомства и направления свои отчёты, каналы, сроки и протоколы. СФР: ЕФС-1 и кадровые сведения — бывш. ПФР, больничные и запросы через СЭДО — бывш. ФСС.',
        options: [
            { id: 'fns', label: 'ФНС', w: { fns: 3, send: 1.2 } },
            // СФР — одно ведомство, но два направления с разными отчётами и каналами.
            {
                id: 'pfr',
                label: 'СФР: ЕФС-1, кадровые (бывш. ПФР)',
                w: { sfr: 3, send: 1.2 },
            },
            {
                id: 'fss',
                label: 'СФР: СЭДО — больничные, запросы (бывш. ФСС)',
                w: { sfr: 3, send: 1.1, claims: 1.2 },
            },
            { id: 'stat', label: 'Росстат', w: { stat: 3, send: 1.2 } },
            { id: 'other', label: 'Другое ведомство', w: { other_gov: 3 } },
            {
                id: 'none',
                label: 'Вопрос не про отчёт',
                w: { send: 0.5, fns: 0.6, sfr: 0.6, stat: 0.6 },
            },
        ],
    },
    {
        id: 'where',
        ask: 'Где вы работаете: в 1С или в веб-сервисе / личном кабинете?',
        options: [
            { id: '1c', label: 'В 1С', w: { '1c': 3 } },
            { id: 'web', label: 'В веб-сервисе или кабинете', w: { access: 1.5, '1c': 0.5 } },
        ],
    },
    {
        id: 'cert',
        ask: 'Сертификат действующий и виден на компьютере (носитель подключён)?',
        hint: 'Половина проблем с подписью — истёкший сертификат или неподключённый токен.',
        options: [
            { id: 'yes', label: 'Да, всё в порядке', w: { sign: 0.45 } },
            {
                id: 'no',
                label: 'Нет / истёк / не виден',
                w: { sign: 4, billing: 1.3 },
                tip: 'Проверьте срок действия сертификата и что носитель виден в системе.',
            },
            {
                id: 'unsure',
                label: 'Клиент не знает',
                w: { sign: 1.6 },
                tip: 'Подскажите, где посмотреть срок действия сертификата.',
            },
        ],
    },
    {
        id: 'signer',
        ask: 'Кто подписывает: руководитель или представитель по доверенности?',
        options: [
            { id: 'director', label: 'Руководитель', w: { mchd: 0.35 } },
            {
                id: 'proxy',
                label: 'Представитель по доверенности',
                w: { mchd: 4, sign: 1.3 },
                tip: 'Для представителя нужна машиночитаемая доверенность (МЧД) — проверьте её срок и полномочия.',
            },
        ],
    },
    {
        id: 'changed',
        ask: 'Что-то менялось недавно: компьютер, руководитель, реквизиты, программа?',
        hint: '«Раньше работало» почти всегда значит, что что-то поменялось.',
        options: [
            {
                id: 'pc',
                label: 'Компьютер или переустановка',
                w: { sign: 2, '1c': 2, access: 1.5 },
            },
            { id: 'director', label: 'Руководитель', w: { requisites: 3, sign: 2, mchd: 2 } },
            { id: 'requisites', label: 'Адрес, КПП, название', w: { requisites: 4 } },
            { id: 'program', label: 'Обновление программы', w: { '1c': 3, errors: 1.5 } },
            { id: 'nothing', label: 'Ничего не менялось', w: {} },
        ],
    },
    {
        id: 'before',
        ask: 'Раньше это у вас получалось?',
        options: [
            { id: 'yes', label: 'Да, раньше получалось', w: { errors: 1.5, sign: 1.3 } },
            {
                id: 'first',
                label: 'Делаю впервые',
                w: { billing: 1.5, access: 1.3, '1c': 1.3, mchd: 1.3 },
            },
        ],
    },
    {
        id: 'letter',
        ask: 'Пришло ли требование или письмо от ведомства?',
        options: [
            { id: 'yes', label: 'Да', w: { claims: 4 } },
            { id: 'no', label: 'Нет', w: { claims: 0.4 } },
        ],
    },
    {
        id: 'sent',
        ask: 'Отчёт уже отправлен и вы ждёте ответа?',
        options: [
            {
                id: 'yes',
                label: 'Да, отправлен',
                w: { send: 3 },
                tip: 'Посмотрите статус отправки и квитанции; при отказе — протокол с текстом ошибки.',
            },
            { id: 'no', label: 'Ещё не отправлен', w: { send: 0.8 } },
        ],
    },
    {
        id: 'license',
        ask: 'Тариф (лицензия) оплачен и действует?',
        options: [
            { id: 'yes', label: 'Да', w: { billing: 0.5 } },
            { id: 'no', label: 'Нет или истёк', w: { billing: 4, access: 1.5 } },
            { id: 'unsure', label: 'Не знает', w: { billing: 1.5 } },
        ],
    },
    {
        id: 'partner',
        ask: 'Документ от контрагента или для контрагента?',
        options: [
            { id: 'yes', label: 'Да, обмен с контрагентом', w: { edo: 4 } },
            { id: 'no', label: 'Нет', w: { edo: 0.4 } },
        ],
    },
]);

/** Что проверить по теме — общий порядок; конкретика берётся из базы пользователя. */
export const CHECKLISTS = Object.freeze({
    sign: [
        'Проверьте срок действия сертификата и ФИО владельца.',
        'Убедитесь, что носитель (токен) подключён и виден в системе.',
        'Проверьте, установлен ли криптопровайдер и действует ли его лицензия.',
        'Новый сертификат нужно добавить в учётную запись или программу.',
    ],
    mchd: [
        'Уточните, кто подписывает: руководитель или представитель.',
        'Представителю нужна машиночитаемая доверенность (МЧД), зарегистрированная в реестре.',
        'Проверьте срок действия доверенности и полномочия в ней.',
    ],
    send: [
        'Уточните, какой отчёт, куда и за какой период отправлялся.',
        'Посмотрите статус отправки, квитанции и протоколы.',
        'При отказе откройте протокол и найдите текст ошибки.',
    ],
    fns: [
        'Уточните форму и период отчёта.',
        'Проверьте код налогового органа получателя и КПП.',
        'При отказе посмотрите протокол форматно-логического контроля.',
    ],
    // СФР, направление не ясно: сначала определить канал.
    sfr: [
        'Определите направление: ЕФС-1 и кадровые сведения — канал бывш. ПФР; больничные (ЭЛН), входящие запросы и извещения — СЭДО (бывш. ФСС).',
        'Проверьте регистрационный номер страхователя именно для этого направления.',
        'При отказе посмотрите протокол или ответ СФР.',
    ],
    // СФР, бывш. ПФР: ЕФС-1, СЗВ-ТД, СТД-Р, ДСВ-3.
    pfr: [
        'Уточните форму (ЕФС-1 и подраздел, ДСВ-3) и период.',
        'Проверьте регистрационный номер страхователя в СФР (вида 000-000-000000) и код органа СФР получателя.',
        'Проверьте, подключено ли направление СФР (бывш. ПФР) в учётной записи.',
        'При отказе откройте протокол проверки СФР и найдите код ошибки.',
        'РСВ сдаётся в ФНС, а сведения о травматизме (бывш. 4-ФСС) с 2023 года — в ЕФС-1, раздел 2, по этому же каналу.',
    ],
    // СФР, бывш. ФСС: СЭДО — ЭЛН, входящие запросы и ответы, извещения, выплаты.
    fss: [
        'Уточните, что именно: больничный (ЭЛН), входящий запрос, ответ на запрос или извещение.',
        'Проверьте регистрационный номер страхователя ФСС (10 цифр) и подписку страхователя на оператора в СЭДО.',
        'Найдите сообщение в СЭДО по идентификатору или номеру ЭЛН и проверьте, расшифровано ли оно.',
        'На входящий запрос нужно ответить в срок — сверьтесь с регламентом.',
        'ЕФС-1 и сведения о травматизме идут по каналу бывш. ПФР, а не через СЭДО.',
    ],
    stat: [
        'Уточните форму статистики и период.',
        'Проверьте коды ОКПО и территориальный орган Росстата.',
        'Сверьтесь со сроками сдачи формы.',
    ],
    edo: [
        'Уточните контрагента и оператора ЭДО с обеих сторон.',
        'Проверьте, настроен ли роуминг между операторами.',
        'Посмотрите статус документа: отправлен, доставлен, подписан, отклонён.',
    ],
    '1c': [
        'Уточните конфигурацию и релиз 1С.',
        'Проверьте, подключён ли сервис отчётности в 1С и актуален ли релиз.',
        'Проверьте настройки документооборота в 1С.',
    ],
    billing: [
        'Проверьте статус лицензии и срок действия тарифа.',
        'Уточните ИНН организации, для которой нужно подключение или продление.',
        'Оформите заявку по регламенту вашего отдела.',
    ],
    access: [
        'Уточните логин или учётную запись.',
        'Предложите восстановление пароля по регламенту.',
        'Проверьте, не заблокирована ли учётная запись.',
    ],
    requisites: [
        'Уточните, какие данные изменились и с какой даты.',
        'Изменения в учётной записи оформляются по регламенту (часто — заявлением).',
        'После смены руководителя нужен новый сертификат.',
    ],
    claims: [
        'Уточните ведомство, номер и дату требования.',
        'Проверьте, отправлена ли квитанция о приёме требования.',
        'Ответ отправляется в установленный срок — сверьтесь с регламентом.',
    ],
    errors: [
        'Попросите прочитать текст ошибки дословно и запишите его в заметки.',
        'Уточните, на каком шаге возникает ошибка.',
        'Проверьте, повторяется ли ошибка и на другом компьютере.',
    ],
    other_gov: [
        'Уточните ведомство и вид отчёта.',
        'Проверьте, подключено ли направление в учётной записи.',
        'Сверьтесь с регламентом по этому направлению.',
    ],
});

function entropy(ps) {
    let h = 0;
    for (const p of ps) if (p > 0) h -= p * Math.log2(p);
    return h;
}

/** P(ответ | тема) из весов варианта (веса нормируются по вариантам вопроса). */
function answerLikelihoods(q, topicIds) {
    const table = new Map();
    for (const t of topicIds) {
        const raw = q.options.map((o) => o.w?.[t] ?? 1);
        const sum = raw.reduce((a, b) => a + b, 0);
        table.set(
            t,
            raw.map((r) => r / sum),
        );
    }
    return table;
}

/**
 * Пересчёт по ответам.
 * @param {Array<{id:string,label:string,p:number}>} prior
 * @param {Record<string,string>} answers id вопроса → id варианта
 * @param {number} [power] сила учёта: выведенные из заметок ответы — вполсилы (слова заметок
 *   модель тем уже учла, полный вес считал бы одно свидетельство дважды)
 */
export function applyAnswers(prior, answers, power = 1) {
    const ids = prior.map((x) => x.id);
    const post = new Map(prior.map((x) => [x.id, x.p]));
    for (const [qid, oid] of Object.entries(answers || {})) {
        const q = QUESTIONS.find((x) => x.id === qid);
        const oi = q?.options.findIndex((o) => o.id === oid) ?? -1;
        if (!q || oi < 0) continue;
        const lik = answerLikelihoods(q, ids);
        for (const t of ids) post.set(t, post.get(t) * lik.get(t)[oi] ** power);
    }
    let sum = 0;
    for (const v of post.values()) sum += v;
    return prior
        .map((x) => ({ ...x, p: sum ? post.get(x.id) / sum : x.p }))
        .sort((a, b) => b.p - a.p);
}

/**
 * Следующий вопрос — с наибольшим ожидаемым приростом информации.
 * @returns {null | {question:object, gain:number}}
 */
export function nextQuestion(posterior, answers = {}, kase = null) {
    const ids = posterior.map((x) => x.id);
    const pr = posterior.map((x) => x.p);
    const h0 = entropy(pr);
    let best = null;
    for (const q of QUESTIONS) {
        if (answers[q.id] && answers[q.id] !== ASK) continue;
        // Вопрос задаётся, только если он уместен для этого случая (а не просто различает темы).
        if (kase && answers[q.id] !== ASK && !questionFits(q.id, kase, posterior, answers))
            continue;
        const lik = answerLikelihoods(q, ids);
        let expected = 0;
        for (let oi = 0; oi < q.options.length; oi++) {
            let pa = 0;
            const joint = ids.map((t, i) => {
                const v = pr[i] * lik.get(t)[oi];
                pa += v;
                return v;
            });
            if (pa <= 0) continue;
            expected += pa * entropy(joint.map((v) => v / pa));
        }
        // Вопрос «в тему» — о темах, которые сейчас вероятны: доля вероятности тем, на которые
        // ответ влияет. Вопрос про ЭДО при теме «подпись» почти бесполезен, даже если формально
        // он что-то различает в хвосте распределения (принцип decision-theoretic troubleshooting:
        // спрашивать то, что сужает круг именно вероятных причин).
        const about = questionTopics(q);
        let mass = 0;
        for (let i = 0; i < ids.length; i++) if (about.has(ids[i])) mass += pr[i];
        const gain = (h0 - expected) * (0.3 + 0.7 * Math.min(1, mass * 1.6));
        if (!best || gain > best.gain + 1e-9) best = { question: q, gain };
    }
    if (!best || best.gain < 0.02) return null;
    return best;
}

const pOf = (posterior, ...ids) =>
    posterior.filter((x) => ids.includes(x.id)).reduce((a, x) => a + x.p, 0);

/**
 * Уместен ли вопрос при том, что уже известно из заметок. Информационный выигрыш считает
 * только, насколько ответ сузит темы, — и потому предлагал «Что вы пытаетесь сделать?»,
 * когда цель записана, и «Кто подписывает?» про извещения СЭДО.
 */
function questionFits(id, c, posterior, answers) {
    if (c.empty) return true;
    const stage = c.stage;
    switch (id) {
        case 'goal':
            // Документ или текст ошибки названы — что делает клиент, понятно.
            return !stage && !c.doc && !c.errorText && !answers.goal && posterior[0]?.p < 0.7;
        case 'error':
            // О тексте ошибки спрашивает «Спросите клиента»; здесь — только если о сбое ни слова.
            return !c.errorText && !c.errorMentioned && !c.hardFailure && !c.failure;
        case 'agency':
            if (c.agency && c.agency !== 'sfr') return false;
            if (['edo', 'connect', 'renew', 'install', 'login', 'sign'].includes(stage))
                return false;
            return (
                c.agency === 'sfr' ||
                c.report ||
                ['send', 'sent', 'receive'].includes(stage) ||
                pOf(posterior, 'send', 'fns', 'sfr', 'stat', 'claims') >= 0.4
            );
        case 'where':
            return !c.where;
        case 'cert':
            return (
                !c.cert &&
                !['renew', 'install', 'connect', 'edo', 'receive'].includes(stage) &&
                !/криптопро|csp|алгоритм/i.test(c.text) &&
                // Текст ошибки известен и он не о подписи — спрашивать о сертификате невпопад.
                !(
                    c.errorText &&
                    // «Не подписан на оператора» (СЭДО) — о подписке, не о подписи.
                    !/серт|подпис(?!ан\p{L}*\s+на\s+оператор)|ключ|носител|токен|эп(?![\p{L}])/iu.test(
                        c.errorText,
                    )
                ) &&
                pOf(posterior, 'sign') >= 0.3
            );
        case 'signer':
            return (
                !/мчд|доверенн|руковод|директор|рукл|представител/i.test(c.text) &&
                !['receive', 'edo', 'install', 'renew'].includes(stage) &&
                c.agency !== 'fss' &&
                pOf(posterior, 'mchd', 'sign') >= 0.35
            );
        case 'changed':
        case 'before':
            // Причина уже ясна (сертификат истёк) — «что менялось» не нужно.
            return (
                (c.failure || c.hardFailure) &&
                c.cert !== 'expired' &&
                !['connect', 'renew', 'edo'].includes(stage)
            );
        case 'letter':
            return !c.docs.some((d) => d.id === 'claim') && !c.report && stage !== 'send';
        case 'sent':
            return (
                !['send', 'sent', 'edo', 'connect', 'renew', 'install', 'login'].includes(stage) &&
                c.direction !== 'in' &&
                (c.report || pOf(posterior, 'send') >= 0.3)
            );
        case 'license':
            return (
                ['connect', 'renew', 'login', null].includes(stage) &&
                pOf(posterior, 'billing', 'access') >= 0.3
            );
        case 'partner':
            // «Документ от контрагента?» — только когда речь о документах, а не об учётной
            // записи документооборота с ведомствами.
            return (
                stage !== 'edo' &&
                !c.agency &&
                /документ|упд|акт(?![\p{L}])|сч[её]т|накладн/iu.test(c.text) &&
                !/документооборот/i.test(c.text) &&
                pOf(posterior, 'edo') >= 0.2
            );
        default:
            return true;
    }
}

/** Темы, на которые влияет ответ на вопрос (вес варианта отличается от 1). */
const topicsCache = new Map();
function questionTopics(q) {
    if (!topicsCache.has(q.id)) {
        const set = new Set();
        for (const o of q.options)
            for (const [t, w] of Object.entries(o.w || {})) if (Math.abs(w - 1) > 0.15) set.add(t);
        topicsCache.set(q.id, set);
    }
    return topicsCache.get(q.id);
}

/** Ответ «спросить всё равно» — отменяет вывод из заметок. */
export const ASK = '_ask';

/**
 * Слова поиска для ответов специалиста на вопросы диагностики: «Сертификат действующий?» —
 * «Нет / истёк» → «сертификат истёк не виден». Ответы, которые ничего не говорят о проблеме
 * («Да, всё в порядке», «Ничего не менялось», «Клиент не знает»), в поиск не идут.
 */
const ANSWER_TERMS = Object.freeze({
    'goal:send': 'отправка отчёта',
    'goal:sign': 'подпись сертификат',
    'goal:login': 'вход в программу кабинет',
    'goal:status': 'статус квитанция',
    'goal:pay': 'подключение продление оплата тариф',
    'goal:edo': 'обмен документами контрагент ЭДО',
    'goal:change': 'изменение реквизитов организации',
    'goal:letter': 'ответ на требование письмо',
    'agency:fns': 'ФНС',
    'agency:pfr': 'СФР ЕФС-1',
    'agency:fss': 'СФР СЭДО больничный',
    'agency:stat': 'Росстат',
    'where:1c': '1С',
    'where:web': 'веб-сервис личный кабинет',
    'cert:no': 'сертификат истёк не виден',
    'signer:proxy': 'МЧД доверенность представитель',
    'changed:pc': 'новый компьютер переустановка',
    'changed:director': 'смена руководителя',
    'changed:requisites': 'смена реквизитов КПП адрес',
    'changed:program': 'обновление программы',
    'letter:yes': 'требование',
    'license:no': 'лицензия тариф истёк',
    'partner:yes': 'ЭДО контрагент',
});

/** Текст для поиска из ответов специалиста (без «Уточнить у клиента» и пропусков). */
export function answerSearchText(answers = {}) {
    const out = [];
    for (const [qid, oid] of Object.entries(answers || {})) {
        const t = ANSWER_TERMS[`${qid}:${oid}`];
        if (t) out.push(t);
    }
    return out.join('. ');
}

/**
 * Что уже известно из заметок: ответы на вопросы диагностики без вопроса клиенту.
 * «Не уходит отчёт в ФНС, ошибка при отправке» → цель — отправка, ведомство — ФНС, ошибка есть.
 * Только однозначные признаки: при сомнении вопрос будет задан.
 */
const EVIDENCE = [
    // Ведомство и канал СФР определяет карточка случая (novice-case.js).
    [
        'error',
        'yes',
        /(?<![\p{L}])(?:ошибк\p{L}*|сбой|отказ\p{L}*|не\s+проход\p{L}*|выда[её]т\s+\p{L}+|пишет\s+что|крит\p{L}*\s+ошибк\p{L}*)(?![\p{L}])/iu,
    ],
    [
        'error',
        'no',
        /(?<![\p{L}])(?:ошибок\s+нет|ошибки\s+нет|без\s+ошибк\p{L}*|никаких\s+ошибок)(?![\p{L}])/iu,
    ],
    [
        'where',
        '1c',
        /(?<![\p{L}])(?:1с|1c|бухгалтери\p{L}*\s+3|бп\s*3|зуп|унф|1с-отч\p{L}*|конфигурац\p{L}*)(?![\p{L}])/iu,
    ],
    [
        'where',
        'web',
        /(?<![\p{L}])(?:веб|онлайн|личн\p{L}*\s+кабинет\p{L}*|лк|браузер\p{L}*|сайт\p{L}*)(?![\p{L}])/iu,
    ],
    [
        'cert',
        'no',
        /(?:сертификат\p{L}*\s+(?:истек|истёк|закончил\p{L}*|просроч\p{L}*|не\s+вид\p{L}*|отозван)|не\s+вид\p{L}*\s+(?:сертификат|токен|носител|рутокен|ключ)|(?:токен|носитель|рутокен|ключ)\p{L}*\s+не\s+(?:вид|определ|подключ)\p{L}*)/iu,
    ],
    [
        'signer',
        'proxy',
        /(?<![\p{L}])(?:доверенност\p{L}*|мчд|по\s+доверенности|представител\p{L}*)(?![\p{L}])/iu,
    ],
    [
        'changed',
        'pc',
        /(?:нов\p{L}*\s+(?:компьютер|ноутбук|пк)|переустанов\p{L}*|сменил\p{L}*\s+(?:компьютер|ноутбук))/iu,
    ],
    [
        'changed',
        'director',
        /(?:смен\p{L}*\s+(?:руководител|директор|гендиректор)|нов\p{L}*\s+(?:руководител|директор))/iu,
    ],
    [
        'changed',
        'requisites',
        /(?:смен\p{L}*\s+(?:адрес|кпп|наименован|юр\.?\s*адрес)|изменил\p{L}*\s+(?:адрес|кпп|наименован))/iu,
    ],
    [
        'changed',
        'program',
        /(?:обновил\p{L}*\s+(?:1с|1c|программ|конфигурац|релиз)|после\s+обновлени\p{L}*)/iu,
    ],
    [
        'before',
        'yes',
        /(?:раньше\s+(?:работал|отправлял|получал|проходил|было\s+нормально)|до\s+этого\s+(?:работал|отправлял)|в\s+прошл\p{L}*\s+(?:раз|квартал|месяц)\s+(?:отправ|работ))/iu,
    ],
    ['before', 'first', /(?:впервые|первый\s+раз|в\s+первый\s+раз|никогда\s+не\s+отправлял)/iu],
    [
        'letter',
        'yes',
        /(?<![\p{L}])(?:требовани\p{L}*|пришло\s+письмо|письмо\s+из|уведомлени\p{L}*\s+о\s+вызове|запрос\s+(?:из|от)\s+(?:налогов|фнс|ифнс|сфр))(?![\p{L}])/iu,
    ],
    [
        'sent',
        'yes',
        /(?:(?:уже\s+)?отправил\p{L}*|нет\s+(?:квитанци|протокол|ответа|извещени)\p{L}*|не\s+приш\p{L}*\s+(?:квитанци|протокол|ответ|извещени)\p{L}*|жд[её]т\s+(?:ответ|протокол|квитанц)\p{L}*|статус\p{L}*\s+отправ)/iu,
    ],
    [
        'sent',
        'no',
        /(?:не\s+(?:уходит|отправляется|может\s+отправить|получается\s+отправить)|не\s+отправл\p{L}*\s+отч)/iu,
    ],
    [
        'license',
        'no',
        /(?:лицензи\p{L}*|тариф\p{L}*)\s+(?:истек|истёк|закончил\p{L}*|не\s+оплач\p{L}*|просроч\p{L}*)|не\s+оплатил\p{L}*/iu,
    ],
    [
        'partner',
        'yes',
        /(?<![\p{L}])(?:контрагент\p{L}*|эдо|упд|счет-фактур\p{L}*|счёт-фактур\p{L}*|роуминг\p{L}*|(?:транспортн\p{L}*\s+)?накладн\p{L}*|э?ттн)(?![\p{L}])/iu,
    ],
    [
        'goal',
        'send',
        /(?:не\s+уходит|отправ\p{L}*\s+(?:отч|деклар|сведен|форм)|сдать\s+отч\p{L}*|не\s+отправля\p{L}*)/iu,
    ],
    ['goal', 'sign', /(?:не\s+подпис\p{L}*|подписать|выбрать\s+сертификат|подпись\s+не)/iu],
    [
        'goal',
        'login',
        /(?:не\s+(?:может\s+)?(?:войти|зайти)|забыл\p{L}*\s+пароль|логин\p{L}*|авторизац\p{L}*)/iu,
    ],
    [
        'goal',
        'pay',
        /(?:продлить|продлени\p{L}*|оплатить|лицензи\p{L}*|подключить\s+(?:тариф|направлени|сервис)|счет\s+на\s+оплату|счёт\s+на\s+оплату)/iu,
    ],
    ['goal', 'letter', /(?:ответить\s+на\s+(?:требование|письмо)|ответ\s+на\s+требование)/iu],
    ['goal', 'change', /(?:изменить\s+(?:реквизит|данные|адрес|кпп)|смена\s+реквизит\p{L}*)/iu],
];

export function inferAnswers(notes) {
    const t = String(notes || '');
    const out = {};
    if (!t.trim()) return out;
    // Карточка случая точнее отдельных признаков: стадия («отправили, статус не меняется»),
    // ведомство и канал, документ. Её выводы — поверх признаков ниже.
    const fromCase = caseAnswers(readCase(t));
    for (const [qid, oid, re] of EVIDENCE) {
        if (out[qid]) {
            // Два разных признака на один вопрос (ФНС и СФР) — неоднозначно: спросим.
            if (out[qid] !== oid && re.test(t) && !(qid === 'error' && oid === 'no'))
                out[qid] = null;
            continue;
        }
        if (out[qid] === null) continue;
        if (re.test(t)) out[qid] = oid;
    }
    // «Ошибок нет» сильнее общего «ошибка».
    if (EVIDENCE.find((e) => e[0] === 'error' && e[1] === 'no')[2].test(t)) out.error = 'no';
    for (const k of Object.keys(out)) if (!out[k]) delete out[k];
    Object.assign(out, fromCase);
    return out;
}

/**
 * Ответы для расчёта: выведенные из заметок, поверх — ответы специалиста;
 * ASK отменяет вывод (специалист хочет спросить клиента сам).
 */
export function mergeAnswers(inferred, answers) {
    const out = { ...inferred };
    for (const [qid, oid] of Object.entries(answers || {})) {
        if (oid === ASK) delete out[qid];
        else out[qid] = oid;
    }
    return out;
}

/** Вопросы клиенту из статьи базы: фразы-вопросы и указания «уточните / спросите / узнайте». */
const ASK_DIRECTIVE_RE =
    /^(?:\d+[.)]\s*)?(?:необходимо\s+|нужно\s+|следует\s+)?(?:уточни(?:те|ть)|спроси(?:те|ть)|узна(?:йте|ть)|запроси(?:те|ть)|выясни(?:те|ть)|попроси(?:те|ть)\s+(?:клиента\s+)?(?:назвать|продиктовать|прочитать|сообщить|проверить))(?![\p{L}])/iu;

/**
 * Фраза из шаблона письма в ведомство или ответа клиенту, а не вопрос клиенту:
 * «Подскажите, было ли наше заявление от 7 апреля обработано вами?».
 */
const LETTER_RE =
    /(?<![\p{L}])(?:вами|наш\p{L}*\s+(?:заявлени|обращени|запрос|письм)\p{L}*|просим|прошу|сообщаем|направляем)(?![\p{L}])|^(?:подскажите|добрый|здравствуйте|уважаем)|(?<![\p{L}])от\s+\d{1,2}[.\s](?:\d{1,2}|\p{L}+)/iu;

export function articleQuestions(text, limit = 3) {
    const out = [];
    const seen = new Set();
    for (const raw of String(text || '').split(/(?<=[.!?])\s+|\n+/)) {
        const s = raw
            .replace(/^[\s•*\-–—]+/, '')
            // Номер следующего пункта списка, прилипший к концу фразы: «…установлен? 2.»
            .replace(/\s+\d{1,2}[.)]$/, '')
            .trim();
        if (s.length < 15 || s.length > 200) continue;
        const isQ =
            /\?$/.test(s) &&
            /(?<![\p{L}])(?:вы|вас|ваш\p{L}*|у\s+клиента|клиент\p{L}*|какой|какая|какие|когда|где|есть\s+ли|был\p{L}*\s+ли|установлен\p{L}*\s+ли|подключ\p{L}*\s+ли)(?![\p{L}])/iu.test(
                s,
            );
        if (!isQ && !ASK_DIRECTIVE_RE.test(s)) continue;
        // Вопросы о фото и скриншотах — не для телефонной линии.
        if (/скрин|снимок|фото|сфотограф|прислать|пришлите|отправьте\s+на\s+почту/i.test(s))
            continue;
        if (LETTER_RE.test(s) || /[«"][^»"]{25,}/.test(s)) continue;
        const key = s
            .toLowerCase()
            .replace(/[^\p{L}\d]+/gu, ' ')
            .trim();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(s.replace(/\s+/g, ' '));
        if (out.length >= limit) break;
    }
    return out;
}

/** Уверенность вывода: «скорее всего», «возможно», «пока не ясно». */
export function confidenceLabel(p) {
    if (p >= 0.7) return 'скорее всего';
    if (p >= 0.4) return 'возможно';
    return 'пока не ясно';
}

/**
 * Чего не хватает в заметках, чтобы помочь клиенту (уточняющие вопросы).
 * @param {string} notes
 * @param {string} topTopic
 */
export function missingFacts(notes, topTopic) {
    return caseAsks(readCase(notes), topTopic).map(({ id, ask, why }) => ({ id, ask, why }));
}

/**
 * Апостериорные вероятности тем: заметки → выводы из заметок (вполсилы) → ответы клиента.
 * @returns {{ posterior: Array<{id:string,label:string,p:number}>, answers: Record<string,string>,
 *   known: Record<string,string> }}
 */
export function diagnose(prior, notes, userAnswers = {}) {
    const kase = readCase(notes);
    const inferred = inferAnswers(notes);
    const known = {};
    for (const [qid, oid] of Object.entries(inferred)) if (!userAnswers[qid]) known[qid] = oid;
    const own = {};
    for (const [qid, oid] of Object.entries(userAnswers)) if (oid !== ASK) own[qid] = oid;
    let posterior = applyAnswers(applyAnswers(prior, known, 0.5), own);
    posterior = anchorAgency(posterior, kase);
    const answers = mergeAnswers(inferred, userAnswers);
    // СФР — с каналом: бывш. ПФР или бывш. ФСС (ответ специалиста важнее заметок).
    const channel = ['pfr', 'fss'].includes(answers.agency) ? answers.agency : kase.channel;
    posterior = posterior.map((x) =>
        x.id === 'sfr'
            ? { ...x, channel: channel || null, label: AGENCY_LABELS[channel || 'sfr'] }
            : x,
    );
    return { posterior, answers, known, case: kase };
}

/**
 * Что проверить по теме: для СФР — по каналу (бывш. ПФР или бывш. ФСС), без пунктов, ответ на
 * которые уже есть в заметках (текст ошибки, форма и период, срок сертификата).
 * @param {{id:string, channel?:string|null}|null|undefined} top
 */
const GENERIC_TOPICS = new Set(['send', 'errors']);
const AGENCY_CHECKLIST = { fns: 'fns', pfr: 'pfr', fss: 'fss', stat: 'stat', other: 'other_gov' };

export function checklistFor(top, kase = null) {
    if (!top || top.id === '_none') return [];
    let list = CHECKLISTS[top.channel || top.id] || CHECKLISTS[top.id] || [];
    // Общая тема («Отправка», «Ошибки»), а ведомство и канал из заметок известны: сначала
    // пункты этого ведомства (ЕФС-1 — бывш. ПФР, СЭДО — бывш. ФСС), затем общие.
    const own =
        kase && GENERIC_TOPICS.has(top.id) ? CHECKLISTS[AGENCY_CHECKLIST[kase.agency]] : null;
    if (own) list = [...own, ...list.filter((x) => !own.includes(x))].slice(0, 7);
    return refineChecklist(list, kase);
}

// ---------------------------------------------------------------------------
// «Что проверить» по этому обращению, а не по теме вообще
// ---------------------------------------------------------------------------

/**
 * Общий пункт темы уместен, только если в обращении есть то, о чём он: пункты об отчёте
 * (форма, период, получатель, протокол) — когда речь об отчёте или отправке; о лицензии —
 * когда о ней или об оплате; о носителе — когда о подписи или носителе. Раньше «согласие на
 * раскрытие налоговой тайны» получало «Проверьте код налогового органа и КПП», а «серт истёк» —
 * пункты о форматно-логическом контроле.
 */
const ITEM_RULES = [
    [
        /отч[её]т|форм\p{L}*\s+и\s+период|код\s+налогов|получател|форматно-логич|протокол|квитанц|статус\s+отправк/iu,
        (c) =>
            c.report ||
            !!c.doc ||
            c.refusal ||
            c.status ||
            c.stage === 'send' ||
            c.stage === 'sent' ||
            c.stage === 'receive',
    ],
    [
        /лиценз|тариф/iu,
        (c) => c.stage === 'renew' || /лиценз|тариф|оплат|продл|сч[её]т(?![\p{L}])/iu.test(c.text),
    ],
    [
        /носител|токен/iu,
        (c) =>
            c.cert === 'notVisible' ||
            c.stage === 'sign' ||
            /токен|носител|рутокен|флешк|ключ|не\s+вид/iu.test(c.text),
    ],
    [/криптопровайдер/iu, (c) => /крипто|csp|подпис|серт|(?<![\p{L}])эп(?![\p{L}])/iu.test(c.text)],
    [/повторяется ли ошибка|на каком шаге возникает ошибка/iu, (c) => c.failure],
    [/доверенност|МЧД|представител/iu, (c) => /доверен|мчд|представител|подписант/iu.test(c.text)],
    [
        /роуминг|контрагент/iu,
        (c) => /контрагент|роуминг|эдо|упд|счет-фактур|счёт-фактур/iu.test(c.text),
    ],
    // Пункты СЭДО (ЭЛН, подписка страхователя, входящий запрос) — только когда о СЭДО речь.
    [
        /ЭЛН|СЭДО|страхователя\s+ФСС|входящий\s+запрос/u,
        (c) => /фсс|сэдо|элн|больничн|пособи|выплат|запрос|страховател/iu.test(c.text),
    ],
    // Поиск сообщения в СЭДО — когда речь о сообщениях, больничных или запросах.
    [
        /найдите\s+сообщение\s+в\s+СЭДО/iu,
        (c) => /сообщ|элн|больничн|запрос|поступ|приход|расшифр|пособи/iu.test(c.text),
    ],
    // Срок ответа на входящий запрос — когда запрос пришёл.
    [/на\s+входящий\s+запрос/iu, (c) => /запрос/iu.test(c.text)],
    // «При отказе …» — только когда отказ или сбой есть.
    [/при\s+отказе/iu, (c) => c.refusal || c.failure],
    // Код налогового органа, КПП, получатель — когда отказ или речь о получателе.
    [
        /код\s+налогов|кпп|код\s+органа|получател/iu,
        (c) =>
            c.refusal ||
            c.failure ||
            /инспекц|кпп|код\p{L}*\s+(?:ифнс|фнс|налог|орган)|получател|маршрут|друг\p{L}*\s+(?:фнс|инспекц|налогов)|смен\p{L}*\s+(?:фнс|инспекц|налогов)/iu.test(
                c.text,
            ),
    ],
    [
        /подключено\s+ли\s+направлени/iu,
        (c) =>
            c.failure ||
            c.stage === 'connect' ||
            /не\s+(?:может|можем|получа\p{L}*|уда\p{L}*)\s+(?:от|на)прав|нет\s+(?:в\s+списке|направлени)|подключ/iu.test(
                c.text,
            ),
    ],
    // Справка о каналах (РСВ в ФНС, травматизм в ЕФС-1) — когда о них речь.
    [/РСВ\s+сда|травматизм/iu, (c) => /рсв|4-?фсс|травматизм|ефс/iu.test(c.text)],
    // Подключение и продление — когда о них, об оплате, договоре или доступе.
    [
        /подключение\s+или\s+продление|оформите\s+заявку/iu,
        (c) =>
            c.stage === 'renew' ||
            c.stage === 'connect' ||
            /подключ|продл|лиценз|тариф|оплат|сотрудник|договор|сч[её]т(?![\p{L}])|доступ/iu.test(
                c.text,
            ),
    ],
    // Квитанция о приёме и срок ответа — к пришедшему требованию или запросу.
    [
        /квитанц\p{L}*\s+о\s+при[её]ме\s+требован|ответ\s+отправляется\s+в\s+установленный/iu,
        (c) => claimIncoming(c),
    ],
];

/** Пришло требование (запрос), и клиенту нужно его принять и ответить. */
function claimIncoming(c) {
    if (!c.docs.some((d) => d.id === 'claim' || d.id === 'fssreq')) return false;
    const t = c.text;
    // Клиент сам отправляет ответ на требование или ждёт требование после отчёта — не о приёме.
    if (
        /(?:отправ\p{L}*|направ\p{L}*)\s+ответ|ответ\p{L}*\s+на\s+(?:требован|запрос)\p{L}*\s+(?:не\s+)?(?:отправ|уш|ушл)/iu.test(
            t,
        )
    )
        return false;
    if (/ответ\p{L}*\s+на\s+(?:требован|запрос)/iu.test(t)) return false;
    // Требования в программе нет (не пришло, не видно) — разбор не о квитанции.
    if (
        /не\s+(?:приход|приш[её]л|пришл|поступ|отобража|вид)\p{L}*\s+(?:\p{L}+\s+)?требован|(?:его|е[её])\s+нет|нет\s+в\s+(?:1с|программ|списк)/iu.test(
            t,
        )
    )
        return false;
    return (
        c.direction === 'in' ||
        /(?:приш[её]л|пришл\p{L}*|поступил\p{L}*|получил\p{L}*)\s+(?:\p{L}+\s+)?(?:требован|запрос)|требовани\p{L}*\s+(?:приш|поступ)|заблокир|блокир/iu.test(
            t,
        )
    );
}

/** Пункт темы применим к обращению (по заметкам; пустые заметки — применимо всё). */
export function itemApplies(text, c) {
    if (!c || c.empty) return true;
    for (const [re, ok] of ITEM_RULES) if (re.test(text) && !ok(c)) return false;
    return true;
}

/**
 * Шаги, которые прямо следуют из фактов в заметках (не из темы): истёкший сертификат,
 * невидимый носитель, смена сертификата, требование без квитанции, известный текст ошибки.
 * @returns {Array<{text:string, src:string, kind:'case'}>}
 */
export function caseSteps(c) {
    if (!c || c.empty) return [];
    const out = [];
    const add = (text, src) => out.push({ text, src, kind: 'case' });
    if (c.cert === 'expired') {
        add(
            'Сертификат истёк: подписать и отправить им нельзя — нужен новый сертификат (перевыпуск по регламенту).',
            'в заметках: сертификат истёк',
        );
        add(
            'Новый сертификат установите и выберите (добавьте) в программе или учётной записи, затем повторите отправку.',
            'в заметках: сертификат истёк',
        );
    } else if (c.cert === 'notVisible') {
        add(
            'Носитель не виден: переподключите его (другой разъём USB) и проверьте, отображается ли сертификат в криптопровайдере.',
            'в заметках: не виден носитель или сертификат',
        );
    } else if (c.cert === 'changed' && (c.failure || c.errorMentioned)) {
        add(
            'Сертификат меняли: новый нужно добавить в программу (учётную запись) и выбирать при подписании — старый больше не подойдёт.',
            'в заметках: сертификат меняли',
        );
    } else if (c.cert === 'renewing' && !PAST_RENEW_RE.test(c.text)) {
        add(
            'Сертификат скоро истекает: оформите перевыпуск заранее, по регламенту, — после окончания срока отправить отчёт будет нельзя.',
            'в заметках: сертификат заканчивается',
        );
    }
    if (c.cert === 'renewing' && PAST_RENEW_RE.test(c.text) && (c.failure || c.stage))
        add(
            'Сертификат перевыпустили: новый нужно выбрать (добавить) в программе или учётной записи — со старым подписать не получится.',
            'в заметках: сертификат перевыпустили',
        );
    if (c.docs.some((d) => d.id === 'claim') && claimIncoming(c))
        add(
            'Проверьте, ушла ли квитанция о приёме требования: без неё налоговая может приостановить операции по счёту.',
            'в заметках: требование',
        );
    if (STUCK_RE.test(c.text) && !c.refusal && !c.errorText)
        add(
            'Статус давно не меняется: обновите статусы (выполните обмен) в программе. Если ответа нет дольше срока, который даёт ведомство, передайте идентификатор отправки по регламенту.',
            'в заметках: статус не меняется',
        );
    if (c.refusal && c.agency && !c.errorText)
        add(
            `Откройте протокол (уведомление) ${AGENCY_LABELS[c.agency] || 'ведомства'} и запишите код и текст ошибки дословно.`,
            'в заметках: отказ',
        );
    return out;
}

/** Отправка «зависла»: статус не меняется, результата нет, «до сих пор». */
const STUCK_RE =
    /статус\p{L}*\s+(?:не\s+(?:меня|обнов)|завис)|завис\p{L}*\s+в\s+статус|до\s+сих\s*(?:пор)?|результат\p{L}*\s+(?:обработки\s+)?нет|нет\s+результат|(?:виси|висят|повис)\p{L}*\s+(?:в\s+)?(?:«|")?(?:отправлен|принят|в\s+обработк)|принят\p{L}*\s+в\s+обработку\s+(?:уже\s+)?давно/iu;

/** «Перевыпустили», «продлили сертификат» — уже сделано, не «скоро истекает». */
const PAST_RENEW_RE =
    /(?:перевыпуст|перевыпуска|продлил|продлева|выпустил|получил)\p{L}*\s+(?:\p{L}+\s+)?(?:серт|эп|кэп|подпис)|(?:серт|эп|кэп)\p{L}*\s+(?:перевыпуст|перевыпуска|продлил|продлева)/iu;

/**
 * Порог уверенности совпадения симптома из графа знаний (score queryGraph: доля совпавших
 * слов симптома с весами × доверие к источнику). Совпадение кода или текста ошибки — уверенное
 * при любом балле. На реальных обращениях: 0,68 — дословная ошибка из заметок, 0,57–0,62 —
 * похожие слова в другом контексте (ошибка СЭДО при добавлении сертификата).
 */
export const CAUSE_STEP_MIN = 0.65;
/** Порог для связи, найденной только в переписках (без статьи, регламента, алгоритма). */
export const CHAT_CAUSE_MIN = 0.9;
const CHAT_SOURCES = new Set(['chat', 'colleague', 'dialog']);
const chatOnly = (c) => !!c.sources?.length && c.sources.every((x) => CHAT_SOURCES.has(x.kind));
/** Слова, которые описывают сам сбой, а не то, с чем он случился («не удалось определить …»). */
const SYMPTOM_WORDS_RE =
    /^(?:(?:не|нет|при|для)$|удал|удает|удаёт|опред|найти|найде|ошибк|ошибо|возни|появл|выход|выдае|выдаё|пишет|прохо|отобр|видн|может|можно|прои|прич|после|перед|также|была|было|были|есть|этом|этот|этой|когда|котор|своей|свои)/u;
/** Основы «объекта» симптома: организация, сертификат, отчёт… — всё, кроме слов о сбое. */
const objectStems = (t) =>
    new Set(
        (
            String(t)
                .toLowerCase()
                .replace(/ё/g, 'е')
                .match(/[\p{L}\d]{3,}/gu) || []
        )
            .filter((w) => !SYMPTOM_WORDS_RE.test(w))
            .map((w) => w.slice(0, 5)),
    );
/**
 * Симптом из графа совпал по словам о сбое, но не о том, с чем он: «организацию клиента
 * определить не удалось» и «не удалось определить сертификат получателя» — разные ошибки.
 * Нужна хотя бы треть основ объекта в заметках (и не меньше одной).
 */
export function causeObjectFits(symptom, notes) {
    const obj = objectStems(symptom);
    if (!obj.size || !notes) return true;
    const n = objectStems(notes);
    let hit = 0;
    for (const s of obj) if (n.has(s)) hit++;
    return hit >= Math.max(1, Math.ceil(obj.size / 3));
}
/** «Симптом» в виде вопроса («какой … во фреше?») — не описание ошибки, а реплика из чата. */
const QUESTION_SYMPTOM_RE =
    /\?|^(?:а\s+)?(?:как|какой|какая|какие|каким|почему|зачем|где|можно\s+ли|подскаж)(?![\p{L}])/iu;

const clipStep = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/**
 * Действия из базы — отдельными шагами: в статьях шаги часто слиты в одну строку
 * («Проверьте … 2. Запустите …»).
 */
export function splitSteps(actions) {
    const out = [];
    for (const a of actions || []) {
        const t = String(a).replace(/\s+/g, ' ').trim();
        for (const part of t.split(/\s+(?=\d{1,2}[.)]\s+\p{Lu})/u)) {
            const x = part.replace(/^\d{1,2}[.)]\s+/, '').trim();
            if (x.length >= 8) out.push(x);
        }
    }
    return out;
}

/** Основы слов (первые 5 букв) — для сравнения пунктов плана между собой. */
const stemsOf = (t) =>
    new Set(
        (
            String(t)
                .toLowerCase()
                .replace(/ё/g, 'е')
                .match(/[\p{L}\d]{4,}/gu) || []
        ).map((w) => w.slice(0, 5)),
    );
/** Пункт темы повторяет уже стоящий в плане шаг (общие основы слов). */
function overlaps(text, items) {
    const a = stemsOf(text);
    if (!a.size) return false;
    return items.some((x) => {
        const b = stemsOf(x.text);
        let n = 0;
        for (const s of a) if (b.has(s)) n++;
        return n / Math.min(a.size, b.size || 1) >= 0.5;
    });
}

/**
 * «Что проверить» для этого обращения:
 *  1) шаги из фактов в заметках (caseSteps);
 *  2) действия из графа «ошибка → причина → что делать», если симптом совпал уверенно
 *     (решения из вашей базы и переписок; уже испробованное по заметкам не повторяется);
 *  3) общие пункты темы — только применимые (itemApplies) и только при уверенной теме;
 *     при конкретных шагах — не больше двух, ниже них.
 * Ничего уверенного — пустой список: лучше задать вопрос, чем показать пункты невпопад.
 * @param {{id:string, p?:number, channel?:string|null}|null} top
 * @param {ReturnType<typeof readCase>|null} kase
 * @param {{ causes?: Array<{symptom:string, actions:string[], score:number, tried?:string[]}>,
 *   max?: number }} [opts]
 * @returns {Array<{text:string, src?:string, kind:'case'|'cause'|'topic', cause?:string}>}
 */
export function caseChecklist(top, kase, { causes = [], solution = null, max = 6 } = {}) {
    const out = [];
    const seen = new Set();
    const key = (t) =>
        t
            .toLowerCase()
            .replace(/[^\p{L}\p{N}]+/gu, ' ')
            .trim();
    const push = (item) => {
        const k = key(item.text);
        if (!k || seen.has(k) || out.length >= max) return;
        seen.add(k);
        out.push(item);
    };
    for (const s of caseSteps(kase)) push(s);
    // Решение из статьи, которая точно про это обращение (novice-solution.js): её шаги — по
    // порядку, с источником; остальные шаги статьи — по ссылке на неё.
    const solDoc = solution?.key ? docOf(solution.key) : '';
    if (solution?.steps?.length) {
        const src = `из статьи «${clipStep(solution.title, 70)}»${solution.old ? ' (статья помечена устаревшей)' : ''}`;
        solution.steps.forEach((text, i) =>
            push({
                text,
                src: i === 0 ? src : '',
                kind: 'article',
                key: solution.key,
                ...(i === solution.steps.length - 1 && solution.more
                    ? { more: solution.more }
                    : {}),
            }),
        );
    }
    const strong = (causes || [])
        .filter(
            (c) =>
                c &&
                c.actions?.length &&
                (c.why?.includes('код ошибки') ||
                    c.why?.includes('текст ошибки') ||
                    // Связь только из переписок короче и шумнее статьи: по одним словам
                    // симптома — лишь при почти полном совпадении («не удалось определить …»
                    // совпадает и с ошибкой сертификата, и с внутренней процедурой CRM).
                    ((c.score || 0) >= (chatOnly(c) ? CHAT_CAUSE_MIN : CAUSE_STEP_MIN) &&
                        causeObjectFits(c.symptom, kase?.text))) &&
                !QUESTION_SYMPTOM_RE.test(String(c.symptom || '').trim()) &&
                // Та же статья, что уже дала шаги плана, — не повторяется.
                !(solDoc && (c.sources || []).some((x) => docOf(x.key) === solDoc)),
        )
        .slice(0, solution?.steps?.length ? 1 : 2);
    strong.forEach((c, i) => {
        const tried = new Set((c.tried || []).map(key));
        const src = `решение из базы: ${clipStep(String(c.symptom).replace(/\s+/g, ' '), 70)}`;
        for (const a of splitSteps(c.actions).slice(0, i === 0 ? 3 : 2)) {
            const text = clipStep(a.charAt(0).toUpperCase() + a.slice(1), 260);
            if (text.length < 8 || tried.has(key(text))) continue;
            push({ text, src, kind: 'cause', cause: c.id });
        }
    });
    const specific = out.length;
    const sure = top && top.id !== '_none' && (top.p == null || top.p >= 0.5 || !specific);
    if (sure) {
        const room = specific >= 2 ? 2 : specific ? 3 : Math.min(max, 4);
        let n = 0;
        for (const text of checklistFor(top, kase)) {
            if (n >= room) break;
            if (!itemApplies(text, kase)) continue;
            // Срок сертификата уже разобран шагами из заметок; повтор шага плана — тоже.
            if (kase?.cert && /срок действия сертификата|новый сертификат/i.test(text)) continue;
            if (overlaps(text, out)) continue;
            // Ошибку уже узнали (решение из базы по ней) — просить прочитать её незачем.
            if (strong.length && /текст ошибки дословно/i.test(text)) continue;
            const before = out.length;
            push({ text, kind: 'topic' });
            if (out.length > before) n += 1;
        }
    }
    return out;
}

/**
 * Вопрос из статьи, ответ на который уже есть в заметках, не задаётся: текст ошибки, ИНН,
 * ведомство, период, номер больничного или запроса.
 */
export function askKnown(ask, kase) {
    if (!kase || kase.empty) return false;
    const a = String(ask || '');
    if (kase.errorText && /ошибк|текст\s+(?:сообщ|уведом)|что\s+(?:пишет|выда)/i.test(a))
        return true;
    if (kase.inn && /(?<![\p{L}])инн(?![\p{L}])/iu.test(a)) return true;
    if (kase.agency && kase.agency !== 'sfr' && /ведомств|куда\s+(?:отправ|сда|направ)/i.test(a))
        return true;
    if (kase.period && /период|за\s+какой\s+(?:квартал|месяц|год)/i.test(a)) return true;
    if (kase.ids && /номер\s+(?:больничн|элн|запрос|требован)/i.test(a)) return true;
    if (kase.doc && /как(?:ой|ую)\s+(?:отч[её]т|форм|документ)/i.test(a)) return true;
    return false;
}

const AGENCY_TOPIC = {
    fns: 'fns',
    pfr: 'sfr',
    fss: 'sfr',
    sfr: 'sfr',
    stat: 'stat',
    other: 'other_gov',
};

/**
 * Ведомство или канал названы прямо (СЭДО, ЕФС-1, ФНС), а модель тем увела вероятность в
 * тему, о которой в заметках ни слова (например, «МЧД» по слову «УП»), — тема ведомства
 * поднимается. Слово из словаря темы надёжнее выученных связей.
 */
function anchorAgency(posterior, c) {
    const t = AGENCY_TOPIC[c.agency];
    if (!t) return posterior;
    const top = posterior[0];
    const mine = posterior.find((x) => x.id === t);
    if (!top || !mine || top.id === t || mine.p >= 0.35) return posterior;
    const hit = new Set(classifyText(c.text).topics);
    if (hit.has(top.id)) return posterior;
    const boosted = posterior.map((x) => ({ ...x, p: x.id === t ? x.p * 6 : x.p }));
    const sum = boosted.reduce((a, x) => a + x.p, 0);
    return boosted.map((x) => ({ ...x, p: x.p / sum })).sort((a, b) => b.p - a.p);
}

/** Подпись ответа: «Куда отправляется отчёт? — ФНС» → «Ведомство: ФНС». */
export const QUESTION_SHORT = Object.freeze({
    goal: 'Цель',
    error: 'Ошибка на экране',
    agency: 'Ведомство',
    where: 'Где работает',
    cert: 'Сертификат',
    signer: 'Подписывает',
    changed: 'Что менялось',
    before: 'Раньше получалось',
    letter: 'Требование или письмо',
    sent: 'Отчёт отправлен',
    license: 'Тариф',
    partner: 'Обмен с контрагентом',
});
