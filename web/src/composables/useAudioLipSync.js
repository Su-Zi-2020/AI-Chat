import { ref } from 'vue';

// 模块级单例 AudioContext 与 WeakMap，防止对同一 <audio> 二次调用 createMediaElementSource 抛错
let sharedAudioCtx = null;
const mediaSourceCache = new WeakMap();

const FFT_SIZE = 256;
const NOISE_GATE = 0.02;
const EMA_ALPHA = 0.35;
const RMS_GAIN = 4.8;

function clamp01(value) {
    if (value <= 0) return 0;
    if (value >= 1) return 1;
    return value;
}

/**
 * 复用 ChatView 的单例 HTMLAudioElement 驱动口型开合值。
 * @param {HTMLAudioElement} audioEl
 * @returns {{
 *   mouthOpen: import('vue').Ref<number>,       // [0, 1]
 *   isActive: import('vue').Ref<boolean>,       // 是否正在输出口型
 *   mode: import('vue').Ref<'idle' | 'analyser' | 'fallback'>,
 *   ensureConnected: () => Promise<void>,       // 必须在用户手势中调用
 *   start: () => void,                          // 音频开始播放时调用
 *   stop: () => void,                           // 音频停止/播完时调用
 *   dispose: () => void                         // 组件卸载时清理 rAF
 * }}
 */
export function useAudioLipSync(audioEl) {
    const mouthOpen = ref(0);
    const isActive = ref(false);
    const mode = ref('idle');

    let rafId = null;
    let smoothed = 0;
    let fallbackStartTs = 0;

    async function ensureConnected() {
        if (typeof window === 'undefined' || !audioEl) {
            mode.value = 'fallback';
            return;
        }

        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) {
            mode.value = 'fallback';
            return;
        }

        try {
            if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
                sharedAudioCtx = new AudioCtx();
            }

            if (sharedAudioCtx.state !== 'running') {
                await sharedAudioCtx.resume();
            }
        } catch {
            mode.value = 'fallback';
            return;
        }

        // Safari / iOS 无声防护硬红线：
        // 仅当 AudioContext 确已进入 running 状态时，才允许绑定 createMediaElementSource；
        // 否则绝不接管 <audio>，保留原生播放通道并降级为伪口型。
        if (!sharedAudioCtx || sharedAudioCtx.state !== 'running') {
            mode.value = 'fallback';
            return;
        }

        const cached = mediaSourceCache.get(audioEl);
        if (cached && cached.ctx === sharedAudioCtx) {
            mode.value = 'analyser';
            return;
        }

        try {
            const source = sharedAudioCtx.createMediaElementSource(audioEl);
            const analyser = sharedAudioCtx.createAnalyser();
            analyser.fftSize = FFT_SIZE;
            analyser.smoothingTimeConstant = 0.4;

            source.connect(analyser);
            analyser.connect(sharedAudioCtx.destination);

            const dataArray = new Uint8Array(analyser.fftSize);
            mediaSourceCache.set(audioEl, {
                ctx: sharedAudioCtx,
                source,
                analyser,
                dataArray,
            });
            mode.value = 'analyser';
        } catch {
            mode.value = 'fallback';
        }
    }

    function computeAnalyserTarget() {
        if (!audioEl || audioEl.paused || audioEl.ended) {
            return 0;
        }
        const entry = mediaSourceCache.get(audioEl);
        if (!entry || !entry.analyser) {
            return 0;
        }

        const { analyser, dataArray } = entry;
        analyser.getByteTimeDomainData(dataArray);

        let sumSq = 0;
        for (let i = 0; i < dataArray.length; i++) {
            const centered = (dataArray[i] - 128) / 128;
            sumSq += centered * centered;
        }
        const rms = Math.sqrt(sumSq / dataArray.length);
        if (rms < NOISE_GATE) {
            return 0;
        }

        return clamp01((rms - NOISE_GATE) * RMS_GAIN);
    }

    function computeFallbackTarget(now) {
        if (!audioEl || audioEl.paused || audioEl.ended) {
            return 0;
        }
        const t = (now - fallbackStartTs) / 1000;
        const wave =
            0.5 * Math.sin(t * 11.5) +
            0.3 * Math.sin(t * 23.0 + 1.3) +
            0.2 * Math.sin(t * 5.2 + 2.7);
        const normalized = (wave + 1) * 0.5;
        return 0.15 + normalized * (0.72 - 0.15);
    }

    function tick(now) {
        if (!isActive.value) {
            rafId = null;
            return;
        }

        const target =
            mode.value === 'analyser'
                ? computeAnalyserTarget()
                : computeFallbackTarget(now);

        smoothed = clamp01(smoothed + EMA_ALPHA * (target - smoothed));
        if (smoothed < 0.005) {
            smoothed = 0;
        }
        mouthOpen.value = smoothed;

        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            rafId = window.requestAnimationFrame(tick);
        }
    }

    function start() {
        if (mode.value === 'idle') {
            const cached = audioEl ? mediaSourceCache.get(audioEl) : null;
            if (cached && sharedAudioCtx && sharedAudioCtx.state === 'running') {
                mode.value = 'analyser';
            } else {
                mode.value = 'fallback';
            }
        }

        isActive.value = true;
        fallbackStartTs = typeof performance !== 'undefined' ? performance.now() : Date.now();

        if (rafId == null && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            rafId = window.requestAnimationFrame(tick);
        }
    }

    function stop() {
        isActive.value = false;
        if (rafId != null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(rafId);
        }
        rafId = null;
        smoothed = 0;
        mouthOpen.value = 0;
    }

    function dispose() {
        stop();
    }

    return {
        mouthOpen,
        isActive,
        mode,
        ensureConnected,
        start,
        stop,
        dispose,
    };
}
