'use strict';

/** Секция «Анимация загрузки» во вкладке «Движение» студии оформления + предпросмотр. */

import { readOverlaySettings, writeOverlaySettings } from './overlay-settings.js';
import { createOverlayRenderer } from './renderer-factory.js';

const FIELDS = {
    overlayStyle: 'style',
    overlayDuration: 'duration',
    overlayFinale: 'finale',
    overlayPalette: 'palette',
};

function sync(root) {
    const s = readOverlaySettings();
    for (const [name, key] of Object.entries(FIELDS)) {
        root.querySelectorAll(`input[name="${name}"]`).forEach((i) => {
            i.checked = i.value === s[key];
        });
    }
    // Длительность, финал и цвета относятся к «Сверхновой» и «Космосу» — для calm приглушаем.
    const cosmic = s.style !== 'calm';
    root.querySelectorAll('.ac-overlay-cosmic-only').forEach((fs) => {
        fs.disabled = !cosmic;
        fs.classList.toggle('is-inactive', !cosmic);
        fs.title = cosmic ? '' : 'Доступно для стилей «Сверхновая» и «Космос»';
    });
}

const CALM_MARKUP = `
    <canvas></canvas>
    <div class="lo-calm" aria-hidden="true">
        <svg class="lo-calm__mark" viewBox="0 0 64 64" focusable="false">
            <rect class="lo-calm__tile" x="2" y="2" width="60" height="60" rx="16" />
            <circle class="lo-calm__track" cx="32" cy="32" r="15" />
            <circle class="lo-calm__arc" cx="32" cy="32" r="15" />
        </svg>
        <div class="lo-calm__title">Copilot 1СО</div>
        <div class="lo-calm__subtitle">Ваш надежный второй пилот</div>
    </div>
    <div class="loading-text">Загрузка</div>
    <div class="progress-indicator-container">
        <div class="progress-bar-line-track"><div class="progress-bar-line"></div></div>
        <div class="progress-meta"><span class="loading-phase">Загрузка данных</span><span class="progress-percentage-text">0%</span></div>
    </div>`;

/** Полноэкранный предпросмотр: ~3 с работы и финал по текущим настройкам. */
export function playOverlayPreview() {
    if (document.getElementById('overlayPreviewLayer')) return;
    const style = readOverlaySettings().style;
    const root = document.documentElement;
    const prevStyleAttr = root.dataset.loadingOverlayStyle;
    root.dataset.loadingOverlayStyle = style;
    const layer = document.createElement('div');
    layer.id = 'overlayPreviewLayer';
    layer.setAttribute('role', 'presentation');
    layer.dataset.style = style;
    layer.innerHTML =
        (style === 'calm' ? CALM_MARKUP : '<canvas></canvas>') +
        '<button type="button" class="ovp-skip">Пропустить</button>';
    document.body.appendChild(layer);
    const renderer = createOverlayRenderer(layer.querySelector('canvas'), style);
    renderer.setTheme(root.classList.contains('dark') ? 'dark' : 'light');
    renderer.start();
    // Имитация прогресса: полоса calm и разгон сцены «Сверхновой».
    const bar = layer.querySelector('.progress-bar-line');
    const pct = layer.querySelector('.progress-percentage-text');
    const t0 = performance.now();
    let raf = 0;
    const tick = () => {
        const p = Math.min(100, ((performance.now() - t0) / 2800) * 100);
        if (bar) bar.style.width = `${p.toFixed(1)}%`;
        if (pct) pct.textContent = `${Math.floor(p)}%`;
        renderer.setProgress?.(p);
        if (p < 100) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    let finished = false;
    const finish = async () => {
        if (finished) return;
        finished = true;
        cancelAnimationFrame(raf);
        layer.classList.add('is-exiting');
        await renderer.finish();
        renderer.stop();
        layer.remove();
        if (prevStyleAttr) root.dataset.loadingOverlayStyle = prevStyleAttr;
    };
    const t = setTimeout(finish, 3200);
    layer.querySelector('.ovp-skip').addEventListener('click', () => {
        clearTimeout(t);
        void finish();
    });
}

export function initOverlaySettingsUI() {
    const root = document.getElementById('acOverlaySettings');
    if (!root || root.dataset.bound) return;
    root.dataset.bound = '1';
    sync(root);
    root.addEventListener('change', (e) => {
        const t = e.target;
        const key = t instanceof HTMLInputElement ? FIELDS[t.name] : null;
        if (!key) return;
        writeOverlaySettings({ [key]: t.value });
        sync(root);
        e.stopPropagation(); // не помечаем оформление «не сохранённым» — настройка сохраняется сразу
    });
    document.getElementById('acOverlayPreviewBtn')?.addEventListener('click', playOverlayPreview);
}
