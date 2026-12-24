/*
 * Ядро прямого прохода novice-bert.js для моделей с 8-битными весами (WebAssembly SIMD).
 * Собрать: scripts/build-novice-kernel.sh → js/features/novice/novice-bert-int8.js.
 *
 * Веса слоя — int8 со своим масштабом на строку, входы строки — int16 (12 бит: погрешность
 * меньше 0,03 %), произведения копятся в int32. Против float32 — вдвое меньше умножений на
 * строку весов и вчетверо меньше памяти. Все адреса — в байтах памяти модуля.
 */
#include <wasm_simd128.h>

typedef signed char i8;
typedef short i16;
typedef int i32;
typedef unsigned long usize;

#define XMAX 2047.0f
#define EXPORT(n) __attribute__((export_name(#n)))

static inline float hsum(v128_t v) {
    v = wasm_f32x4_add(v, wasm_i32x4_shuffle(v, v, 2, 3, 0, 1));
    v = wasm_f32x4_add(v, wasm_i32x4_shuffle(v, v, 1, 0, 3, 2));
    return wasm_f32x4_extract_lane(v, 0);
}
static inline float hmax(v128_t v) {
    v = wasm_f32x4_pmax(v, wasm_i32x4_shuffle(v, v, 2, 3, 0, 1));
    v = wasm_f32x4_pmax(v, wasm_i32x4_shuffle(v, v, 1, 0, 3, 2));
    return wasm_f32x4_extract_lane(v, 0);
}
/* Суммы четырёх векторов i32 → один вектор i32. */
static inline v128_t hadd4(v128_t a, v128_t b, v128_t c, v128_t d) {
    v128_t ab = wasm_i32x4_add(wasm_i32x4_shuffle(a, b, 0, 4, 1, 5), wasm_i32x4_shuffle(a, b, 2, 6, 3, 7));
    v128_t cd = wasm_i32x4_add(wasm_i32x4_shuffle(c, d, 0, 4, 1, 5), wasm_i32x4_shuffle(c, d, 2, 6, 3, 7));
    return wasm_i32x4_add(wasm_i64x2_shuffle(ab, cd, 0, 2), wasm_i64x2_shuffle(ab, cd, 1, 3));
}
/* exp(x), относительная ошибка ~1e-7 (Cephes). */
static inline v128_t vexp(v128_t x) {
    x = wasm_f32x4_pmax(wasm_f32x4_splat(-87.0f), wasm_f32x4_pmin(x, wasm_f32x4_splat(88.0f)));
    v128_t n = wasm_f32x4_nearest(wasm_f32x4_mul(x, wasm_f32x4_splat(1.44269504088896341f)));
    x = wasm_f32x4_sub(x, wasm_f32x4_mul(n, wasm_f32x4_splat(0.693359375f)));
    x = wasm_f32x4_add(x, wasm_f32x4_mul(n, wasm_f32x4_splat(2.12194440e-4f)));
    v128_t p = wasm_f32x4_splat(1.9875691500e-4f);
#define P(c) p = wasm_f32x4_add(wasm_f32x4_mul(p, x), wasm_f32x4_splat(c))
    P(1.3981999507e-3f); P(8.3334519073e-3f); P(4.1665795894e-2f);
    P(1.6666665459e-1f); P(5.0000001201e-1f); P(1.0f); P(1.0f);
#undef P
    v128_t e = wasm_i32x4_shl(wasm_i32x4_add(wasm_i32x4_trunc_sat_f32x4(n), wasm_i32x4_splat(127)), 23);
    return wasm_f32x4_mul(p, e);
}

/* out[n×O] = x[n×I]·Wᵀ·ws + b. tmp — int16 на n×I чисел и ещё n float. I кратно 8, O кратно 4. */
EXPORT(linear8) void linear8(const float *x, i32 n, i32 I, const i8 *W, const float *ws,
                             const float *b, i32 O, float *out, i16 *tmp) {
    float *sx = (float *)(tmp + (usize)n * I);
    for (i32 t = 0; t < n; t++) {
        const float *r = x + (usize)t * I;
        i16 *q = tmp + (usize)t * I;
        v128_t m = wasm_f32x4_splat(1e-9f);
        for (i32 i = 0; i < I; i += 4) m = wasm_f32x4_pmax(m, wasm_f32x4_abs(wasm_v128_load(r + i)));
        float s = hmax(m) / XMAX;
        sx[t] = s;
        v128_t k = wasm_f32x4_splat(1.0f / s);
        for (i32 i = 0; i < I; i += 8) {
            v128_t a = wasm_i32x4_trunc_sat_f32x4(wasm_f32x4_nearest(wasm_f32x4_mul(wasm_v128_load(r + i), k)));
            v128_t c = wasm_i32x4_trunc_sat_f32x4(wasm_f32x4_nearest(wasm_f32x4_mul(wasm_v128_load(r + i + 4), k)));
            wasm_v128_store(q + i, wasm_i16x8_narrow_i32x4(a, c));
        }
    }
    /* По четыре строки весов на два токена: восемь сумм в регистрах. */
    for (i32 o = 0; o < O; o += 4) {
        const i8 *w0 = W + (usize)o * I, *w1 = w0 + I, *w2 = w1 + I, *w3 = w2 + I;
        v128_t sc = wasm_v128_load(ws + o), bi = wasm_v128_load(b + o);
        i32 t = 0;
        for (; t + 2 <= n; t += 2) {
            const i16 *p = tmp + (usize)t * I, *q = p + I;
            v128_t a0 = wasm_i32x4_splat(0), a1 = a0, a2 = a0, a3 = a0, c0 = a0, c1 = a0, c2 = a0, c3 = a0;
            for (i32 i = 0; i < I; i += 8) {
                v128_t u = wasm_v128_load(p + i), v = wasm_v128_load(q + i), w;
                w = wasm_i16x8_load8x8(w0 + i);
                a0 = wasm_i32x4_add(a0, wasm_i32x4_dot_i16x8(w, u));
                c0 = wasm_i32x4_add(c0, wasm_i32x4_dot_i16x8(w, v));
                w = wasm_i16x8_load8x8(w1 + i);
                a1 = wasm_i32x4_add(a1, wasm_i32x4_dot_i16x8(w, u));
                c1 = wasm_i32x4_add(c1, wasm_i32x4_dot_i16x8(w, v));
                w = wasm_i16x8_load8x8(w2 + i);
                a2 = wasm_i32x4_add(a2, wasm_i32x4_dot_i16x8(w, u));
                c2 = wasm_i32x4_add(c2, wasm_i32x4_dot_i16x8(w, v));
                w = wasm_i16x8_load8x8(w3 + i);
                a3 = wasm_i32x4_add(a3, wasm_i32x4_dot_i16x8(w, u));
                c3 = wasm_i32x4_add(c3, wasm_i32x4_dot_i16x8(w, v));
            }
            v128_t r = wasm_f32x4_convert_i32x4(hadd4(a0, a1, a2, a3));
            wasm_v128_store(out + (usize)t * O + o,
                wasm_f32x4_add(wasm_f32x4_mul(r, wasm_f32x4_mul(sc, wasm_f32x4_splat(sx[t]))), bi));
            r = wasm_f32x4_convert_i32x4(hadd4(c0, c1, c2, c3));
            wasm_v128_store(out + (usize)(t + 1) * O + o,
                wasm_f32x4_add(wasm_f32x4_mul(r, wasm_f32x4_mul(sc, wasm_f32x4_splat(sx[t + 1]))), bi));
        }
        for (; t < n; t++) {
            const i16 *p = tmp + (usize)t * I;
            v128_t a0 = wasm_i32x4_splat(0), a1 = a0, a2 = a0, a3 = a0;
            for (i32 i = 0; i < I; i += 8) {
                v128_t u = wasm_v128_load(p + i);
                a0 = wasm_i32x4_add(a0, wasm_i32x4_dot_i16x8(wasm_i16x8_load8x8(w0 + i), u));
                a1 = wasm_i32x4_add(a1, wasm_i32x4_dot_i16x8(wasm_i16x8_load8x8(w1 + i), u));
                a2 = wasm_i32x4_add(a2, wasm_i32x4_dot_i16x8(wasm_i16x8_load8x8(w2 + i), u));
                a3 = wasm_i32x4_add(a3, wasm_i32x4_dot_i16x8(wasm_i16x8_load8x8(w3 + i), u));
            }
            v128_t r = wasm_f32x4_convert_i32x4(hadd4(a0, a1, a2, a3));
            wasm_v128_store(out + (usize)t * O + o,
                wasm_f32x4_add(wasm_f32x4_mul(r, wasm_f32x4_mul(sc, wasm_f32x4_splat(sx[t]))), bi));
        }
    }
}

/* Внимание: ctx = softmax(q·kᵀ/√D)·v по головам. sc — рабочая строка на n+4 чисел. D кратно 4. */
EXPORT(attention) void attention(const float *q, const float *k, const float *v, float *ctx,
                                 i32 n, i32 H, i32 NH, float *sc) {
    i32 D = H / NH;
    float inv = 1.0f / __builtin_sqrtf((float)D);
    for (i32 h = 0; h < NH; h++) {
        for (i32 a = 0; a < n; a++) {
            const float *qa = q + (usize)a * H + h * D;
            float *ca = ctx + (usize)a * H + h * D;
            float mx = -1e30f;
            for (i32 b = 0; b < n; b++) {
                const float *kb = k + (usize)b * H + h * D;
                v128_t s = wasm_f32x4_splat(0);
                for (i32 d = 0; d < D; d += 4)
                    s = wasm_f32x4_add(s, wasm_f32x4_mul(wasm_v128_load(qa + d), wasm_v128_load(kb + d)));
                float z = hsum(s) * inv;
                sc[b] = z;
                if (z > mx) mx = z;
            }
            for (i32 b = n; b & 3; b++) sc[b] = -1e30f;
            v128_t sum = wasm_f32x4_splat(0), m = wasm_f32x4_splat(mx);
            for (i32 b = 0; b < n; b += 4) {
                v128_t e = vexp(wasm_f32x4_sub(wasm_v128_load(sc + b), m));
                wasm_v128_store(sc + b, e);
                sum = wasm_f32x4_add(sum, e);
            }
            float is = 1.0f / hsum(sum);
            for (i32 d = 0; d < D; d += 4) wasm_v128_store(ca + d, wasm_f32x4_splat(0));
            for (i32 b = 0; b < n; b++) {
                const float *vb = v + (usize)b * H + h * D;
                v128_t p = wasm_f32x4_splat(sc[b] * is);
                for (i32 d = 0; d < D; d += 4)
                    wasm_v128_store(ca + d, wasm_f32x4_add(wasm_v128_load(ca + d), wasm_f32x4_mul(p, wasm_v128_load(vb + d))));
            }
        }
    }
}

/* x = LayerNorm(x + y)·w + b; y = 0 — без прибавления. */
EXPORT(add_norm) void add_norm(float *x, const float *y, i32 n, i32 H, const float *w, const float *b, float eps) {
    for (i32 t = 0; t < n; t++) {
        float *r = x + (usize)t * H;
        v128_t s = wasm_f32x4_splat(0);
        for (i32 j = 0; j < H; j += 4) {
            v128_t a = wasm_v128_load(r + j);
            if (y) wasm_v128_store(r + j, a = wasm_f32x4_add(a, wasm_v128_load(y + (usize)t * H + j)));
            s = wasm_f32x4_add(s, a);
        }
        v128_t mu = wasm_f32x4_splat(hsum(s) / (float)H);
        s = wasm_f32x4_splat(0);
        for (i32 j = 0; j < H; j += 4) {
            v128_t d = wasm_f32x4_sub(wasm_v128_load(r + j), mu);
            s = wasm_f32x4_add(s, wasm_f32x4_mul(d, d));
        }
        v128_t k = wasm_f32x4_splat(1.0f / __builtin_sqrtf(hsum(s) / (float)H + eps));
        for (i32 j = 0; j < H; j += 4) {
            v128_t d = wasm_f32x4_mul(wasm_f32x4_sub(wasm_v128_load(r + j), mu), k);
            wasm_v128_store(r + j, wasm_f32x4_add(wasm_f32x4_mul(d, wasm_v128_load(w + j)), wasm_v128_load(b + j)));
        }
    }
}

/* GELU: x·Φ(x); erf — Абрамовиц — Стиган 7.1.26 (ошибка ≤ 1,5e-7). */
EXPORT(gelu) void gelu(float *x, i32 len) {
    v128_t one = wasm_f32x4_splat(1.0f), half = wasm_f32x4_splat(0.5f);
    for (i32 i = 0; i < len; i += 4) {
        v128_t a = wasm_v128_load(x + i);
        v128_t z = wasm_f32x4_mul(wasm_f32x4_abs(a), wasm_f32x4_splat(0.70710678118f));
        v128_t t = wasm_f32x4_div(one, wasm_f32x4_add(one, wasm_f32x4_mul(z, wasm_f32x4_splat(0.3275911f))));
        v128_t p = wasm_f32x4_splat(1.061405429f);
#define P(c) p = wasm_f32x4_add(wasm_f32x4_mul(p, t), wasm_f32x4_splat(c))
        P(-1.453152027f); P(1.421413741f); P(-0.284496736f); P(0.254829592f);
#undef P
        v128_t c = wasm_f32x4_mul(wasm_f32x4_mul(p, t), vexp(wasm_f32x4_neg(wasm_f32x4_mul(z, z)))); /* erfc(z) */
        v128_t lo = wasm_f32x4_mul(half, c);                 /* Φ(−|x|) */
        v128_t phi = wasm_v128_bitselect(lo, wasm_f32x4_sub(one, lo), wasm_f32x4_lt(a, wasm_f32x4_splat(0)));
        wasm_v128_store(x + i, wasm_f32x4_mul(a, phi));
    }
}
