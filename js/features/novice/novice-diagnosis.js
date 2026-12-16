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
        /** тема → Map(признак → вес) */
        this.counts = new Map();
        /** тема → сумма весов признаков */
        this.totals = new Map();
        /** тема → число документов */
        this.docs = new Map();
        this.vocab = new Set();
        this.trainedOn = 0;
    }

    topicIds() {
        return [...activeTopics().map((t) => t.id), NONE];
    }

    addDoc(topicsOfDoc, feats, weight) {
        for (const t of topicsOfDoc) {
            let m = this.counts.get(t);
            if (!m) this.counts.set(t, (m = new Map()));
            for (const f of feats) {
                m.set(f, (m.get(f) || 0) + weight);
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
        // Встроенные знания — до калибровки: температура подбирается уже для общей модели.
        if (opts.base) this.absorb(opts.base);
        const unlabeled = [];
        const labeled = [];
        for (const item of items) {
            const s = String((typeof item === 'string' ? item : item?.text) || '');
            const weight = typeof item === 'object' && item?.weight > 0 ? item.weight : 1;
            if (s.length < 6) continue;
            const feats = this.feats(s);
            if (!feats.size) continue;
            const topics = this.topicsOf(s);
            this.trainedOn++;
            if (topics.length) labeled.push({ topics, feats, weight });
            else unlabeled.push(feats);
        }
        const heldOut = [];
        labeled.forEach((d, i) => {
            if (opts.calibrate !== false && labeled.length >= 140 && i % 7 === 3) heldOut.push(d);
            else this.addDoc(d.topics, d.feats, d.weight / d.topics.length);
        });
        if (heldOut.length) {
            this.calibrate(heldOut);
            for (const d of heldOut) this.addDoc(d.topics, d.feats, d.weight / d.topics.length);
        }
        // Немного «прочего», чтобы модель умела сказать «тема не ясна».
        for (const feats of unlabeled.slice(0, 2000)) this.addDoc([NONE], feats, 0.3);
        if (opts.selfTrain !== false && this.vocab.size) {
            // Самообучение: уверенно распознанные неразмеченные тексты добавляются с весом 0,5.
            for (const feats of unlabeled.slice(0, 6000)) {
                const post = this.posteriorFromFeatures(feats);
                const top = post[0];
                if (top && top.id !== NONE && top.p >= 0.85) this.addDoc([top.id], feats, 0.5);
            }
        }
        return this;
    }

    /**
     * Подбор температуры по отложенным текстам: минимум лог-потерь, где верный ответ — любая
     * из тем словаря. Заодно считаются точность и ошибка калибровки (ECE, 10 корзин).
     */
    calibrate(heldOut) {
        // Правдоподобия не зависят от температуры — считаются один раз, перебор дешёвый.
        const ids = this.topicIds();
        const scored = heldOut.map((d) => ({ ...this.scores(d.feats), topics: d.topics }));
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
     * Добавить встроенные знания (снимок модели, обученной на эталонной базе): модель сразу
     * узнаёт темы и на новой пустой базе, а своя база пользователя дополняет её. Если своих
     * данных для калибровки мало — берётся калибровка из снимка.
     */
    absorb(snap) {
        if (!snap?.counts) return this;
        const vocab = Array.isArray(snap.vocab) ? snap.vocab : null;
        for (const [t, o] of Object.entries(snap.counts)) {
            let m = this.counts.get(t);
            if (!m) this.counts.set(t, (m = new Map()));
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
                label: 'Да, есть текст ошибки',
                w: { errors: 3, sign: 1.2, send: 1.2 },
                tip: 'Запишите текст ошибки в заметки дословно — по нему поиск найдёт решение.',
            },
            { id: 'no', label: 'Ошибки нет', w: { errors: 0.5 } },
        ],
    },
    {
        id: 'agency',
        ask: 'Куда отправляется отчёт?',
        hint: 'У каждого ведомства свои форматы, сроки и протоколы.',
        options: [
            { id: 'fns', label: 'ФНС', w: { fns: 3, send: 1.2 } },
            { id: 'sfr', label: 'СФР (ПФР, ФСС)', w: { sfr: 3, send: 1.2 } },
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
    sfr: [
        'Уточните форму (ЕФС-1, РСВ, больничные) и период.',
        'Проверьте регистрационный номер страхователя и получателя.',
        'При отказе посмотрите протокол проверки СФР.',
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
        'Попросите текст ошибки дословно или снимок экрана.',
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
 */
export function applyAnswers(prior, answers) {
    const ids = prior.map((x) => x.id);
    const post = new Map(prior.map((x) => [x.id, x.p]));
    for (const [qid, oid] of Object.entries(answers || {})) {
        const q = QUESTIONS.find((x) => x.id === qid);
        const oi = q?.options.findIndex((o) => o.id === oid) ?? -1;
        if (!q || oi < 0) continue;
        const lik = answerLikelihoods(q, ids);
        for (const t of ids) post.set(t, post.get(t) * lik.get(t)[oi]);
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
export function nextQuestion(posterior, answers = {}) {
    const ids = posterior.map((x) => x.id);
    const pr = posterior.map((x) => x.p);
    const h0 = entropy(pr);
    let best = null;
    for (const q of QUESTIONS) {
        if (answers[q.id]) continue;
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
        const gain = h0 - expected;
        if (!best || gain > best.gain + 1e-9) best = { question: q, gain };
    }
    if (!best || best.gain < 0.02) return null;
    return best;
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
    const t = String(notes || '');
    const low = t.toLowerCase();
    const out = [];
    if (!/(?<!\d)(\d{10}|\d{12})(?!\d)/.test(t))
        out.push({ id: 'inn', ask: 'Подскажите, пожалуйста, ИНН организации.' });
    if (
        /ошибк|не работа|не отправ|не подпис|сбой|отказ/.test(low) &&
        !/["«].{6,}["»]|текст ошибки|ошибка:/.test(low)
    )
        out.push({
            id: 'errtext',
            ask: 'Уточните, пожалуйста, текст ошибки дословно или пришлите снимок экрана.',
        });
    if (
        ['send', 'fns', 'sfr', 'stat', 'claims'].includes(topTopic) &&
        !/(20\d\d|квартал|месяц|год|период|\d\s?кв)/.test(low)
    )
        out.push({ id: 'period', ask: 'Уточните, пожалуйста, какой отчёт и за какой период.' });
    if (topTopic === 'sign' && !/сертификат|токен|носител|рутокен|джакарт/.test(low))
        out.push({
            id: 'cert',
            ask: 'Подскажите, какой сертификат используется и подключён ли носитель?',
        });
    return out;
}
