'use strict';

/**
 * Какая модель ИИ сейчас загружена: паспорт модели из хранилища браузера и проверка работой.
 *
 * Модель могла быть загружена давно — прежней версией приложения, без даты и с именем «BERT».
 * Поэтому она узнаётся по самому содержимому: заголовку файла, размерам слоёв и контрольной
 * сумме, а не по записи «что загружали». Файл, который не читается, — это не «модели нет»:
 * паспорт называет причину.
 */

/** Встроенная модель этой версии приложения (assets/novice-model/e5-ru.bin). */
export const BUILTIN_MODEL = Object.freeze({
    name: 'multilingual-e5-small',
    bytes: 36280080,
    sha256: '838dd37baca5642c9c1ce1d1b95790842354c15c545b217759d09f76ff93bc17',
    hidden: 384,
    layers: 12,
    vocab: 34019,
});

const MAGIC = 0x4e564254; // «NVBT»

/**
 * Заголовок файла модели без загрузки весов. null — это не файл модели.
 * @param {ArrayBuffer} buf
 */
export function readModelHeader(buf) {
    if (!buf || buf.byteLength < 8) return null;
    const dv = new DataView(buf);
    if (dv.getUint32(0, true) !== MAGIC) return null;
    const len = dv.getUint32(4, true);
    if (len > buf.byteLength - 8) return null;
    try {
        const { vocab, tensors, ...head } = JSON.parse(
            new TextDecoder().decode(new Uint8Array(buf, 8, len)).replace(/\0+$/, ''),
        );
        const end = (tensors || []).reduce(
            (m, t) => Math.max(m, t.offset + t.length * (t.kind === 'i8' ? 1 : 4)),
            0,
        );
        return {
            format: head.format || '',
            name: head.name || '',
            license: head.license || '',
            hidden: head.hidden || 0,
            layers: head.layers || 0,
            heads: head.heads || 0,
            vocab: head.vocabSize || vocab?.length || 0,
            maxPos: head.maxPos || 0,
            pooling: head.pooling || '',
            /** Весь ли файл на месте (обрыв записи — веса короче, чем обещает заголовок). */
            complete: buf.byteLength >= 8 + len + end,
        };
    } catch {
        return null;
    }
}

/**
 * Известные русские модели BERT, которые советовала прежняя версия помощника или часто берут:
 * [размер вектора, слои, словарь] → имя. Имя в config.json есть не всегда.
 */
const KNOWN = [
    [312, 3, 83828, 'rubert-tiny2'],
    [312, 3, 29564, 'rubert-tiny'],
    [768, 12, 55083, 'LaBSE-en-ru'],
    [768, 12, 119547, 'rubert-base-cased'],
    [1024, 24, 120138, 'ruBERT-large'],
];

const NO_NAME = 'Модель BERT без имени';
const same = (m, b) => m.hidden === b.hidden && m.layers === b.layers && m.vocab === b.vocab;

/**
 * Имя модели для показа. Имя-заглушка «BERT» (в config.json имени не было) уточняется по
 * размерам: «похоже на rubert-tiny2».
 * @param {{name?:string, hidden:number, layers:number, vocab:number}|null} m
 * @returns {{name:string, guessed:boolean}}
 */
export function modelName(m) {
    if (!m) return { name: '', guessed: false };
    const own = String(m.name || '').trim();
    if (own && !/^(?:bert|model|model\.safetensors)$/i.test(own))
        return { name: own, guessed: false };
    const k = KNOWN.find(([h, l, v]) => h === m.hidden && l === m.layers && v === m.vocab);
    return k ? { name: k[3], guessed: true } : { name: NO_NAME, guessed: false };
}

/**
 * Что за модель и что с ней делать.
 * @param {object|null} info сведения работающей модели (engine.info)
 * @returns {'none'|'builtin'|'builtin-old'|'own'}
 */
export function modelKind(info) {
    if (!info) return 'none';
    if (!info.builtin) return 'own';
    return info.bytes === BUILTIN_MODEL.bytes && same(info, BUILTIN_MODEL)
        ? 'builtin'
        : 'builtin-old';
}

/**
 * Слабее ли своя модель встроенной: меньше слоёв и короче вектор — грубее различает смысл.
 * Только по размерам, без догадок о качестве обучения.
 */
export const weakerThanBuiltin = (info) =>
    !!info &&
    !info.builtin &&
    info.layers < BUILTIN_MODEL.layers &&
    info.hidden <= BUILTIN_MODEL.hidden;

/** Короткая подпись для шапки помощника. */
export function modelChip({ info, busy = false, error = '', disabled = false }) {
    if (busy) return { text: 'ИИ: подключается', tone: 'busy' };
    if (info) {
        const { name } = modelName(info);
        const short = info.builtin ? 'E5' : name === NO_NAME ? 'своя модель' : name;
        return { text: `ИИ: ${short}`, tone: 'ok' };
    }
    if (error) return { text: 'ИИ: не работает', tone: 'warn' };
    return { text: disabled ? 'ИИ выключен' : 'ИИ не загружен', tone: 'off' };
}

/**
 * Проверка смысла: вопрос, фраза о том же другими словами и посторонняя. Модель понимает
 * русский, если близкая фраза ближе посторонней.
 */
export const PROBES = Object.freeze([
    [
        'компьютер не видит флешку с подписью',
        'Ключевой носитель не обнаружен',
        'Как распечатать квитанцию об оплате',
    ],
    [
        'срок действия ключа закончился',
        'Сертификат истёк, нужен новый',
        'Отправка отчёта в статистику',
    ],
    [
        'забыл пароль, не могу зайти',
        'Восстановление доступа к учётной записи',
        'Добавление контрагента в справочник',
    ],
    [
        'отчёт завис и ответа нет',
        'Долго нет квитанции о приёме, статус не меняется',
        'Установка принтера',
    ],
]);

const dot = (a, b) => {
    let d = 0;
    for (let i = 0; i < a.length; i++) d += a[i] * b[i];
    return d;
};

/**
 * Проверить модель делом: посчитать векторы и сравнить близость.
 * @param {(texts:string[], kind:'query'|'passage') => Promise<Float32Array[]>} embed
 * @param {() => number} [now]
 */
export async function probeModel(embed, now = () => performance.now()) {
    const t0 = now();
    const q = await embed(
        PROBES.map((p) => p[0]),
        'query',
    );
    const d = await embed(
        PROBES.flatMap((p) => [p[1], p[2]]),
        'passage',
    );
    const ms = now() - t0;
    const rows = PROBES.map(([ask, near, far], i) => {
        const a = dot(q[i], d[2 * i]);
        const b = dot(q[i], d[2 * i + 1]);
        return { ask, near, far, nearSim: a, farSim: b, ok: Number.isFinite(a) && a > b };
    });
    const passed = rows.filter((r) => r.ok).length;
    return {
        rows,
        passed,
        total: rows.length,
        msPerText: ms / (PROBES.length * 3),
        ok: passed >= rows.length - 1,
    };
}

/**
 * Вывод паспорта одной фразой: что хранится, совпадает ли с моделью приложения.
 * @param {{stored:boolean, readable:boolean, error?:string, bytes?:number, sha256?:string|null,
 *   header?:object|null}} r отчёт фонового потока (op: 'inspect')
 */
export function storageVerdict(r) {
    if (!r?.stored) return { ok: false, text: 'В браузере модели нет' };
    if (!r.header) return { ok: false, text: 'Файл в браузере повреждён: это не модель' };
    if (!r.header.complete)
        return { ok: false, text: 'Файл в браузере повреждён: записан не целиком' };
    if (!r.readable) return { ok: false, text: `Файл есть, но не читается: ${r.error}` };
    if (r.sha256 && r.sha256 === BUILTIN_MODEL.sha256)
        return { ok: true, text: 'Файл целый и совпадает с моделью приложения' };
    if (r.header.name === BUILTIN_MODEL.name && r.sha256)
        return { ok: false, text: 'Файл отличается от модели приложения' };
    return { ok: true, text: 'Файл целый' };
}
