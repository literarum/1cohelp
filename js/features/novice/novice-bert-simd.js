'use strict';

/**
 * Ядро умножения матриц для novice-bert.js на WebAssembly SIMD. Исходный текст —
 * scripts/novice-bert-simd.wat (собран wat2wasm --enable-simd, 677 байт). Где SIMD нет (старый
 * браузер), прямой проход считается на JS — медленнее, с тем же результатом.
 */

const WASM_B64 =
    'AGFzbQEAAAABEAJgAXsBfWAHf39/f39/fwADAwIAAQUDAQABBxMCBm1lbW9yeQIABmxpbmVhcgABCukEAhkAIAD9HwAgAP0fAZIgAP0fAiAA/R8DkpILzAQDB38FewF9IAJBAnQhCkEAIQcCQANAIAdBBGogAUoNASAAIAcgCmxqIQtBACEIAkADQCAIIAVODQEgAyAIIApsaiEM/QwAAAAAAAAAAAAAAAAAAAAAIQ79DAAAAAAAAAAAAAAAAAAAAAAhD/0MAAAAAAAAAAAAAAAAAAAAACEQ/QwAAAAAAAAAAAAAAAAAAAAAIRFBACEJAkADQCAJIApODQEgDCAJav0ABAAhEiAOIBIgCyAJav0ABAD95gH95AEhDiAPIBIgCyAKaiAJav0ABAD95gH95AEhDyAQIBIgCyAKQQF0aiAJav0ABAD95gH95AEhECARIBIgCyAKQQNsaiAJav0ABAD95gH95AEhESAJQRBqIQkMAAsLIAQgCEECdGoqAgAhEyAGIAcgBWwgCGpBAnRqIQ0gDSAOEAAgE5I4AgAgDSAFQQJ0aiENIA0gDxAAIBOSOAIAIA0gBUECdGohDSANIBAQACATkjgCACANIAVBAnRqIQ0gDSAREAAgE5I4AgAgCEEBaiEIDAALCyAHQQRqIQcMAAsLAkADQCAHIAFODQEgACAHIApsaiELQQAhCAJAA0AgCCAFTg0BIAMgCCAKbGohDP0MAAAAAAAAAAAAAAAAAAAAACEOQQAhCQJAA0AgCSAKTg0BIA4gDCAJav0ABAAgCyAJav0ABAD95gH95AEhDiAJQRBqIQkMAAsLIAYgByAFbCAIakECdGogDhAAIAQgCEECdGoqAgCSOAIAIAhBAWohCAwACwsgB0EBaiEHDAALCws=';

function bytes() {
    return Uint8Array.from(atob(WASM_B64), (c) => c.charCodeAt(0));
}

/**
 * Ядро с памятью на floats чисел float32.
 * @param {number} floats
 * @returns {{memory: WebAssembly.Memory, linear: Function, alloc: (n:number)=>Float32Array}|null}
 */
export function createSimdKernel(floats) {
    try {
        if (typeof WebAssembly === 'undefined') return null;
        const mod = new WebAssembly.Module(bytes());
        const inst = new WebAssembly.Instance(mod, {});
        const memory = inst.exports.memory;
        const need = Math.ceil((floats * 4 + 64) / 65536);
        const have = memory.buffer.byteLength / 65536;
        if (need > have) memory.grow(need - have);
        let top = 16;
        return {
            memory,
            linear: inst.exports.linear,
            /** Участок памяти ядра (выровнен по 16 байт). Выделять до начала работы. */
            alloc(n) {
                const view = new Float32Array(memory.buffer, top, n);
                top += Math.ceil((n * 4) / 16) * 16;
                if (top > memory.buffer.byteLength) throw new Error('Мало памяти ядра');
                return view;
            },
        };
    } catch {
        return null;
    }
}
