<template>
    <div class="app">
        <div class="workspace" :class="{ 'with-stage': showLive2dStage }">
            <div v-if="showLive2dStage" class="stage-slot">
                <Live2DStage
                    :emotion="currentEmotion"
                    :emotion-intensity="currentEmotionIntensity"
                    :mouth-open="mouthOpen"
                    :speaking="isSpeaking"
                    :persona-name="persona.name || '明前奶绿'"
                    :avatar-url="avatarUrl"
                    :avatar-emoji="persona.avatar || '🌿'"
                />
            </div>
            <div class="shop">
                <header>
                    <div class="brand">
                        <div class="avatar">
                            <img v-if="avatarUrl" :src="avatarUrl" alt="" @error="avatarUrl = ''" />
                            <template v-else>{{ persona.avatar || '🌿' }}</template>
                        </div>
                        <div>
                            <div class="title">{{ persona.name || '明前奶绿' }}</div>
                            <div class="sub">LAPLACE 花店 · 店员 <span class="tag">营业中</span></div>
                        </div>
                    </div>
                    <div class="actions">
                        <button
                            v-if="isWideEnough"
                            class="link stage-toggle"
                            :class="{ active: live2dEnabled }"
                            type="button"
                            :title="live2dEnabled ? '隐藏 Live2D 舞台' : '开启 Live2D 舞台'"
                            @click="toggleLive2d"
                        >{{ live2dEnabled ? '舞台：开' : '舞台：关' }}</button>
                        <a v-if="user && user.isAdmin" class="link" href="#console" title="不套设定卡，直接测模型 / 测语音">控制台</a>
                        <template v-if="user">
                            <button class="link" @click="openMemories">记忆</button>
                            <span class="who">{{ user.login }}</span>
                            <button class="link danger" :disabled="streaming" @click="doClear">清空</button>
                            <button class="link" @click="doLogout">退出</button>
                        </template>
                        <template v-else-if="isGuest">
                            <span class="guest-badge">游客模式</span>
                            <a class="link" href="/api/auth/github">GitHub 登录</a>
                            <button class="link danger" :disabled="streaming" @click="doClear">清空</button>
                            <button class="link" @click="exitGuestMode">退出</button>
                        </template>
                        <a v-else class="link" href="/api/auth/github">登录</a>
                    </div>
                </header>

            <div class="mood">
                <span class="dot"></span>
                <span>海浪回来，生活总会继续</span>
            </div>

            <!-- 未登录 -->
            <main v-if="!canChat" class="login">
                <p class="title-lg">进门先敲个门</p>
                <p class="tip">用 GitHub 登录，历史会存在你名下，换设备也能接着聊；也可以先以游客身份体验。</p>
                <div class="login-actions">
                    <a class="primary" href="/api/auth/github">用 GitHub 登录</a>
                    <button
                        v-if="guestConfig.enabled"
                        class="secondary"
                        type="button"
                        @click="enterGuestMode"
                    >游客体验（数据仅存本地）</button>
                </div>
            </main>

            <!-- 消息 -->
            <main v-else ref="listEl" @scroll="onListScroll">
                <div class="day">今天</div>
                <p v-if="!messages.length" class="empty">藤椅还空着，说点什么吧。</p>

                <div v-for="(m, i) in messages" :key="i" class="row" :class="m.role">
                    <div v-if="m.role === 'assistant'" class="meta">
                        <span>{{ persona.name || '奶绿' }}</span>
                        <span v-if="m.statusText" class="status-pill">{{ m.statusText }}</span>
                        <button
                            v-if="m.content && !m.isError && (!isGuest || guestConfig.ttsEnabled)"
                            class="speak"
                            :title="speakTitle(m)"
                            @click="toggleSpeak(m)"
                        ><VoiceIcon :state="m.playState || 'idle'" /></button>
                        <button
                            v-if="!streaming && i === messages.length - 1 && m.role === 'assistant'"
                            class="regen"
                            title="重新生成这一条"
                            @click="regenerateLast"
                        >↻</button>
                    </div>
                    <div class="bubble">{{ m.role === 'assistant' && !showCues ? stripDeliveryCues(m.content) : m.content }}</div>
                </div>
            </main>

            <button
                v-if="canChat && showScrollBottom"
                class="to-bottom"
                type="button"
                @click="jumpToBottom"
            >↓ 回到底部</button>

            <form v-if="canChat" @submit.prevent="streaming ? stopGenerating() : send()">
                <div class="field">
                    <input
                        ref="inputEl"
                        v-model="input"
                        placeholder="和奶绿说点什么…"
                        autocomplete="off"
                        :maxlength="maxInputChars"
                    />
                </div>
                <button v-if="streaming" class="send stop" type="button" @click="stopGenerating">停止</button>
                <button v-else class="send" :disabled="!input.trim()">送出</button>
            </form>
            <div class="hint">{{ isGuest ? '游客模式 · 聊天记录仅存浏览器本地，不会上传服务器' : 'LAPLACE · 阳光好的时候就开门' }}</div>

            <!-- 长期记忆抽屉 -->
            <div v-if="user && memoryDrawerOpen" class="drawer-mask" @click.self="memoryDrawerOpen = false">
                <aside class="drawer">
                    <div class="drawer-head">
                        <span>她记住的关于你的事</span>
                        <button class="link" @click="memoryDrawerOpen = false">关闭</button>
                    </div>
                    <p v-if="memoryLoading" class="drawer-empty">正在翻小本本…</p>
                    <p v-else-if="!memories.length" class="drawer-empty">还没有记下特别的事实，多聊几句吧。</p>
                    <ul v-else class="memory-list">
                        <li v-for="item in memories" :key="item.id" class="memory-item">
                            <div class="memory-meta">
                                <span class="cat">{{ categoryLabel(item.category) }}</span>
                                <button class="link danger" @click="forgetMemory(item.id)">遗忘</button>
                            </div>
                            <div class="memory-text">{{ item.content }}</div>
                        </li>
                    </ul>
                </aside>
            </div>
        </div>
        </div>
    </div>
</template>

<script setup>
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { ApiError, clearMessages, deleteMemory, fetchConfig, fetchMemories, fetchMessages, fetchMe, fetchPersona, guestTtsBlob, logout, streamChat, streamGuestChat, ttsBlob } from '../api';
import VoiceIcon from '../components/VoiceIcon.vue';
import { useAudioLipSync } from '../composables/useAudioLipSync';
import { stripDeliveryCues } from '../delivery-cues';
import { parseEmotion } from '../emotion-parser';
import { buildGuestHistory, clearGuestMessages, isGuestMode, loadGuestMessages, saveGuestMessages, setGuestMode } from '../guest-storage';

const Live2DStage = defineAsyncComponent(() => import('../components/Live2DStage.vue'));

const LIVE2D_STORAGE_KEY = 'live2d-enabled';
const isWideEnough = ref(typeof window !== 'undefined' ? window.innerWidth >= 900 : true);
const live2dEnabled = ref(localStorage.getItem(LIVE2D_STORAGE_KEY) !== '0');
const showLive2dStage = computed(() => isWideEnough.value && live2dEnabled.value);
let wideMediaQuery = null;

function onWideMediaChange(e) {
    isWideEnough.value = e.matches;
}

function toggleLive2d() {
    live2dEnabled.value = !live2dEnabled.value;
    localStorage.setItem(LIVE2D_STORAGE_KEY, live2dEnabled.value ? '1' : '0');
}

// 表演提示的显示开关在控制台里（都在控制台才叫"设置"）；
// 这里只是读同一个 localStorage key，不提供界面。默认隐藏。
const showCues = ref(localStorage.getItem('show-delivery-cues') === '1');
const onCuesStorage = (e) => {
    if (e.key === 'show-delivery-cues') showCues.value = e.newValue === '1';
    if (e.key === LIVE2D_STORAGE_KEY) live2dEnabled.value = e.newValue !== '0';
};

// Live2D 情绪与口型状态
const currentEmotion = ref('neutral');
const currentEmotionIntensity = ref(0);
const isSpeaking = ref(false);
let emotionResetTimer = null;

function clearEmotionResetTimer() {
    if (emotionResetTimer != null) {
        clearTimeout(emotionResetTimer);
        emotionResetTimer = null;
    }
}

function applyEmotionFromText(rawText) {
    const parsed = parseEmotion(rawText);
    currentEmotion.value = parsed.emotion;
    currentEmotionIntensity.value = parsed.intensity;
}

function scheduleEmotionReset() {
    clearEmotionResetTimer();
    emotionResetTimer = setTimeout(() => {
        emotionResetTimer = null;
        if (!streaming.value && !isSpeaking.value) {
            currentEmotion.value = 'neutral';
            currentEmotionIntensity.value = 0;
        }
    }, 8000);
}
const messages = ref([]); // 消息列表：{ role, content }
const input = ref(''); // 输入框内容
const streaming = ref(false); // 是否正在接收流式回复
const listEl = ref(null); // 消息列表 DOM，用于滚动
const inputEl = ref(null); // 输入框 DOM，用于聚焦
const user = ref(null); // 当前登录用户，null = 未登录
const isGuest = ref(false); // 是否处于游客模式（仅本地存储，零落库）
const canChat = computed(() => Boolean(user.value || isGuest.value));
const maxInputChars = ref(2000); // 单条输入上限，从后端配置读
const guestConfig = ref({ enabled: true, ttsEnabled: true, maxHistoryMessages: 20 });
const persona = ref({ name: '', avatar: '' }); // 角色名与头像
const avatarUrl = ref(''); // 头像图片地址（空则用 emoji 兜底）

// 智能吸底滚动 & 停止生成 & 记忆抽屉
const isAtBottom = ref(true);
const showScrollBottom = ref(false);
let chatController = null;
const memoryDrawerOpen = ref(false);
const memoryLoading = ref(false);
const memories = ref([]);

// ---------- 语音：点每条回复上的喇叭才播，不再自动朗读 ----------
let speechEpoch = 0; // 每次点喇叭 +1，旧的一轮自动作废
let playingMsg = null; // 当前占用的那条消息，null = 空闲
let resolvePlay = null; // 放行「等这一段播完」的 await

// 复用同一个 <audio>，在用户手势中解锁，之后隔多久都能播
const player = new Audio();
player.preload = 'auto';
const lipSync = useAudioLipSync(player);
const mouthOpen = lipSync.mouthOpen;
let playerUnlocked = false;
let unlockPromise = null;
const SILENT_WAV =
    'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

/**
 * 浏览器自动播放策略：必须有一次用户手势里的 play()。
 * 用同一个 <audio> 放一帧静音来解锁 —— 换元素不算数（Safari 尤其严）。
 * 返回 Promise，调用方要等它结束，否则它的 pause() 会把正式音频掐掉。
 */
function unlockPlayer() {
    if (playerUnlocked) return Promise.resolve();
    if (unlockPromise) return unlockPromise;
    player.src = SILENT_WAV;
    unlockPromise = player.play()
        .then(() => {
            player.pause();
            playerUnlocked = true;
        })
        .catch(() => {}) // 解锁失败不阻断，正式播放时会再报一次
        .finally(() => { unlockPromise = null; });
    return unlockPromise;
}

function stopSpeech() { // 停播并作废本轮
    speechEpoch += 1;
    if (playingMsg) playingMsg.playState = '';
    playingMsg = null;
    isSpeaking.value = false;
    lipSync.stop();
    player.pause();
    resolvePlay?.(); // pause() 不触发 ended，得手动放行 await 中的播放循环
    resolvePlay = null;
    scheduleEmotionReset();
}

/** 按标点把长文本切成不超过 300 字的段（后端单次上限 500 字） */
function splitForTts(text) {
    const chunks = [];
    let buf = '';
    for (const piece of text.split(/(?<=[。！？!?…\n])/)) {
        if ([...buf].length + [...piece].length > 300 && buf) {
            chunks.push(buf);
            buf = '';
        }
        buf += piece;
    }
    if (buf.trim()) chunks.push(buf);
    return chunks.map((c) => c.trim()).filter((c) => [...c].length >= 2);
}

/** 并发受限的 map：同时最多 limit 个在跑 */
async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const i = next++;
            out[i] = await fn(items[i], i);
        }
    });
    await Promise.all(workers);
    return out;
}

function speakTitle(m) {
    if (m.playState === 'loading') return '正在合成…';
    if (m.playState === 'playing') return '停止';
    if (m.playState === 'error') return m.playError || '语音不可用，点一下重试';
    return '播放语音';
}

/** 点喇叭：没在播就开始播，正在播这条就停 */
async function toggleSpeak(m) {
    if (playingMsg === m) { // 同一条：再点 = 停止
        stopSpeech();
        return;
    }

    stopSpeech(); // 先停掉别的
    const epoch = speechEpoch;
    playingMsg = m;

    await unlockPlayer(); // 必须在点击的同一个手势里解锁，之后 play() 才不会被浏览器拦
    await lipSync.ensureConnected(); // 同一用户手势链路内初始化 Web Audio，防止 Safari 无声
    if (epoch !== speechEpoch) return; // 等解锁期间又点了别的

    clearEmotionResetTimer();
    applyEmotionFromText(m.content);
    await speak(m, epoch);
}

/** 合成整条消息的音频，再按顺序播放 */
async function speak(m, epoch) {
    const chunks = splitForTts(m.content);
    if (!chunks.length) {
        playingMsg = null;
        return;
    }

    m.playState = 'loading';
    m.playError = '';
    let firstError = null;
    try {
        // 并发上限 3：Fish 账号的并发配额是 5（响应头 ratelimit-limit-concurrency），
        // 留余量给别的请求；超出会被 429 打回，整条消息就没声了
        const blobs = await mapLimit(chunks, 3, async (c) => {
            try {
                return await (isGuest.value ? guestTtsBlob(c) : ttsBlob(c));
            } catch (e) {
                firstError ??= e; // 单段失败不拖垮整条，其余照播
                return null;
            }
        });
        if (epoch !== speechEpoch) return; // 期间点了别的 / 取消了

        const playable = blobs.filter(Boolean);
        if (!playable.length) throw firstError ?? new Error('语音合成全部失败');

        m.playState = 'playing';
        isSpeaking.value = true;
        clearEmotionResetTimer();
        lipSync.start();
        // 总等待 ≈ 最慢的一批，而不是所有段累加
        for (const blob of playable) {
            if (epoch !== speechEpoch) break;

            const url = URL.createObjectURL(blob);
            await new Promise((resolve) => {
                resolvePlay = resolve;
                player.onended = player.onerror = () => resolve();
                player.src = url;
                player.play().catch((e) => {
                    console.warn('[tts] 播放被拒绝:', e.name, e.message);
                    resolve();
                });
            });
            resolvePlay = null;
            URL.revokeObjectURL(url);
        }
    } catch (e) {
        console.warn('[tts] 合成失败:', e.message);
        if (epoch === speechEpoch) { // 图标变红，鼠标悬停看原因，再点一下重试
            m.playState = 'error';
            m.playError = e.message;
        }
    } finally {
        resolvePlay = null;
        if (epoch === speechEpoch) {
            isSpeaking.value = false;
            lipSync.stop();
            if (m.playState !== 'error') m.playState = '';
            playingMsg = null;
            scheduleEmotionReset();
        }
    }
}

function scrollToBottom() { // 滚到底部
    const el = listEl.value;
    if (el) el.scrollTop = el.scrollHeight;
}

function onListScroll() {
    const el = listEl.value;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isAtBottom.value = distanceToBottom <= 48;
    showScrollBottom.value = !isAtBottom.value;
}

function jumpToBottom() {
    isAtBottom.value = true;
    showScrollBottom.value = false;
    scrollToBottom();
}

function stopGenerating() {
    chatController?.abort();
}

function categoryLabel(cat) {
    const map = { preference: '偏好', fact: '事实', promise: '约定', relationship: '关系' };
    return map[cat] || '记忆';
}

async function openMemories() {
    if (!user.value) return;
    memoryDrawerOpen.value = true;
    memoryLoading.value = true;
    try {
        memories.value = await fetchMemories();
    } catch {
        memories.value = [];
    } finally {
        memoryLoading.value = false;
    }
}

async function forgetMemory(id) {
    try {
        await deleteMemory(id);
        memories.value = memories.value.filter((m) => m.id !== id);
    } catch (e) {
        alert(e instanceof ApiError ? e.message : '删除失败');
    }
}

async function streamIntoMessage(text, assistantIndex, history = []) {
    const target = messages.value[assistantIndex];
    const isTargetAlive = () => Boolean(target) && messages.value[assistantIndex] === target;
    let pending = '';
    let rafId = 0;

    const flush = () => {
        rafId = 0;
        if (!pending) return;
        if (!isTargetAlive()) {
            pending = '';
            return;
        }
        target.content += pending;
        pending = '';
        if (isAtBottom.value) scrollToBottom();
    };

    clearEmotionResetTimer();
    chatController = new AbortController();
    const onStatus = (st) => {
        if (!isTargetAlive()) return;
        const parts = [];
        if (st.memoryCount) parts.push(`记忆 ${st.memoryCount}`);
        if (st.corpusCount) parts.push(`语料 ${st.corpusCount}`);
        if (parts.length) {
            target.statusText = `已参考 ${parts.join(' · ')}`;
        }
    };
    const onDelta = (delta) => {
        if (!isTargetAlive()) return;
        pending += delta;
        if (delta.includes(']') || delta.includes('>')) {
            applyEmotionFromText(target.content + pending);
        }
        if (!rafId) rafId = requestAnimationFrame(flush);
    };

    try {
        if (isGuest.value) {
            await streamGuestChat({
                text,
                history,
                signal: chatController.signal,
                onStatus,
                onDelta,
            });
        } else {
            await streamChat({
                text,
                signal: chatController.signal,
                onStatus,
                onDelta,
            });
        }
        if (rafId) {
            cancelAnimationFrame(rafId);
            flush();
        }
        if (!isTargetAlive()) return;
        applyEmotionFromText(target.content);
        scheduleEmotionReset();
        if (isGuest.value && target.content.trim()) {
            target.ts = Date.now();
            saveGuestMessages(messages.value);
        }
    } catch (e) {
        if (rafId) {
            cancelAnimationFrame(rafId);
            flush();
        }
        scheduleEmotionReset();
        if (!isTargetAlive()) return;
        if (e?.name === 'AbortError') {
            if (!target.content) {
                target.content = '（已停止生成）';
                target.isError = true;
            } else if (isGuest.value) {
                target.ts = Date.now();
                saveGuestMessages(messages.value);
            }
            return;
        }
        if (!isGuest.value && e instanceof ApiError && e.code === 1005) {
            user.value = null;
            return;
        }
        target.content = `出错：${e.message}`;
        target.isError = true;
    } finally {
        chatController = null;
    }
}

async function loadHistory() {
    try {
        messages.value = await fetchMessages();
    } catch {
        // 后端没起来时静默失败；发消息时会显示具体错误
    }
}

async function doClear() { // 清空历史，不可恢复
    if (streaming.value) return;
    if (isGuest.value) {
        if (!confirm('清空全部本地游客聊天记录？清空后无法恢复。')) return;
        stopSpeech();
        clearGuestMessages();
        messages.value = [];
        return;
    }
    if (!confirm('清空全部聊天记录？数据库里的也会删除，无法恢复。')) return;
    try {
        await clearMessages();
        messages.value = [];
    } catch (e) {
        alert(e instanceof ApiError ? e.message : '清空失败，请稍后重试');
    }
}

async function send() {
    const text = input.value.trim();
    if (!text || streaming.value) return;

    const history = isGuest.value
        ? buildGuestHistory(messages.value, guestConfig.value.maxHistoryMessages)
        : [];

    messages.value.push({ role: 'user', content: text, ts: Date.now() });
    if (isGuest.value) saveGuestMessages(messages.value);
    input.value = '';
    streaming.value = true;
    isAtBottom.value = true;
    showScrollBottom.value = false;

    stopSpeech(); // 发新消息时停掉正在播的旧语音

    messages.value.push({ role: 'assistant', content: '', statusText: '' });
    const index = messages.value.length - 1;

    await nextTick();
    scrollToBottom();

    try {
        await streamIntoMessage(text, index, history);
    } finally {
        streaming.value = false;
        await nextTick();
        if (isAtBottom.value) scrollToBottom();
        inputEl.value?.focus();
    }
}

async function regenerateLast() {
    if (streaming.value || messages.value.length < 2) return;
    const last = messages.value[messages.value.length - 1];
    const prev = messages.value[messages.value.length - 2];
    if (last?.role !== 'assistant' || prev?.role !== 'user') return;

    const history = isGuest.value
        ? buildGuestHistory(messages.value.slice(0, messages.value.length - 2), guestConfig.value.maxHistoryMessages)
        : [];

    streaming.value = true;
    isAtBottom.value = true;
    showScrollBottom.value = false;
    stopSpeech();

    last.content = '';
    last.statusText = '';
    last.isError = false;
    if (isGuest.value) saveGuestMessages(messages.value);
    const index = messages.value.length - 1;

    try {
        await streamIntoMessage(prev.content, index, history);
    } finally {
        streaming.value = false;
        await nextTick();
        if (isAtBottom.value) scrollToBottom();
    }
}

async function enterGuestMode() {
    isGuest.value = true;
    setGuestMode(true);
    messages.value = loadGuestMessages();
    await nextTick();
    scrollToBottom();
    inputEl.value?.focus();
}

function exitGuestMode() {
    stopGenerating();
    stopSpeech();
    setGuestMode(false);
    isGuest.value = false;
    messages.value = [];
}

async function doLogout() {
    await logout();
    user.value = null;
    isGuest.value = false;
    setGuestMode(false);
    messages.value = [];
}

onMounted(async () => {
    window.addEventListener('storage', onCuesStorage);
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        wideMediaQuery = window.matchMedia('(min-width: 900px)');
        isWideEnough.value = wideMediaQuery.matches;
        wideMediaQuery.addEventListener('change', onWideMediaChange);
    }
    const [cfg, p] = await Promise.all([fetchConfig(), fetchPersona().catch(() => null)]);
    maxInputChars.value = cfg.maxInputChars ?? 2000;
    if (cfg.guest) {
        guestConfig.value = {
            enabled: cfg.guest.enabled !== false,
            ttsEnabled: cfg.guest.ttsEnabled !== false,
            maxHistoryMessages: cfg.guest.maxHistoryMessages ?? 20,
        };
    }
    if (p) {
        persona.value = p;
        // persona.avatar 是图片地址时用它，否则保持 emoji
        if (/^(https?:\/\/|\/)/.test(p.avatar ?? '')) avatarUrl.value = p.avatar;
        // 标签页标题固定用 index.html 里的「AI Chat」。
        // 角色名只显示在页面头部，不覆盖 document.title —— 否则浏览器标签上
        // 永远看到的是角色名，看不出是哪个应用。
    }

    try {
        user.value = await fetchMe();
    } catch {
        user.value = null;
    }
    if (user.value) {
        isGuest.value = false;
        setGuestMode(false);
        await loadHistory();
    } else if (guestConfig.value.enabled && isGuestMode()) {
        isGuest.value = true;
        messages.value = loadGuestMessages();
    }
    await nextTick();
    scrollToBottom();
    inputEl.value?.focus();
});

onUnmounted(() => {
    window.removeEventListener('storage', onCuesStorage);
    wideMediaQuery?.removeEventListener('change', onWideMediaChange);
    stopSpeech();
    lipSync.dispose();
    clearEmotionResetTimer();
});
</script>

<style scoped>
.app {
    min-height: 100vh;
    display: grid;
    align-items: center;
    justify-items: center;
    padding: 28px 16px;
    position: relative;
    background-image:
        linear-gradient(180deg, rgba(246, 252, 246, 0.62), rgba(230, 244, 234, 0.72)),
        url('/bg-greenhouse.jpg');
    background-size: cover;
    background-position: 72% center;
    font-family: -apple-system, 'PingFang SC', 'Hiragino Sans GB', sans-serif;
    color: #34443b;
}

/* 底部渐隐：既柔化画面，也盖住图片右下角的水印 */
.app::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 90px;
    background: linear-gradient(transparent, rgba(238, 248, 240, 0.55));
    pointer-events: none;
}

.workspace {
    position: relative;
    z-index: 1;
    width: min(720px, 100%);
    height: min(760px, calc(100vh - 56px));
    display: flex;
    align-items: stretch;
    justify-content: center;
}

.workspace.with-stage {
    width: min(1160px, 100%);
    gap: 18px;
}

.stage-slot {
    width: 380px;
    flex-shrink: 0;
    height: 100%;
}

.shop {
    position: relative;
    z-index: 1;
    width: min(720px, 100%);
    height: 100%;
    display: flex;
    flex-direction: column;
    border-radius: 30px;
    background: rgba(255, 255, 255, 0.62);
    backdrop-filter: blur(22px) saturate(1.15);
    -webkit-backdrop-filter: blur(22px) saturate(1.15);
    border: 1px solid rgba(255, 255, 255, 0.85);
    box-shadow: 0 24px 60px rgba(47, 93, 74, 0.18), 0 2px 0 rgba(255, 255, 255, 0.9) inset;
    overflow: hidden;
}

.workspace.with-stage .shop {
    flex: 1;
    min-width: 0;
    width: auto;
}

header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 18px 22px 14px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.7);
}

.brand { display: flex; align-items: center; gap: 13px; }

.avatar {
    position: relative;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 19px;
    background: radial-gradient(circle at 34% 30%, #ffffff 0%, #d9ecd9 42%, #a8d5ba 100%);
    border: 1px solid #fff;
    box-shadow: 0 4px 14px rgba(47, 93, 74, 0.2);
}

.avatar img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    border-radius: 50%;
}

.title {
    font-family: 'Songti SC', 'STSong', 'SimSun', serif;
    font-size: 19px;
    letter-spacing: 0.08em;
    line-height: 1.15;
}

.sub {
    margin-top: 3px;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    letter-spacing: 0.14em;
    color: #6c837a;
}

.tag {
    padding: 1px 7px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.8);
    border: 1px solid #cfe7d8;
    font-size: 10px;
    color: #2f5d4a;
}

.actions { display: flex; align-items: center; gap: 14px; }
.who { font-size: 12px; color: #6c837a; }
.guest-badge {
    padding: 2px 9px;
    border-radius: 999px;
    background: rgba(168, 213, 186, 0.28);
    border: 1px solid #cfe7d8;
    font-size: 11px;
    color: #2f5d4a;
    white-space: nowrap;
}

.link {
    border: 0;
    background: none;
    padding: 0;
    font-size: 12px;
    color: #6c837a;
    cursor: pointer;
    border-bottom: 1px solid transparent;
    text-decoration: none;
}
.link:hover { border-bottom-color: #cfe7d8; color: #2f5d4a; }
.link.danger:hover { color: #c0574f; border-bottom-color: #e7c3c0; }
.link.stage-toggle.active { color: #2f5d4a; border-bottom-color: #cfe7d8; }
.link:disabled { opacity: 0.4; cursor: not-allowed; }

.mood {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 22px;
    font-size: 12px;
    color: #6c837a;
    background: rgba(255, 255, 255, 0.42);
    border-bottom: 1px solid rgba(255, 255, 255, 0.6);
}

.dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #7fbc9a;
    box-shadow: 0 0 0 3px rgba(168, 213, 186, 0.45);
}

main {
    flex: 1;
    overflow-y: auto;
    padding: 20px 22px 10px;
    display: flex;
    flex-direction: column;
    gap: 16px;
}
main::-webkit-scrollbar { width: 8px; }
main::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.75); border-radius: 8px; }

.day {
    align-self: center;
    font-size: 11px;
    color: #9db5ab;
    letter-spacing: 0.22em;
    padding: 0 12px 2px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.85);
}

.empty { text-align: center; color: #9db5ab; font-size: 13px; padding: 28px 0; }

.row { display: flex; flex-direction: column; gap: 5px; max-width: 78%; }
.row.user { align-self: flex-end; align-items: flex-end; }
.row.assistant { align-self: flex-start; align-items: flex-start; }

.meta { display: flex; align-items: center; gap: 6px; font-size: 11px; color: #8ba39a; letter-spacing: 0.06em; padding: 0 4px; }

/* 每条回复上的喇叭：点一下播这条 */
.speak {
    display: inline-flex;
    align-items: center;
    border: 0;
    background: none;
    padding: 1px 2px;
    line-height: 1;
    color: #8ba39a;
    cursor: pointer;
    opacity: 0.75;
    transition: opacity 0.15s, color 0.15s;
}
.speak:hover { opacity: 1; color: #4fae7d; }


.bubble {
    padding: 12px 15px;
    font-size: 14px;
    line-height: 1.78;
    white-space: pre-wrap;
    border-radius: 18px;
    word-break: break-word;
}

.user .bubble {
    background: linear-gradient(160deg, rgba(201, 232, 211, 0.88), rgba(168, 213, 186, 0.82));
    color: #244035;
    border-bottom-right-radius: 5px;
    border-top-left-radius: 12px;
    box-shadow: 0 4px 14px rgba(79, 138, 104, 0.18);
}

.assistant .bubble {
    background: rgba(255, 255, 255, 0.72);
    border: 1px solid rgba(255, 255, 255, 0.85);
    color: #2c433a;
    border-bottom-left-radius: 5px;
    border-top-right-radius: 12px;
    box-shadow: 0 4px 16px rgba(47, 93, 74, 0.08);
}

form {
    display: flex;
    gap: 10px;
    padding: 14px 18px 12px;
    border-top: 1px solid rgba(255, 255, 255, 0.7);
    background: rgba(255, 255, 255, 0.38);
}

.field {
    flex: 1;
    display: flex;
    align-items: center;
    background: rgba(255, 255, 255, 0.9);
    border: 1px solid rgba(255, 255, 255, 0.95);
    border-radius: 999px;
    padding: 0 18px;
    transition: box-shadow 0.18s, border-color 0.18s;
}
.field:focus-within { border-color: #a8d5ba; box-shadow: 0 0 0 4px rgba(168, 213, 186, 0.35); }

input {
    flex: 1;
    border: 0;
    outline: 0;
    background: transparent;
    padding: 13px 0;
    font-size: 14px;
    color: #34443b;
}
input::placeholder { color: #a9bdb4; }

.send {
    border: 0;
    border-radius: 999px;
    padding: 0 24px;
    font-size: 14px;
    color: #f7fffa;
    background: linear-gradient(160deg, #8fca9f, #4f8a68);
    box-shadow: 0 6px 16px rgba(79, 138, 104, 0.3);
    cursor: pointer;
}
.send.stop {
    background: linear-gradient(160deg, #e28585, #c45656);
    box-shadow: 0 6px 16px rgba(196, 86, 86, 0.28);
}

.status-pill {
    font-size: 11px;
    color: #4f8a68;
    background: rgba(168, 213, 186, 0.28);
    border-radius: 999px;
    padding: 1px 8px;
}

.regen {
    border: 0;
    background: transparent;
    color: #7c978c;
    cursor: pointer;
    font-size: 13px;
    padding: 0 4px;
}
.regen:hover { color: #34443b; }

.to-bottom {
    position: absolute;
    right: 22px;
    bottom: 92px;
    z-index: 5;
    border: 1px solid rgba(168, 213, 186, 0.8);
    background: rgba(255, 255, 255, 0.94);
    color: #4f8a68;
    border-radius: 999px;
    padding: 6px 14px;
    font-size: 12px;
    box-shadow: 0 6px 18px rgba(47, 93, 74, 0.16);
    cursor: pointer;
}

.drawer-mask {
    position: absolute;
    inset: 0;
    z-index: 20;
    background: rgba(28, 46, 36, 0.28);
    display: flex;
    justify-content: flex-end;
}

.drawer {
    width: min(340px, 88%);
    height: 100%;
    background: rgba(250, 254, 251, 0.96);
    backdrop-filter: blur(18px);
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    box-shadow: -8px 0 30px rgba(34, 62, 48, 0.15);
}

.drawer-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-weight: 600;
    font-size: 15px;
    padding-bottom: 10px;
    border-bottom: 1px solid rgba(168, 213, 186, 0.4);
}

.drawer-empty {
    font-size: 13px;
    color: #7c978c;
    margin: 24px 0;
    text-align: center;
}

.memory-list {
    list-style: none;
    margin: 0;
    padding: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.memory-item {
    background: #fff;
    border: 1px solid rgba(168, 213, 186, 0.45);
    border-radius: 12px;
    padding: 10px 12px;
}

.memory-meta {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 4px;
}

.cat {
    font-size: 11px;
    color: #4f8a68;
    background: rgba(168, 213, 186, 0.25);
    padding: 1px 7px;
    border-radius: 999px;
}

.memory-text {
    font-size: 13px;
    line-height: 1.5;
    color: #34443b;
}
.send:hover { filter: brightness(1.06); }
.send:disabled { opacity: 0.45; cursor: not-allowed; filter: none; }

.hint {
    text-align: center;
    font-size: 11px;
    color: #9db5ab;
    letter-spacing: 0.16em;
    padding: 0 0 12px;
}

.login {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    text-align: center;
    padding: 24px;
}

.title-lg {
    font-family: 'Songti SC', 'STSong', serif;
    font-size: 22px;
    letter-spacing: 0.1em;
    margin: 0;
}

.tip { margin: 0; font-size: 13px; color: #6c837a; max-width: 320px; line-height: 1.7; }

.login-actions {
    margin-top: 6px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 12px;
}

.primary {
    padding: 11px 26px;
    border-radius: 999px;
    color: #f7fffa;
    text-decoration: none;
    font-size: 14px;
    background: linear-gradient(160deg, #8fca9f, #4f8a68);
    box-shadow: 0 6px 18px rgba(79, 138, 104, 0.3);
}

.secondary {
    padding: 10px 22px;
    border-radius: 999px;
    border: 1px solid #b9dcc5;
    background: rgba(255, 255, 255, 0.78);
    color: #2f5d4a;
    font-size: 14px;
    cursor: pointer;
    transition: background 0.16s, border-color 0.16s;
}
.secondary:hover {
    background: rgba(255, 255, 255, 0.96);
    border-color: #8fca9f;
}

@media (max-width: 1023px) and (min-width: 900px) {
    .workspace.with-stage {
        width: min(720px, 100%);
        height: min(820px, calc(100vh - 40px));
        flex-direction: column;
        gap: 12px;
    }

    .stage-slot {
        width: 100%;
        height: 220px;
        flex-shrink: 0;
    }

    .workspace.with-stage .shop {
        flex: 1;
        min-height: 0;
        width: 100%;
        height: auto;
    }
}

@media (max-width: 899px) {
    .app {
        justify-items: center;
        padding: 0;
        background-position: 70% 35%;
    }

    .workspace {
        width: 100%;
        height: 100vh;
    }

    .shop {
        width: 100%;
        height: 100vh;
        border-radius: 0;
        border: 0;
    }
}
</style>
