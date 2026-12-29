<template>
    <section class="stage-card" :class="{ speaking: speaking, compact: isCompact, 'with-blur': useBackdropBlur }">
        <div class="stage-head">
            <span class="stage-badge">
                <span class="stage-dot" :class="{ active: speaking }"></span>
                <span>{{ emotionLabel }}</span>
            </span>
            <span v-if="status === 'ready'" class="stage-mode">Live2D</span>
        </div>

        <div ref="canvasHost" class="canvas-host" :class="{ hidden: status !== 'ready' }"></div>

        <div v-if="status === 'loading'" class="stage-overlay">
            <div class="stage-avatar loading-pulse">
                <img v-if="showAvatarImg" :src="avatarUrl" alt="" @error="avatarBroken = true" />
                <span v-else>{{ avatarEmoji || '🌿' }}</span>
            </div>
            <div class="stage-name">{{ personaName || '明前奶绿' }}</div>
            <p class="stage-hint">正在唤醒舞台…</p>
        </div>

        <div v-else-if="status === 'fallback'" class="stage-overlay fallback">
            <div class="stage-avatar" :class="{ 'speaking-ring': speaking }">
                <img v-if="showAvatarImg" :src="avatarUrl" alt="" @error="avatarBroken = true" />
                <span v-else>{{ avatarEmoji || '🌿' }}</span>
            </div>
            <div class="fallback-meta">
                <div class="stage-name">{{ personaName || '明前奶绿' }}</div>
                <div class="fallback-emotion">当前状态：{{ emotionLabel }}</div>
                <p class="stage-hint">{{ fallbackReason }}</p>
                <button class="retry-btn" type="button" @click="retryInit">重试</button>
            </div>
        </div>
    </section>
</template>

<script>
// 模块级单例状态：防重复加载 Cubism Core 与重复注册 Pixi Ticker
const coreLoadPromises = new Map();
let tickerRegistered = false;

const DEFAULT_CONFIG = {
    coreUrl: '/live2d/live2dcubismcore.min.js',
    modelUrl: '/live2d/Hiyori/Hiyori.model3.json',
    scale: 1.0,
    offsetX: 0,
    offsetY: 0,
    performance: {
        maxFps: 30,
        maxResolution: 1.5,
        backdropBlur: false,
    },
    expressions: {
        neutral: null,
        happy: 'F01',
        shy: 'F02',
        sad: 'F03',
        angry: 'F04',
        surprised: 'F05',
        sleepy: 'F06',
    },
    motions: {
        happy: 'TapBody',
        surprised: 'TapBody',
    },
};

const EMOTION_LABELS = {
    neutral: '平静',
    happy: '开心',
    shy: '轻柔',
    sad: '失落',
    angry: '傲娇',
    surprised: '惊讶',
    sleepy: '慵懒',
};

function patchCubismCore6Compat() {
    const Model = window.Live2DCubismCore?.Model;
    if (!Model || typeof Model.fromMoc !== 'function' || Model.__renderOrdersPatched) return;
    const origFromMoc = Model.fromMoc;
    Model.fromMoc = function patchedFromMoc(...args) {
        const instance = origFromMoc.apply(this, args);
        if (instance?.drawables && !('renderOrders' in instance.drawables) && instance.renderOrders) {
            Object.defineProperty(instance.drawables, 'renderOrders', {
                get: () => instance.renderOrders,
                configurable: true,
            });
        }
        return instance;
    };
    Model.__renderOrdersPatched = true;
}

function loadCubismCore(coreUrl) {
    if (typeof window === 'undefined') {
        return Promise.reject(new Error('非浏览器环境'));
    }
    if (typeof window.Live2DCubismCore !== 'undefined') {
        patchCubismCore6Compat();
        return Promise.resolve();
    }
    if (coreLoadPromises.has(coreUrl)) {
        return coreLoadPromises.get(coreUrl);
    }

    const promise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = coreUrl;
        script.async = true;
        script.dataset.live2dCore = coreUrl;

        script.onload = () => {
            if (typeof window.Live2DCubismCore !== 'undefined') {
                patchCubismCore6Compat();
                resolve();
            } else {
                script.remove();
                coreLoadPromises.delete(coreUrl);
                reject(new Error('Core 脚本加载后未检测到 Live2DCubismCore'));
            }
        };

        script.onerror = () => {
            script.remove();
            coreLoadPromises.delete(coreUrl);
            reject(new Error('未找到 live2dcubismcore.min.js'));
        };

        document.head.appendChild(script);
    });

    coreLoadPromises.set(coreUrl, promise);
    return promise;
}
</script>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';

const props = defineProps({
    emotion: { type: String, default: 'neutral' },
    emotionIntensity: { type: Number, default: 0 },
    mouthOpen: { type: Number, default: 0 },
    speaking: { type: Boolean, default: false },
    personaName: { type: String, default: '' },
    avatarUrl: { type: String, default: '' },
    avatarEmoji: { type: String, default: '🌿' },
    expressionOverride: { type: String, default: '' },
});

const emit = defineEmits(['status-change', 'expressions-loaded']);

const canvasHost = ref(null);
const status = ref('loading');
const fallbackReason = ref('已切换为静态形象展示');
const avatarBroken = ref(false);
const isCompact = ref(false);
const useBackdropBlur = ref(false);

const showAvatarImg = computed(() => Boolean(props.avatarUrl) && !avatarBroken.value);
const emotionLabel = computed(() => EMOTION_LABELS[props.emotion] || EMOTION_LABELS.neutral);

watch(
    () => props.avatarUrl,
    () => {
        avatarBroken.value = false;
    }
);

let app = null;
let model = null;
let activeConfig = { ...DEFAULT_CONFIG };
let resizeObserver = null;
let boundCanvas = null;
let initEpoch = 0;
let lipSyncHookType = null;

function setStatus(nextStatus, reason = '') {
    status.value = nextStatus;
    if (reason) fallbackReason.value = reason;
    emit('status-change', nextStatus);
}

function isWebGLAvailable() {
    if (typeof document === 'undefined') return false;
    try {
        const canvas = document.createElement('canvas');
        const gl =
            canvas.getContext('webgl2') ||
            canvas.getContext('webgl') ||
            canvas.getContext('experimental-webgl');
        if (!gl) return false;
        const loseExt = gl.getExtension?.('WEBGL_lose_context');
        loseExt?.loseContext?.();
        return true;
    } catch {
        return false;
    }
}

async function fetchJsonSafe(url) {
    try {
        const res = await fetch(url, { cache: 'no-cache' });
        if (!res.ok) return null;
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        // Vite dev server 在文件不存在时可能返回 200 OK + text/html (index.html)
        if (contentType.includes('text/html')) return null;
        const text = await res.text();
        if (!text || text.trim().startsWith('<')) return null;
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        return parsed;
    } catch {
        return null;
    }
}

async function resolveConfig() {
    const fileConfig = await fetchJsonSafe('/live2d/config.json');
    const envModelUrl = (import.meta.env.VITE_LIVE2D_MODEL_URL || '').trim();

    const merged = {
        ...DEFAULT_CONFIG,
        ...(fileConfig || {}),
        performance: {
            ...DEFAULT_CONFIG.performance,
            ...(fileConfig?.performance && typeof fileConfig.performance === 'object'
                ? fileConfig.performance
                : {}),
        },
        expressions: {
            ...DEFAULT_CONFIG.expressions,
            ...(fileConfig?.expressions && typeof fileConfig.expressions === 'object'
                ? fileConfig.expressions
                : {}),
        },
        motions: {
            ...DEFAULT_CONFIG.motions,
            ...(fileConfig?.motions && typeof fileConfig.motions === 'object'
                ? fileConfig.motions
                : {}),
        },
    };

    // 按 Spec 2.4：仅当 config.json 未指定 modelUrl 时，环境变量才覆盖 modelUrl
    if (!fileConfig?.modelUrl && envModelUrl) {
        merged.modelUrl = envModelUrl;
    }

    return merged;
}

function applyMouthOpen() {
    if (!model) return;
    const value = Math.max(0, Math.min(1, Number(props.mouthOpen) || 0));
    try {
        const coreModel = model.internalModel?.coreModel;
        if (coreModel && typeof coreModel.setParameterValueById === 'function') {
            coreModel.setParameterValueById('ParamMouthOpenY', value);
        }
    } catch {
        // 兼容非标准参数名的模型，静默跳过
    }
}

function extractExpressionNames(targetModel) {
    const settingsExprs = targetModel?.internalModel?.settings?.expressions;
    const managerDefs = targetModel?.internalModel?.motionManager?.expressionManager?.definitions;
    const rawList =
        Array.isArray(settingsExprs) && settingsExprs.length
            ? settingsExprs
            : Array.isArray(managerDefs)
              ? managerDefs
              : [];
    const seen = new Set();
    const names = [];
    for (const item of rawList) {
        const name =
            typeof item === 'string'
                ? item.trim()
                : String(item?.Name ?? item?.name ?? '').trim();
        if (name && !seen.has(name)) {
            seen.add(name);
            names.push(name);
        }
    }
    return names;
}

function applyExpressionOverride(overrideName) {
    if (!model || status.value !== 'ready') return;
    try {
        if (overrideName === '__reset__') {
            model.internalModel?.motionManager?.expressionManager?.resetExpression?.();
        } else if (overrideName) {
            Promise.resolve(model.expression(overrideName)).catch(() => {});
        }
    } catch {
        // 模型不含对应 expression 时静默跳过
    }
}

function applyCurrentExpression() {
    if (!model || status.value !== 'ready') return;
    if (props.expressionOverride) {
        applyExpressionOverride(props.expressionOverride);
    } else {
        applyEmotion(props.emotion);
    }
}

function applyEmotion(emotionName) {
    if (!model || status.value !== 'ready') return;

    const expr = activeConfig.expressions?.[emotionName];
    try {
        if (expr) {
            Promise.resolve(model.expression(expr)).catch(() => {});
        } else if (emotionName === 'neutral') {
            model.internalModel?.motionManager?.expressionManager?.resetExpression?.();
        }
    } catch {
        // 模型不含对应 expression 时静默跳过
    }

    const motion = activeConfig.motions?.[emotionName];
    if (motion) {
        try {
            Promise.resolve(model.motion(motion)).catch(() => {});
        } catch {
            // 模型不含对应 motion 时静默跳过
        }
    }
}

function fitModel() {
    if (!app || !model || !canvasHost.value) return;
    const width = Math.max(1, canvasHost.value.clientWidth);
    const height = Math.max(1, canvasHost.value.clientHeight);
    isCompact.value = height <= 260;

    try {
        app.renderer.resize(width, height);
    } catch {
        return;
    }

    const origW = model.internalModel?.originalWidth || model.width || 1;
    const origH = model.internalModel?.originalHeight || model.height || 1;
    const userScale = Number(activeConfig.scale) || 1.0;
    const offsetX = Number(activeConfig.offsetX) || 0;
    const offsetY = Number(activeConfig.offsetY) || 0;

    const fitScale = Math.min(width / origW, height / origH) * 0.96 * userScale;
    model.scale.set(fitScale);
    if (model.anchor && typeof model.anchor.set === 'function') {
        model.anchor.set(0.5, 0.5);
        model.position.set(width * 0.5 + offsetX, height * 0.53 + offsetY);
    } else {
        model.position.set(
            (width - origW * fitScale) * 0.5 + offsetX,
            (height - origH * fitScale) * 0.5 + offsetY
        );
    }
}

function onVisibilityChange() {
    if (!app?.ticker) return;
    if (document.hidden) {
        app.ticker.stop();
    } else if (status.value === 'ready') {
        app.ticker.start();
    }
}

function onContextLost(e) {
    e.preventDefault();
    try {
        app?.ticker?.stop();
    } catch {}
    setStatus('fallback', 'WebGL 上下文已暂停，可点击重试恢复');
}

function onContextRestored() {
    retryInit();
}

function cleanup() {
    initEpoch += 1;

    if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
    }

    if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
    }

    if (boundCanvas) {
        boundCanvas.removeEventListener('webglcontextlost', onContextLost);
        boundCanvas.removeEventListener('webglcontextrestored', onContextRestored);
        boundCanvas = null;
    }

    if (model) {
        try {
            if (lipSyncHookType === 'internal') {
                model.internalModel?.off?.('beforeModelUpdate', applyMouthOpen);
            }
        } catch {}
        try {
            model.destroy({ children: true, texture: true, baseTexture: true });
        } catch {}
        model = null;
    }

    if (app) {
        try {
            if (lipSyncHookType === 'ticker') {
                app.ticker?.remove(applyMouthOpen);
            }
        } catch {}
        try {
            app.destroy(true, { children: true, texture: true, baseTexture: true });
        } catch {}
        app = null;
    }

    lipSyncHookType = null;
}

async function initStage() {
    cleanup();
    const epoch = initEpoch;
    setStatus('loading');

    if (canvasHost.value) {
        isCompact.value = canvasHost.value.clientHeight > 0 && canvasHost.value.clientHeight <= 260;
    }

    if (!isWebGLAvailable()) {
        setStatus('fallback', '当前环境暂不支持 WebGL，已切换为静态形象');
        return;
    }

    activeConfig = await resolveConfig();
    if (epoch !== initEpoch) return;
    useBackdropBlur.value = Boolean(activeConfig.performance?.backdropBlur);

    try {
        await loadCubismCore(activeConfig.coreUrl);
    } catch (err) {
        console.error('[Live2D] Core 加载失败:', err);
        if (epoch !== initEpoch) return;
        setStatus('fallback', '未检测到本地 Live2D Core（参考 web/public/live2d/README.md 放置）');
        return;
    }
    if (epoch !== initEpoch) return;

    const modelMeta = await fetchJsonSafe(activeConfig.modelUrl);
    if (epoch !== initEpoch) return;
    if (!modelMeta) {
        setStatus('fallback', '未检测到本地 Live2D 模型，已切换为静态形象');
        return;
    }

    if (!canvasHost.value) return;

    try {
        const [{ Application, Ticker }, { Live2DModel }] = await Promise.all([
            import('pixi.js'),
            import('pixi-live2d-display-lipsyncpatch/cubism4'),
        ]);
        if (epoch !== initEpoch) return;

        if (!tickerRegistered) {
            Live2DModel.registerTicker(Ticker);
            tickerRegistered = true;
        }

        const width = Math.max(1, canvasHost.value.clientWidth || 380);
        const height = Math.max(1, canvasHost.value.clientHeight || 520);

        const maxRes = Math.max(0.5, Number(activeConfig.performance?.maxResolution) || 1.5);
        const maxFps = Number(activeConfig.performance?.maxFps);

        app = new Application({
            width,
            height,
            backgroundAlpha: 0,
            antialias: true,
            autoDensity: true,
            resolution: Math.min(window.devicePixelRatio || 1, maxRes),
        });
        if (Number.isFinite(maxFps) && maxFps > 0 && app.ticker) {
            app.ticker.maxFPS = maxFps;
        }

        const view = app.view;
        view.style.width = '100%';
        view.style.height = '100%';
        view.style.display = 'block';
        canvasHost.value.innerHTML = '';
        canvasHost.value.appendChild(view);

        boundCanvas = view;
        boundCanvas.addEventListener('webglcontextlost', onContextLost, false);
        boundCanvas.addEventListener('webglcontextrestored', onContextRestored, false);

        const loadedModel = await Live2DModel.from(activeConfig.modelUrl, {
            autoHitTest: false,
            autoFocus: false,
        });

        if (epoch !== initEpoch) {
            try {
                loadedModel.destroy({ children: true, texture: true, baseTexture: true });
            } catch {}
            return;
        }

        model = loadedModel;
        app.stage.addChild(model);

        if (typeof model.internalModel?.on === 'function') {
            model.internalModel.on('beforeModelUpdate', applyMouthOpen);
            lipSyncHookType = 'internal';
        } else {
            app.ticker.add(applyMouthOpen);
            lipSyncHookType = 'ticker';
        }

        fitModel();

        if (typeof ResizeObserver !== 'undefined' && canvasHost.value) {
            resizeObserver = new ResizeObserver(() => {
                fitModel();
            });
            resizeObserver.observe(canvasHost.value);
        }

        document.addEventListener('visibilitychange', onVisibilityChange);
        if (document.hidden) {
            app.ticker.stop();
        }

        setStatus('ready');
        emit('expressions-loaded', extractExpressionNames(model));
        applyCurrentExpression();
    } catch (err) {
        console.error('[Live2D] 模型加载失败:', err);
        if (epoch !== initEpoch) return;
        cleanup();
        setStatus('fallback', `Live2D 模型加载失败：${err?.message || '请查看控制台日志'}`);
    }
}

function retryInit() {
    initStage();
}

watch(
    [() => props.emotion, () => props.expressionOverride],
    () => {
        applyCurrentExpression();
    }
);

onMounted(() => {
    initStage();
});

onUnmounted(() => {
    cleanup();
});
</script>

<style scoped>
.stage-card {
    position: relative;
    width: 100%;
    height: 100%;
    border-radius: 30px;
    background: rgba(255, 255, 255, 0.78);
    border: 1px solid rgba(255, 255, 255, 0.85);
    box-shadow: 0 24px 60px rgba(47, 93, 74, 0.18), 0 2px 0 rgba(255, 255, 255, 0.9) inset;
    overflow: hidden;
    display: flex;
    flex-direction: column;
}

.stage-card.with-blur {
    background: rgba(255, 255, 255, 0.62);
    backdrop-filter: blur(22px) saturate(1.15);
    -webkit-backdrop-filter: blur(22px) saturate(1.15);
}

.stage-head {
    position: absolute;
    top: 14px;
    left: 16px;
    right: 16px;
    z-index: 3;
    display: flex;
    align-items: center;
    justify-content: space-between;
    pointer-events: none;
}

.stage-badge {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 4px 11px;
    border-radius: 999px;
    font-size: 11px;
    letter-spacing: 0.08em;
    color: #2f5d4a;
    background: rgba(255, 255, 255, 0.78);
    border: 1px solid rgba(207, 231, 216, 0.95);
    box-shadow: 0 4px 12px rgba(47, 93, 74, 0.08);
}

.stage-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #8cc4a2;
    transition: transform 0.2s, background-color 0.2s;
}

.stage-dot.active {
    background: #4fae7d;
    box-shadow: 0 0 0 4px rgba(127, 188, 154, 0.35);
    transform: scale(1.15);
}

.stage-mode {
    padding: 3px 9px;
    border-radius: 999px;
    font-size: 10px;
    letter-spacing: 0.1em;
    color: #6c837a;
    background: rgba(255, 255, 255, 0.7);
    border: 1px solid rgba(255, 255, 255, 0.85);
}

.canvas-host {
    flex: 1;
    width: 100%;
    height: 100%;
    min-height: 0;
}

.canvas-host.hidden {
    opacity: 0;
    pointer-events: none;
}

.stage-overlay {
    position: absolute;
    inset: 0;
    z-index: 2;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding: 28px 24px;
    text-align: center;
}

.stage-card.compact .stage-overlay.fallback {
    flex-direction: row;
    text-align: left;
    gap: 18px;
    padding: 44px 24px 16px;
}

.fallback-meta {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
}

.stage-card.compact .fallback-meta {
    align-items: flex-start;
    gap: 5px;
}

.stage-avatar {
    width: 104px;
    height: 104px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 42px;
    background: radial-gradient(circle at 34% 30%, #ffffff 0%, #d9ecd9 45%, #a8d5ba 100%);
    border: 2px solid rgba(255, 255, 255, 0.95);
    box-shadow: 0 10px 26px rgba(47, 93, 74, 0.18);
    flex-shrink: 0;
    transition: box-shadow 0.25s, transform 0.25s;
}

.stage-card.compact .stage-avatar {
    width: 78px;
    height: 78px;
    font-size: 32px;
}

.stage-avatar.speaking-ring {
    box-shadow: 0 0 0 6px rgba(168, 213, 186, 0.45), 0 10px 26px rgba(47, 93, 74, 0.22);
    transform: scale(1.03);
}

.stage-avatar.loading-pulse {
    animation: stagePulse 1.8s ease-in-out infinite;
}

.stage-avatar img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    border-radius: 50%;
}

.stage-name {
    font-family: 'Songti SC', 'STSong', 'SimSun', serif;
    font-size: 20px;
    letter-spacing: 0.08em;
    color: #2c433a;
}

.fallback-emotion {
    font-size: 12px;
    color: #4f8a68;
    background: rgba(168, 213, 186, 0.25);
    padding: 2px 10px;
    border-radius: 999px;
}

.stage-hint {
    margin: 0;
    max-width: 260px;
    font-size: 12px;
    line-height: 1.6;
    color: #6c837a;
}

.retry-btn {
    margin-top: 2px;
    border: 1px solid rgba(168, 213, 186, 0.9);
    background: rgba(255, 255, 255, 0.86);
    color: #2f5d4a;
    border-radius: 999px;
    padding: 5px 16px;
    font-size: 12px;
    cursor: pointer;
    transition: background-color 0.15s, border-color 0.15s;
}

.retry-btn:hover {
    background: #ffffff;
    border-color: #7fbc9a;
}

@keyframes stagePulse {
    0%, 100% {
        opacity: 0.85;
        transform: scale(0.98);
    }
    50% {
        opacity: 1;
        transform: scale(1.02);
    }
}
</style>
