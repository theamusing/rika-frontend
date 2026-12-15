import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle, Pause, Play } from 'lucide-react';
import { PixelButton, PixelModal } from './PixelComponents.tsx';

export type AIEditSource =
  | { kind: 'image'; image: string; imageType: 'character' | 'item' }
  | { kind: 'animation'; frames: string[]; fps: number; version: 1 | 2 };

interface Props {
  source: AIEditSource;
  lang: 'en' | 'zh';
  onClose: () => void;
  onSubmit: (prompt: string) => Promise<void>;
}

function AnimationPreview({ frames, fps, zh }: { frames: string[]; fps: number; zh: boolean }) {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (!playing || frames.length < 2) return;
    const timer = window.setInterval(() => setIndex(i => (i + 1) % frames.length), 1000 / fps);
    return () => window.clearInterval(timer);
  }, [frames, fps, playing]);
  return (
    <div className="relative w-48 h-48 mx-auto border-2 border-[#5a2d9c] bg-black/20">
      {frames.length > 0 && <img className="w-full h-full object-contain" style={{ imageRendering: 'pixelated' }}
        src={frames[index]} alt={zh ? '待编辑动画' : 'Animation to edit'} />}
      <button type="button" onClick={() => setPlaying(v => !v)} disabled={frames.length < 2}
        className="absolute bottom-1 right-1 flex items-center gap-2 bg-[#0d0221]/90 px-2 py-1 text-[#f7d51d] font-sans text-xs"
        aria-label={playing ? (zh ? '暂停预览' : 'Pause preview') : (zh ? '播放预览' : 'Play preview')}>
        {playing ? <Pause size={12} /> : <Play size={12} />}
        {frames.length} {zh ? '帧' : 'frames'}
      </button>
    </div>
  );
}

const AIImageEditModal: React.FC<Props> = ({ source, lang, onClose, onSubmit }) => {
  const isZh = lang === 'zh';
  const animation = source.kind === 'animation';
  const tip = useId();
  const tutorial = animation
    ? (isZh ? '用一句话描述要改的地方，比如“给角色戴上红围巾”。AI 会编辑所有可见帧，尽量保留原动作。适合换装、改色和增减特效。每次 3 积分。'
      : 'Describe one change, like “Add a red scarf.” AI edits all visible frames while keeping the motion as close as possible. Try outfits, colors or effects. Costs 3 credits.')
    : (isZh ? '描述要修改的地方，比如“把帽子改成蓝色”。AI 会根据当前图片创建新作品，原图保留。每次 1 积分。'
      : 'Describe a change, like “Make the hat blue.” AI edits the current image and saves a new copy. Costs 1 credit.');
  const invalidCount = animation && (source.frames.length < 2 || source.frames.length > 32);
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const busy = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    input.current?.focus();
    return () => { mounted.current = false; };
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy.current || invalidCount || !prompt.trim()) return;
    busy.current = true;
    setSubmitting(true);
    setError('');
    try {
      await onSubmit(prompt.trim());
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '';
      if (mounted.current) setError(/insufficient credits/i.test(message)
        ? (isZh ? '积分不足，请充值后重试。' : 'Insufficient credits. Please top up and try again.')
        : message.includes('Invalid animation sheet')
          ? (isZh ? '请使用每帧宽高均为 32–384 像素的有效动画。' : 'Use a valid animation with frame sides of 32–384 pixels.')
          : (isZh ? '编辑任务未能提交，请检查积分和网络后重试。' : 'Could not start the edit. Please check your credits and connection, then try again.'));
    } finally {
      busy.current = false;
      if (mounted.current) setSubmitting(false);
    }
  };

  return createPortal(
    <PixelModal isOpen onClose={() => { if (!busy.current) onClose(); }}
      title="AI EDIT"
      titleStyle={{ fontSize: isZh ? 14 : 11 }}
      closeButtonStyle={{ fontSize: isZh ? 13 : 10 }}
      closeLabel={submitting ? (isZh ? '正在提交…' : 'SUBMITTING…') : (isZh ? '取消' : 'CANCEL')}>
      <form onSubmit={submit} className="space-y-4">
        {animation ? <AnimationPreview frames={source.frames} fps={source.fps} zh={isZh} />
          : <img src={source.image} alt={isZh ? '当前编辑图像' : 'Current edited image'}
            className="w-48 h-48 mx-auto object-contain border-2 border-[#5a2d9c] bg-black/20"
            style={{ imageRendering: 'pixelated' }} />}
        <div className="relative flex w-fit max-w-full items-center gap-1">
          <label htmlFor="ai-image-edit-prompt" className="block font-sans text-sm text-white/90">
            {animation ? (isZh ? '描述你想如何编辑这个动画' : 'How would you like to edit this animation?')
              : (isZh ? '描述你想如何修改这张图片' : 'Describe how you want to change this image')}
          </label>
          <div className="group inline-flex shrink-0 items-center">
            <button type="button" className="flex h-6 w-6 items-center justify-center text-white/50 hover:text-white focus:text-white cursor-help"
              aria-label={isZh ? 'AI 编辑教程' : 'AI edit tips'} aria-describedby={tip}>
              <HelpCircle size={15} />
            </button>
            <div id={tip} role="tooltip"
              className="absolute bottom-full right-0 mb-1 hidden group-hover:block group-focus-within:block w-56 max-w-full p-2 bg-black/90 text-white pixel-border border-[#5a2d9c] font-sans z-50 normal-case leading-relaxed"
              style={{ fontSize: isZh ? 13 : 11 }}>{tutorial}</div>
          </div>
        </div>
        <textarea ref={input} id="ai-image-edit-prompt" value={prompt}
          onChange={event => setPrompt(event.target.value)} disabled={submitting}
          placeholder={animation ? (isZh ? '例如：给角色加一条红围巾，保持原来的动作' : 'For example: Add a red scarf and keep the original motion.')
            : (isZh ? '例如：把角色改成跳舞姿势' : 'For example: change the character to a dancing pose')}
          rows={4} required maxLength={animation ? 2000 : 4000}
          className="w-full resize-y min-h-28 bg-[#0d0221] border-2 border-[#5a2d9c] p-3 text-white font-sans text-sm leading-relaxed outline-none focus:border-[#f7d51d] placeholder-white/40" />
        <p className="font-sans text-xs leading-relaxed text-white/75">
          {animation ? (isZh ? '只编辑当前可见帧，结果将保存为新动画。原作品保持不变。'
            : 'Only visible frames are edited. The result is saved as a new animation. The original stays intact.')
            : (isZh ? '使用当前图片进行编辑，结果将保存为新作品。' : 'Edits the current image and saves the result as a new work.')}
        </p>
        {invalidCount && <p role="alert" className="font-sans text-sm text-amber-200">
          {isZh ? '请用时间轴上的眼睛图标保留 2–32 个可见帧。' : 'Use the timeline eye icons to keep 2–32 frames visible.'}
        </p>}
        {error && <p role="alert" className="font-sans text-sm text-red-300">{error}</p>}
        <PixelButton type="submit" variant="primary" className="w-full"
          disabled={submitting || invalidCount || !prompt.trim()} style={{ fontSize: isZh ? 13 : 10 }}>
          {submitting ? (isZh ? '正在提交…' : 'SUBMITTING…') : animation
            ? (isZh ? '开始编辑 · 3 积分' : 'EDIT · 3 CREDITS')
            : (isZh ? '开始编辑 · 1 积分' : 'EDIT · 1 CREDIT')}
        </PixelButton>
      </form>
    </PixelModal>, document.body,
  );
};

export default AIImageEditModal;
