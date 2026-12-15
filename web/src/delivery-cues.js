// 表演提示（delivery cues）只给 TTS 用：
//   [懒洋洋的，带点笑意]          → 整段去掉（给配音的指示，不是台词）
//   <emphasis>老高兴了</emphasis> → 只去掉标签，保留里面的字
//   <whisper>你先走吧</whisper>    → 同上
// 展示给用户的内容里不能出现这些。

const PAIRED_TAG = /<\/?(?:emphasis|whisper|soft|fast|slow|stress|forceful)>/gi;
const ANY_TAG = /<\/?[a-zA-Z][^>\n]{0,30}>/g;

export function stripDeliveryCues(text = '') {
    return String(text)
        .replace(/\[[^\]\n]{1,80}\]/g, '')
        .replace(PAIRED_TAG, '')
        .replace(ANY_TAG, '')
        .replace(/[ \t]+/g, ' ')
        .replace(/\s*\n\s*/g, ' ')
        .trim();
}
