import { Job } from '../types.ts';

export const isJobGenerating = (job: Job | null | undefined): boolean =>
  job?.status === 'queued' || job?.status === 'running';

export const generationActivityLabel = (job: Job, lang: 'en' | 'zh'): string => {
  const isZh = lang === 'zh';
  if (job.job_type === 'animation' && job.input_params?.image_operation === 'edit') {
    return isZh ? '正在编辑动画' : 'Editing animation';
  }
  switch (job.processing_stage) {
    case 'prompt_optimization': return isZh ? '正在优化提示词' : 'Optimizing prompt';
    case 'generation_starting': return isZh ? '正在启动生成' : 'Starting generation';
    case 'generating': return isZh ? '正在生成' : 'Generating';
  }
  if (job.status === 'queued') return isZh ? '排队中' : 'Queued';
  return isZh ? '正在生成' : 'Generating';
};

export const isFourDirectionCharacter = (job: Job | null | undefined): boolean =>
  job?.job_type === 'character' && job.input_params?.character_mode === 'four_direction';

export const isSingleImageJob = (job: Job | null | undefined): boolean =>
  !!job && !isFourDirectionCharacter(job) && ['character', 'item', 'map', 'edit'].includes(job.job_type || '');

export const canAIEditImage = (job: Job | null | undefined): boolean =>
  !!job && job.status === 'succeeded' && (job.job_type === 'character' || job.job_type === 'item');

export const isAIImageEdit = (job: Job | null | undefined): boolean =>
  !!job && (job.input_params?.image_operation === 'edit' || String(job.job_type) === 'edit');

// Keep internal diagnostics out of both the Player notice and the history detail.
export const animationEditError = (error: string | undefined, lang: 'zh' | 'en'): string => {
  const messages = [
    ['Could not prepare the animation input.', '准备输入动画时出错。', 'The input animation could not be prepared.'],
    ['Could not retrieve the edited animation.', '获取编辑结果时出错。', 'The edited animation could not be retrieved.'],
    ['Could not restore the edited animation frames.', '还原像素帧时出错。', 'The edited frames could not be restored.'],
    ['Could not save the edited animation.', '保存动画时出错。', 'The edited animation could not be saved.'],
    ['Could not finalize the edited animation.', '更新动画记录时出错。', 'The animation record could not be updated.'],
  ];
  const match = messages.find(([prefix]) => error?.startsWith(prefix));
  return lang === 'zh'
    ? (match?.[1] ?? '动画编辑失败，请稍后重试。') + '已退还 3 积分。'
    : (match?.[2] ?? 'Animation editing failed. Please try again.') + ' Your 3 credits have been refunded.';
};
