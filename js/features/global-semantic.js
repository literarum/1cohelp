'use strict';

/**
 * Семантический слой глобального поиска в шапке.
 * Основной (индексный) поиск остаётся как есть; этот слой берёт тексты записей
 * (алгоритмы, ссылки 1С, закладки/заметки, регламенты, внешние ресурсы), строит из них
 * семантический индекс (синонимы, опечатки, выученные связи) и находит то, что индекс токенов
 * не нашёл. Результаты помечаются «по смыслу» и объясняются.
 */
import { runHeavy } from '../services/background.js';
import { yieldToMain } from '../utils/yield.js';
import { SemanticIndex, docsSignature } from './semantic-engine.js';

// Всё, что индексируется токенами и открывается из поиска (кроме служебных настроек).
const STORES = ['links', 'bookmarks', 'reglaments', 'extLinks', 'blacklistedClients', 'reminders'];
/*
 * Корпус живёт, пока не изменились данные: каждая запись в индекс поиска вызывает
 * invalidateGlobalSemanticCorpus(), а версия хранилищ (deps.version) ловит записи в обход индекса.
 * Раньше корпус устаревал через 15 с, и почти каждый поиск после паузы заново читал все записи из
 * IndexedDB, вычищал HTML и строил индекс — на большой базе это 0,5–1,5 с до первых результатов.
 * Раз в REVALIDATE_MS корпус перепроверяется в фоне (в простое), а поиск идёт по готовому.
 */
const REVALIDATE_MS = 5 * 60 * 1000;
const MAX_FIELD_CHARS = 6000;

let corpus = null; // { at, sig, index, refs: Map<string,{store,id,item}> }
let building = null;

function toFields(textsByField) {
    const entries = Object.entries(textsByField || {}).filter(([, v]) => typeof v === 'string' && v);
    const titleKeys = entries.filter(([k]) => /^(title|name|organizationName|h\d)$/.test(k));
    const rest = entries.filter(([k]) => !/^(title|name|organizationName|h\d)$/.test(k));
    const fields = [];
    const title = titleKeys.map(([, v]) => v).join(' ');
    fields.push({ text: title, weight: 3 });
    const body = rest.map(([, v]) => v).join(' \n ');
    fields.push({ text: body.length > MAX_FIELD_CHARS ? body.slice(0, MAX_FIELD_CHARS) : body, weight: 1 });
    return fields;
}

/**
 * @param {{ getAll:(s:string)=>Promise<any[]>, getOne:(s:string,k:string)=>Promise<any>, getText:(s:string,item:any)=>Record<string,string> }} deps
 */
async function loadDocs(deps) {
    const docs = [];
    const refs = new Map();
    // Имена прикреплённых PDF ищутся вместе с записью-владельцем.
    const pdfNames = new Map();
    try {
        const pdfs = (await deps.getAll('pdfFiles')) || [];
        const storeOf = { bookmark: 'bookmarks', algorithm: 'algorithms', reglament: 'reglaments' };
        for (const p of pdfs) {
            const st = p && storeOf[p.parentType];
            if (!st || typeof p.filename !== 'string') continue;
            const k = `${st}:${p.parentId}`;
            const name = p.filename.replace(/\.pdf$/i, '').replace(/[_.-]+/g, ' ');
            pdfNames.set(k, `${pdfNames.get(k) || ''} ${name}`.trim());
        }
    } catch {
        /* без вложений */
    }
    const add = (store, id, item) => {
        const key = `${store}:${id}`;
        const texts = { ...deps.getText(store, item) };
        if (pdfNames.has(key)) texts.attachments = pdfNames.get(key);
        const fields = toFields(texts);
        if (!fields[0].text && !fields[1].text) return;
        docs.push({ id: key, fields });
        refs.set(key, { store, id: String(id), item });
    };
    for (const store of STORES) {
        try {
            const items = (await deps.getAll(store)) || [];
            for (const it of items) if (it && it.id !== undefined) add(store, it.id, it);
        } catch {
            /* хранилище недоступно — пропускаем */
        }
    }
    try {
        const container = await deps.getOne('algorithms', 'all');
        const data = container && container.data;
        if (data) {
            if (data.main) add('algorithms', 'main', { ...data.main, id: 'main' });
            for (const k of Object.keys(data)) {
                if (k === 'main' || !Array.isArray(data[k])) continue;
                for (const a of data[k]) if (a && a.id) add('algorithms', a.id, a);
            }
        }
    } catch {
        /* нет алгоритмов */
    }
    return { docs, refs };
}

export function invalidateGlobalSemanticCorpus() {
    corpus = null;
}

function corpusVersion(deps) {
    try {
        return typeof deps.version === 'function' ? String(deps.version()) : '';
    } catch {
        return '';
    }
}

function buildCorpus(deps) {
    if (building) return building;
    const ver = corpusVersion(deps);
    building = (async () => {
        const { docs, refs } = await loadDocs(deps);
        const sig = docsSignature(docs);
        if (corpus && corpus.sig === sig) {
            corpus.at = Date.now();
            corpus.ver = ver;
            corpus.refs = refs;
            return corpus;
        }
        const index = await SemanticIndex.build(docs, {}, yieldToMain);
        corpus = { at: Date.now(), ver, sig, index, refs };
        return corpus;
    })();
    const done = building;
    done.then(
        () => {
            if (building === done) building = null;
        },
        () => {
            if (building === done) building = null;
        },
    );
    return done;
}

function revalidateInBackground(deps) {
    if (building) return;
    // При ошибке остаётся прежний корпус.
    void runHeavy('search.semantic', () => buildCorpus(deps), {
        idle: { quietMs: 800, maxWaitMs: 5000 },
    });
}

async function getCorpus(deps) {
    if (corpus && corpus.ver === corpusVersion(deps)) {
        if (Date.now() - corpus.at >= REVALIDATE_MS) {
            corpus.at = Date.now(); // одна фоновая перепроверка на период
            revalidateInBackground(deps);
        }
        return corpus;
    }
    return buildCorpus(deps);
}

/**
 * @returns {Promise<{ hits: Array<{ref:{store:string,id:string,item:any}, score:number, why:string[], exact:boolean}>, suggestion: string|null }>}
 */
export async function semanticGlobalSearch(query, deps, limit = 30) {
    const c = await getCorpus(deps);
    if (!c.index.size) return { hits: [], suggestion: null };
    const res = c.index.search(query, { limit });
    const top = res.hits.length ? res.hits[0].score : 0;
    const hits = res.hits
        .filter((h) => h.score >= top * 0.2)
        .map((h) => ({ ref: c.refs.get(h.id), score: h.score, why: h.why, exact: h.exact }))
        .filter((h) => h.ref);
    return { hits, suggestion: res.suggestion || null };
}
