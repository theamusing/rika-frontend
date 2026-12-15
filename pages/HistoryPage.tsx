
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { apiService } from '../services/apiService.ts';
import { Job } from '../types.ts';
import { PixelButton, PixelCard } from '../components/PixelComponents.tsx';
import AspectRatioPreview from '../components/AspectRatioPreview.tsx';
import AnimatedSpritePreview from '../components/AnimatedSpritePreview.tsx';
import { jobFrameAspectRatio } from '../utils/animationDisplay.ts';
import { isSingleImageJob, isAIImageEdit, isFourDirectionCharacter, isJobGenerating, generationActivityLabel, animationEditError } from '../utils/jobTypes.ts';
import GenerationActivity from '../components/GenerationActivity.tsx';
import { Heart, Trash2, AlertTriangle } from 'lucide-react';
import { getSpriteFromCache } from '../utils/dbUtils.ts';
import { animationSpec, ensureOriginalSpriteCache } from '../utils/originalSpriteCache.ts';
import { FOUR_DIRECTION_TURN_ORDER, fourDirectionPlaybackOrder } from '../utils/fourDirectionPlayback.ts';
import GalleryVisibility from '../components/GalleryVisibility.tsx';
import WorkDetailLabel from '../components/WorkDetailLabel.tsx';
import ParameterPanel, { jobParameters } from '../components/ParameterPanel.tsx';

interface HistoryPageProps {
  onJobSelected: (job: Job, page?: number) => void;
  onRegenerate: (params: any) => void;
  onEditRetried: (id: string, page: number) => void;
  initialPage?: number;
  lang?: 'en' | 'zh';
  isLoggedIn?: boolean;
  onLoginRequest?: () => void;
  notice?: string | null;
  onDismissNotice?: () => void;
}

const PAGE_SIZE = 20;
const SHOW_LIKED_ONLY_KEY = 'rika_show_liked_only';
const JOB_TYPE_KEY = 'rika_history_job_type';
const isV2Animation = (job: Job) => Number(job.animation_version ?? job.input_params?.animation_version) === 2;
type CachedPreview = { spriteSheet: string; frameCount?: number; columns?: number; playbackOrder?: readonly number[]; excludedIndices?: number[]; updatedAt: number };
const isSingleFrameJob = isSingleImageJob;

const animationPreview = (job: Job, cacheChecked: boolean, cached?: CachedPreview) => {
  if (!cacheChecked || job.status !== 'succeeded' || isSingleFrameJob(job)) return {};
  let spec: ReturnType<typeof animationSpec>;
  try { spec = animationSpec(job); } catch { return {}; }
  const rawCount = spec.frameCount;
  const frameCount = Math.floor(Number(cached?.frameCount ?? rawCount));
  if (!Number.isFinite(frameCount) || frameCount < 1) return {};
  return {
    animationSrc: cached?.spriteSheet || job.output_images?.[0]?.url,
    frameCount,
    columns: Math.min(cached ? (cached.columns ?? 4) : spec.columns, frameCount),
    fps: isFourDirectionCharacter(job) ? 4 : 12,
    playbackOrder: isFourDirectionCharacter(job) ? (cached ? cached.playbackOrder : FOUR_DIRECTION_TURN_ORDER) : undefined,
    excludedIndices: cached?.excludedIndices,
  };
};

// An edit's input is immutable. Never apply edits or exclusions from the output cache to it.
const editInputPreview = (job: Job | null) => {
  if (!job?.input_animation_url || job.job_type !== 'animation' || !isAIImageEdit(job)) return null;
  try {
    return { animationSrc: job.input_animation_url, ...animationSpec(job) };
  } catch { return null; }
};

const HistoryPage: React.FC<HistoryPageProps> = ({ 
  onJobSelected, 
  onRegenerate,
  onEditRetried,
  initialPage, 
  lang = 'en',
  isLoggedIn = false,
  onLoginRequest,
  notice,
  onDismissNotice
}) => {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedJob, setSelectedJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(initialPage || 0);
  const [totalJobs, setTotalJobs] = useState(0);
  const [gotoPageVal, setGotoPageVal] = useState('');
  const [showLikedOnly, setShowLikedOnly] = useState(() => {
    return localStorage.getItem(SHOW_LIKED_ONLY_KEY) === 'true';
  });
  const [jobType, setJobType] = useState<string | undefined>(() => {
    return localStorage.getItem(JOB_TYPE_KEY) || undefined;
  });
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const retryLock = useRef(false);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState('');
  const [cachedSprites, setCachedSprites] = useState<Record<string, CachedPreview>>({});
  const [checkedCacheIds, setCheckedCacheIds] = useState<Set<string>>(() => new Set());
  
  const lastRefreshTime = useRef<number>(0);
  const isMounted = useRef(true);
  const isFetching = useRef(false);

  const toggleLike = async (e: React.MouseEvent, job: Job) => {
    e.stopPropagation();
    const newLiked = !job.liked;
    
    // Optimistic update
    setJobs(prev => prev.map(j => j.gen_id === job.gen_id ? { ...j, liked: newLiked } : j));
    if (selectedJob?.gen_id === job.gen_id) {
      setSelectedJob(prev => prev ? { ...prev, liked: newLiked } : null);
    }

    try {
      await apiService.setLiked(job.gen_id, newLiked);
    } catch (err) {
      console.error("Failed to set liked status", err);
      // Rollback on error
      setJobs(prev => prev.map(j => j.gen_id === job.gen_id ? { ...j, liked: !newLiked } : j));
      if (selectedJob?.gen_id === job.gen_id) {
        setSelectedJob(prev => prev ? { ...prev, liked: !newLiked } : null);
      }
    }
  };

  const fetchHistory = useCallback(async (isInitial = false, page: number = currentPage, likedOnly: boolean = showLikedOnly, type: string | undefined = jobType) => {
    if (isFetching.current) return;
    isFetching.current = true;
    try {
      if (isInitial) {
        setLoading(true);
        setError(null);
      }
      
      // Fetch total count with liked filter
      const numRes = await apiService.getHistoryNum(likedOnly, type);
      if (isMounted.current) {
        setTotalJobs(numRes.total);
      }
      
      const start = page * PAGE_SIZE;
      const res = await apiService.getHistory(start, PAGE_SIZE, likedOnly, type);
      
      if (isMounted.current) {
        setJobs(res.jobs || []);
        setSelectedJob(prev => prev && isJobGenerating(prev)
          ? res.jobs?.find(job => job.gen_id === prev.gen_id) ?? prev : prev);
        setError(null);
        lastRefreshTime.current = Date.now();
      }
    } catch (err: any) {
      if (isMounted.current && isInitial) setError(err.message || "Failed to load history");
    } finally {
      if (isMounted.current) {
        setLoading(false);
        isFetching.current = false;
      }
    }
  }, [currentPage, showLikedOnly, jobType]);

  useEffect(() => {
    isMounted.current = true;
    fetchHistory(true, currentPage, showLikedOnly, jobType);
    
    // Auto-refresh logic: every 10s check if 30s passed since last fetch
    const autoRefreshInterval = setInterval(() => {
      const now = Date.now();
      if (now - lastRefreshTime.current >= 30000 && !isFetching.current) {
        fetchHistory(false, currentPage, showLikedOnly, jobType);
      }
    }, 10000);

    return () => {
      isMounted.current = false;
      clearInterval(autoRefreshInterval);
    };
  }, [fetchHistory, currentPage, showLikedOnly, jobType]);

  useEffect(() => {
    let active = true;
    const visibleIds = new Set(jobs.map(job => job.gen_id));
    setCachedSprites(previous => {
      const kept = Object.entries(previous).filter(([id]) => visibleIds.has(id));
      return kept.length === Object.keys(previous).length ? previous : Object.fromEntries(kept);
    });
    setCheckedCacheIds(previous => {
      const kept = new Set([...previous].filter(id => visibleIds.has(id)));
      return kept.size === previous.size ? previous : kept;
    });

    let nextIndex = 0;
    const loadNext = async () => {
      while (active && nextIndex < jobs.length) {
        const job = jobs[nextIndex++];
        try {
          let cached;
          if (job.status === 'succeeded' && !isSingleFrameJob(job)) {
            // Preview and Player share the same readable image request and validated cache.
            if (active) setCheckedCacheIds(previous => previous.has(job.gen_id)
              ? previous : new Set(previous).add(job.gen_id));
            cached = await ensureOriginalSpriteCache(job);
          } else cached = await getSpriteFromCache(job.gen_id);
          if (!active) return;
          if (cached?.spriteSheet) {
            const metadata = cached.customData?.frameMetadata;
            const preview: CachedPreview = {
              spriteSheet: cached.spriteSheet,
              frameCount: Array.isArray(metadata) ? metadata.length : undefined,
              columns: cached.customData?.columns,
              playbackOrder: isFourDirectionCharacter(job)
                ? fourDirectionPlaybackOrder(Array.isArray(metadata) ? metadata.length : 4, metadata, cached.customData?.source, cached.customData?.fourDirectionOrderVersion) : undefined,
              excludedIndices: Array.isArray(metadata)
                ? metadata.flatMap((frame: { isExcluded?: boolean }, index: number) => frame?.isExcluded ? [index] : [])
                : undefined,
              updatedAt: cached.updatedAt,
            };
            setCachedSprites(previous => previous[job.gen_id]?.updatedAt === preview.updatedAt
              ? previous : { ...previous, [job.gen_id]: preview });
          } else {
            setCachedSprites(previous => {
              if (!previous[job.gen_id]) return previous;
              const next = { ...previous };
              delete next[job.gen_id];
              return next;
            });
          }
        } catch (err) {
          console.error("Failed to check cache for job", job.gen_id, err);
        } finally {
          if (active) setCheckedCacheIds(previous => previous.has(job.gen_id)
            ? previous : new Set(previous).add(job.gen_id));
        }
      }
    };
    for (let worker = 0; worker < Math.min(4, jobs.length); worker++) void loadNext();
    return () => { active = false; };
  }, [jobs]);

  const handleManualRefresh = () => {
    const now = Date.now();
    if (now - lastRefreshTime.current < 1000) return; 
    lastRefreshTime.current = now;
    fetchHistory(false, currentPage, showLikedOnly, jobType);
  };

  const handleDeleteJob = async () => {
    if (!selectedJob) return;
    setIsDeleting(true);
    try {
      await apiService.deleteHistory(selectedJob.gen_id);
      setJobs(prev => prev.filter(j => j.gen_id !== selectedJob.gen_id));
      setTotalJobs(prev => prev - 1);
      setSelectedJob(null);
      setShowDeleteConfirm(false);
    } catch (err: any) {
      alert(isZh ? `删除失败: ${err.message}` : `Delete failed: ${err.message}`);
    } finally {
      setIsDeleting(false);
    }
  };

  const handleQuickDelete = (e: React.MouseEvent, job: Job) => {
    e.stopPropagation();
    setSelectedJob(job);
    setShowDeleteConfirm(true);
  };

  const totalPages = Math.ceil(totalJobs / PAGE_SIZE);

  const handleNextPage = () => setCurrentPage(prev => prev + 1);
  const handlePrevPage = () => setCurrentPage(prev => Math.max(0, prev - 1));

  const handleGoToPage = () => {
    const pageNum = parseInt(gotoPageVal, 10);
    if (!isNaN(pageNum)) {
      const targetPage = Math.max(1, Math.min(totalPages, pageNum)) - 1;
      setCurrentPage(targetPage);
      setGotoPageVal('');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      handleGoToPage();
    }
  };

  const isZh = lang === 'zh';
  const inputAnimation = editInputPreview(selectedJob);
  const animationEdit = selectedJob?.job_type === 'animation' && isAIImageEdit(selectedJob);
  const failedEdit = selectedJob?.status === 'failed' && isAIImageEdit(selectedJob);
  const hasEditInput = animationEdit ? !!inputAnimation : !!selectedJob?.input_images?.[0]?.url;
  const retryCost = animationEdit ? 3 : 1;

  const retryEdit = async () => {
    if (retryLock.current || !selectedJob || !failedEdit || !hasEditInput) return;
    retryLock.current = true;
    setRetrying(true);
    setRetryError('');
    try {
      const result = await apiService.retryFailedEdit(selectedJob.gen_id);
      if (isMounted.current) onEditRetried(result.gen_id, currentPage);
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      if (isMounted.current) setRetryError(/insufficient credits/i.test(message)
        ? (isZh ? '积分不足，请充值后重试。' : 'Insufficient credits. Please top up and try again.')
        : /original edit input/i.test(message)
          ? (isZh ? '无法读取原始输入，请从编辑器重新提交。' : 'Original input unavailable. Please submit from Player.')
          : /too many requests/i.test(message)
            ? (isZh ? '当前任务较多，请稍后重试。' : 'Too many requests. Please try again later.')
            : (isZh ? '未能确认提交结果，请先刷新仪表盘查看是否已有新任务。' : 'Submission could not be confirmed. Refresh Dashboard to check for a new job before retrying.'));
    } finally {
      retryLock.current = false;
      if (isMounted.current) setRetrying(false);
    }
  };

  const localizedNotice = (() => {
    if (!isZh || !notice) return notice;
    if (notice.startsWith('Prompt optimization')) return '提示词优化阶段失败或超时，请修改提示词或稍后重试。本次任务的积分已退还。';
    if (notice.startsWith('Animation generation could not start')) return '动画生成启动阶段失败，请稍后重试。本次任务的积分已退还。';
    if (notice.startsWith('Animation generation timed out')) return '动画生成阶段超时，请重试。本次任务的积分已退还。';
    if (notice.startsWith('Animation generation failed')) return '动画生成阶段失败，请重试。本次任务的积分已退还。';
    if (notice.startsWith('Result processing failed')) return '生成结果处理阶段失败，请重试。本次任务的积分已退还。';
    return notice;
  })();
  
  // Helper to apply larger font only if text is Chinese
  const zhScale = (enSize: number) => `${isZh ? enSize + 3 : enSize}px`;

  if (!isLoggedIn) {
    return (
      <div className="ui-page space-y-8 text-white">
        <div className="flex flex-wrap justify-between items-center gap-4">
            <h2 className="ui-page-title font-bold uppercase">
              {isZh ? '历史记录' : 'GENERATION ARCHIVE'}
            </h2>
        </div>
        
        <PixelCard className="relative">
          <div className="text-center py-16 space-y-6 flex flex-col items-center">
            <p className="text-white/60 uppercase" style={{ fontSize: zhScale(12) }}>
              {isZh ? '请登录以查看您的生成记录' : 'Please login to view your generations'}
            </p>
            <PixelButton variant="primary" onClick={onLoginRequest} style={{ fontSize: zhScale(10) }}>
              {isZh ? '登录' : 'LOGIN'}
            </PixelButton>
          </div>
        </PixelCard>
      </div>
    );
  }

  return (
    <div className="ui-page space-y-8 text-white">
      <div className="space-y-7">
        <div className="flex flex-wrap justify-between items-center gap-4">
          <h2 className="ui-page-title font-bold uppercase">
            {isZh ? '历史记录' : 'GENERATION ARCHIVE'}
          </h2>
          <PixelButton variant="secondary" onClick={handleManualRefresh} style={{ fontSize: zhScale(10) }}>
            {isZh ? '刷新' : 'Refresh'}
          </PixelButton>
        </div>
        <div className="flex flex-wrap items-center gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className={`px-3 py-1 bg-[#5a2d9c]/40 pixel-border border-[#5a2d9c] text-white/60 text-[10px]`}>
                PAGE {String(currentPage + 1).padStart(2, '0')} / {String(totalPages || 1).padStart(2, '0')}
              </div>
              <select 
                value={jobType || ''} 
                onChange={(e) => {
                  const val = e.target.value || undefined;
                  setJobType(val);
                  if (val) {
                    localStorage.setItem(JOB_TYPE_KEY, val);
                  } else {
                    localStorage.removeItem(JOB_TYPE_KEY);
                  }
                  setCurrentPage(0);
                }}
                className="bg-[#5a2d9c]/20 pixel-border border-[#5a2d9c] text-white/60 text-[10px] px-2 py-1 outline-none cursor-pointer hover:text-white"
                style={{ fontSize: zhScale(8) }}
              >
                <option value="">{isZh ? '全部' : 'ALL'}</option>
                <option value="character">{isZh ? '角色' : 'CHARACTER'}</option>
                <option value="item">{isZh ? '道具' : 'ITEM'}</option>
                <option value="map">{isZh ? '地图' : 'MAP'}</option>
                <option value="animation">{isZh ? '动画' : 'ANIMATION'}</option>
              </select>
            </div>
            <button 
              onClick={() => {
                const newValue = !showLikedOnly;
                setShowLikedOnly(newValue);
                localStorage.setItem(SHOW_LIKED_ONLY_KEY, String(newValue));
                setCurrentPage(0);
              }}
              className={`flex items-center gap-2 px-3 py-1 pixel-border transition-all ${showLikedOnly ? 'bg-red-500/20 border-red-500 text-red-500' : 'bg-[#5a2d9c]/20 border-[#5a2d9c] text-white/40 hover:text-white/60'}`}
              style={{ fontSize: zhScale(8) }}
            >
              <Heart size={12} className={showLikedOnly ? 'fill-red-500' : ''} />
              {isZh ? '仅显示收藏' : 'LIKED ONLY'}
            </button>
        </div>
      </div>

      {localizedNotice && (
        <div className="flex items-start justify-between gap-4 bg-red-500/10 pixel-border border-red-500 p-4 text-red-300">
          <div className="flex items-start gap-3">
            <AlertTriangle size={18} className="shrink-0 mt-0.5" />
            <div>
              <p className="font-bold uppercase" style={{ fontSize: zhScale(10) }}>
                {isZh ? '生成任务已停止' : 'GENERATION STOPPED'}
              </p>
              <p className="mt-1 text-white/70 font-sans" style={{ fontSize: zhScale(10) }}>{localizedNotice}</p>
            </div>
          </div>
          <button onClick={onDismissNotice} className="text-white/50 hover:text-white" aria-label={isZh ? '关闭通知' : 'Dismiss notice'}>×</button>
        </div>
      )}

      {loading ? (
        <div className={`text-center p-20 animate-pulse uppercase text-white/50`} style={{ fontSize: zhScale(10) }}>
          {isZh ? '扫描数据库中...' : 'Scanning Database...'}
        </div>
      ) : error ? (
        <div className="text-center p-20 space-y-4">
          <p className={`text-red-500 uppercase`} style={{ fontSize: zhScale(10) }}>
            {isZh ? '加载失败: ' : 'Archive Error: '}{error}
          </p>
          <PixelButton onClick={() => fetchHistory(true, currentPage)} style={{ fontSize: zhScale(10) }}>
            {isZh ? '重试连接' : 'Retry Connection'}
          </PixelButton>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
          {(() => {
            if (jobs.length === 0) {
              return (
                <div className={`col-span-full text-center py-20 opacity-50 uppercase`} style={{ fontSize: zhScale(10) }}>
                  {isZh ? (showLikedOnly ? '暂无收藏记录' : '此页暂无记录') : (showLikedOnly ? 'No liked records found' : 'No records found on this page')}
                </div>
              );
            }

            return jobs.map((job) => (
              <PixelCard key={job.gen_id} className="group hover:bg-[#5a2d9c]/20 transition-all cursor-pointer" onClick={() => { setRetryError(''); setSelectedJob(job); }}>
                  <AnimatedSpritePreview lang={lang} alt="Job preview" fallbackRatio={jobFrameAspectRatio(job)} maxHeight={256}
                    play={!selectedJob} {...animationPreview(job, checkedCacheIds.has(job.gen_id), cachedSprites[job.gen_id])}
                    src={isSingleFrameJob(job)
                      ? (cachedSprites[job.gen_id]?.spriteSheet || job.output_images?.[0]?.url || job.input_images?.[0]?.url)
                      : undefined}
                    className={`mb-4 pixel-border border-2 border-[#5a2d9c] group-hover:border-white/40 ${
                    isSingleFrameJob(job) ? 'bg-[#2a2a2a]' : 'bg-black/40'
                  }`}>
                      {isJobGenerating(job) && <GenerationActivity label={generationActivityLabel(job, lang)} lang={lang} className="z-10" />}
                      <div 
                        className="absolute top-1 left-1 z-30 p-1 cursor-pointer transition-transform hover:scale-110 active:scale-95"
                        onClick={(e) => toggleLike(e, job)}
                      >
                        <Heart 
                          size={16} 
                          className={`${job.liked ? 'fill-red-500 text-red-500' : 'text-white/40 hover:text-white/70'}`} 
                          strokeWidth={job.liked ? 0 : 2}
                        />
                      </div>
                      {(job.job_type === 'character' || job.job_type === 'item' || job.job_type === 'map' || job.input_params?.motion_type || isV2Animation(job)) && (
                          <div className="absolute top-1 right-1 z-20 px-1.5 py-0.5 bg-[#f7d51d] text-[#2d1b4e] text-[8px] font-bold uppercase">
                              {isV2Animation(job) ? 'V2' : (job.job_type === 'character' ? 'CHARACTER' : (job.job_type === 'item' ? 'ITEM' : (job.job_type === 'map' ? 'MAP' : job.input_params.motion_type)))}
                          </div>
                      )}
                      {job.status === 'failed' && (
                        <button 
                          onClick={(e) => handleQuickDelete(e, job)}
                          className="absolute bottom-2 right-2 z-30 p-1.5 bg-red-600/80 hover:bg-red-600 text-white pixel-border border-red-400 transition-colors"
                          title={isZh ? '删除' : 'DELETE'}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                  </AnimatedSpritePreview>
                  <div className="space-y-2">
                      <div className="flex justify-between items-start">
                          <p className={`font-bold truncate pr-4 text-white/90`} style={{ fontSize: isZh && !job.input_params?.prompt ? '14px' : '10px' }}>
                            {job.input_params?.prompt || (isZh ? '未命名任务' : 'Untitled Job')}
                          </p>
                          <span className={`px-1 border text-[6px] ${
                            job.status === 'succeeded' ? 'border-green-500 text-green-500' : 
                            job.status === 'failed' ? 'border-red-500 text-red-500' : 
                            isJobGenerating(job) ? 'border-yellow-500 text-yellow-500' :
                            'border-white/30 text-white/60'
                          }`}>
                              {job.status.toUpperCase()}
                          </span>
                      </div>
                      <p className={`opacity-40 uppercase text-[6px]`}>
                        {new Date(job.created_at).toLocaleString()}
                      </p>
                  </div>
              </PixelCard>
            ));
          })()}
          </div>

          <div className="flex flex-col md:flex-row justify-center items-center gap-6 py-6 border-t-4 border-[#5a2d9c]/30">
              <div className="flex items-center gap-4">
                <PixelButton variant="secondary" disabled={currentPage === 0} onClick={handlePrevPage} className="w-24" style={{ fontSize: zhScale(10) }}>
                  {isZh ? '上一页' : '< PREV'}
                </PixelButton>
                
                <div className="flex items-center gap-2">
                  <span className="text-white/40 text-[10px] uppercase">{isZh ? '第' : 'PAGE'}</span>
                  <span className="text-white/60 text-[10px]">{currentPage + 1}</span>
                  <span className="text-white/40 text-[10px] uppercase"> / {totalPages || 1} {isZh ? '页' : ''}</span>
                </div>

                <PixelButton 
                  variant="secondary" 
                  disabled={currentPage >= totalPages - 1} 
                  onClick={handleNextPage} 
                  className="w-24" 
                  style={{ fontSize: zhScale(10) }}
                >
                  {isZh ? '下一页' : 'NEXT >'}
                </PixelButton>

                <div className="flex items-center gap-1.5 ml-2 border-l border-white/20 pl-4">
                  <input
                    type="text"
                    value={gotoPageVal}
                    onChange={(e) => setGotoPageVal(e.target.value.replace(/\D/g, ''))}
                    onKeyDown={handleKeyDown}
                    placeholder={isZh ? "页码" : ""}
                    className="w-12 h-8 bg-black/40 text-white font-bold text-center text-xs pixel-border border-[#5a2d9c]/60 outline-none focus:border-[#f7d51d] py-1 px-1"
                  />
                  <PixelButton
                    variant="secondary"
                    onClick={handleGoToPage}
                    className="h-8 min-w-0 px-2"
                    style={{ fontSize: '10px' }}
                  >
                    Go
                  </PixelButton>
                </div>
              </div>

              <div className="flex items-center gap-2 text-white/40 text-[10px] uppercase">
                <span>{isZh ? (showLikedOnly ? '显示收藏' : '显示') : (showLikedOnly ? 'SHOWING LIKED' : 'SHOWING')}</span>
                <span className="text-white/60">
                  {totalJobs > 0 ? currentPage * PAGE_SIZE + 1 : 0} - {Math.min((currentPage + 1) * PAGE_SIZE, totalJobs)}
                </span>
                <span>/</span>
                <span className="text-white/60">{totalJobs}</span>
              </div>
          </div>
        </>
      )}

      {selectedJob && createPortal(
          <div className="fixed inset-0 z-[110] bg-black/90 flex items-center justify-center p-6 pt-9">
              <PixelCard className="max-w-4xl w-full pt-7" title={isZh ? '任务详情' : 'Task Specifications'}>
                <div className="max-h-[calc(100vh-6rem)] overflow-y-auto">
                  <div className="grid grid-cols-1 md:grid-cols-2 items-center gap-x-8 gap-y-3 mb-4">
                    <WorkDetailLabel lang={lang} className="m-0 min-h-8 flex items-center">
                      {animationEdit ? (isZh ? '输入视频' : 'Input Animation')
                        : selectedJob.input_images?.length ? (isZh ? '输入图像' : 'Input Reference')
                        : (isAIImageEdit(selectedJob) ? (isZh ? '编辑结果' : 'Edited Output') : (isZh ? '生成结果' : 'Generated Output'))}
                    </WorkDetailLabel>
                    {selectedJob.status === 'succeeded' &&
                      <GalleryVisibility key={selectedJob.gen_id} generationId={selectedJob.gen_id} lang={lang} />}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                      <div className="space-y-6">
                          {animationEdit ? (
                            inputAnimation ? (
                              <AnimatedSpritePreview key={selectedJob.gen_id} lang={lang}
                                {...inputAnimation} src={selectedJob.input_images?.[0]?.url}
                                alt={isZh ? '输入视频' : 'Input animation'} fps={12}
                                fallbackRatio={jobFrameAspectRatio(selectedJob)} maxHeight={280} fitFrame
                                className="pixel-border border-[#5a2d9c] bg-black/40" />
                            ) : (
                              <div className="space-y-3">
                                {selectedJob.input_images?.[0]?.url && (
                                  <AspectRatioPreview src={selectedJob.input_images[0].url}
                                    alt={isZh ? '首帧' : 'First frame'} maxHeight={160} fitFrame
                                    fallbackRatio={jobFrameAspectRatio(selectedJob)}
                                    className="pixel-border border-[#5a2d9c] bg-black/40" />
                                )}
                                <p className="font-sans text-sm text-white/70">{isZh
                                  ? '此任务未保存完整输入动画。如需重新编辑，请在编辑器中打开原动画。'
                                  : 'The full input was not saved. Open the original animation in Player to edit it again.'}</p>
                              </div>
                            )
                          ) : !!selectedJob.input_images?.length && <div>
                              <div className="grid grid-cols-3 gap-2">
                                  {selectedJob.input_images?.map((img, i) => (
                                      <AspectRatioPreview key={i} src={img.url} alt={`Input ${i}`}
                                        fallbackRatio={jobFrameAspectRatio(selectedJob)} maxHeight={160}
                                        className={`pixel-border border-[#5a2d9c] ${
                                        isSingleFrameJob(selectedJob) ? 'bg-[#2a2a2a]' : 'bg-black/40'
                                      }`} />
                                  ))}
                              </div>
                          </div>}
                          {selectedJob.status === 'succeeded' && selectedJob.output_images?.[0] && (
                              <div>
                                  {(animationEdit || !!selectedJob.input_images?.length) && <WorkDetailLabel lang={lang}>
                                    {isAIImageEdit(selectedJob) ? (isZh ? '编辑结果' : 'Edited Output') : (isZh ? '生成结果' : 'Generated Output')}
                                  </WorkDetailLabel>}
                                  <AnimatedSpritePreview lang={lang} alt="Output" fallbackRatio={jobFrameAspectRatio(selectedJob)}
                                    {...animationPreview(selectedJob, checkedCacheIds.has(selectedJob.gen_id), cachedSprites[selectedJob.gen_id])}
                                    src={((selectedJob.job_type === 'character' || selectedJob.job_type === 'item') && cachedSprites[selectedJob.gen_id])
                                      ? cachedSprites[selectedJob.gen_id].spriteSheet
                                      : (isSingleFrameJob(selectedJob) ? selectedJob.output_images[0].url : undefined)}
                                    className={`pixel-border border-[#5a2d9c] ${
                                    isSingleFrameJob(selectedJob) ? 'bg-[#2a2a2a]' : 'bg-black/40'
                                  }`}>
                                      <div 
                                        className="absolute top-2 left-2 z-30 p-2 cursor-pointer transition-transform hover:scale-110 active:scale-95 bg-black/20 rounded-full"
                                        onClick={(e) => toggleLike(e, selectedJob)}
                                      >
                                        <Heart 
                                          size={24} 
                                          className={`${selectedJob.liked ? 'fill-red-500 text-red-500' : 'text-white/40 hover:text-white/70'}`} 
                                          strokeWidth={selectedJob.liked ? 0 : 2}
                                        />
                                      </div>
                                  </AnimatedSpritePreview>
                              </div>
                          )}
                      </div>
                      <div className="space-y-6">
                          <div className="space-y-4">
                              <ParameterPanel parameters={jobParameters(selectedJob)} lang={lang} />
                              {selectedJob.error && (
                                  <div className="p-4 bg-red-900/20 pixel-border border-red-500">
                                      <p className={`uppercase text-red-500 mb-1`} style={{ fontSize: zhScale(8) }}>
                                        {isZh ? '错误信息' : 'Error Trace'}
                                      </p>
                                      <p className={`opacity-80 text-white`} style={{ fontSize: 8 }}>
                                        {animationEdit ? animationEditError(selectedJob.error, lang) : selectedJob.error}
                                      </p>
                                  </div>
                              )}
                          </div>
                          <div className="flex flex-col gap-3">
                              {failedEdit ? (
                                hasEditInput ? <>
                                  <PixelButton variant="primary" onClick={retryEdit} disabled={retrying} style={{ fontSize: zhScale(10) }}>
                                    {retrying ? (isZh ? '正在提交…' : 'Submitting…') : isZh
                                      ? `重新生成 · ${retryCost} 积分` : `Re-generate · ${retryCost} ${retryCost === 1 ? 'credit' : 'credits'}`}
                                  </PixelButton>
                                  {retryError && <p role="alert" className="font-sans text-sm text-red-300">{retryError}</p>}
                                </> : !animationEdit && <p className="font-sans text-sm text-white/70">
                                  {isZh ? '缺少原始输入，请从编辑器重新提交。' : 'Original input missing. Please submit from Player.'}
                                </p>
                              ) : (
                                <PixelButton variant="primary" onClick={() => onJobSelected(selectedJob, currentPage)} disabled={selectedJob.status === 'failed'} style={{ fontSize: zhScale(10) }}>
                                  {isZh ? '预览' : 'View In Player'}
                                </PixelButton>
                              )}
                              {(selectedJob.job_type === 'character' || selectedJob.job_type === 'item') && !isFourDirectionCharacter(selectedJob) && selectedJob.status === 'succeeded' && (
                                <PixelButton 
                                  variant="primary" 
                                  onClick={() => onRegenerate({ ...selectedJob, action: 'animate' })} 
                                  style={{ fontSize: zhScale(10), backgroundColor: '#f7d51d', color: '#2d1b4e' }}
                                >
                                  {isZh ? '制作动画' : 'ANIMATE'}
                                </PixelButton>
                              )}
                              {!isAIImageEdit(selectedJob) && <PixelButton variant="secondary" onClick={() => onRegenerate(selectedJob)} style={{ fontSize: zhScale(10) }}>
                                {isZh ? '重新生成' : 'Re-generate'}
                              </PixelButton>}
                              <PixelButton variant="secondary" disabled={retrying} onClick={() => setSelectedJob(null)} style={{ fontSize: zhScale(10) }}>
                                {isZh ? '关闭' : 'Close Archive'}
                              </PixelButton>
                              
                              {(selectedJob.status === 'succeeded' || selectedJob.status === 'failed') && (
                                <div className="flex justify-end pt-4">
                                  <button 
                                    disabled={retrying}
                                    onClick={() => setShowDeleteConfirm(true)}
                                    className="p-2 bg-red-900/40 hover:bg-red-600 text-red-500 hover:text-white transition-all pixel-border border-red-500"
                                    title={isZh ? '删除任务' : 'Delete Job'}
                                  >
                                    <Trash2 size={16} />
                                  </button>
                                </div>
                              )}
                          </div>
                      </div>
                  </div>
                </div>
              </PixelCard>
          </div>
      , document.body)}
      {showDeleteConfirm && createPortal(
        <div className="fixed inset-0 z-[130] bg-black/80 flex items-center justify-center p-4 backdrop-blur-sm">
          <PixelCard className="max-w-sm w-full p-6 text-center space-y-6" title={isZh ? '确认删除' : 'CONFIRM DELETE'}>
            <div className="flex justify-center">
              <div className="w-12 h-12 bg-red-500/20 rounded-full flex items-center justify-center text-red-500">
                <AlertTriangle size={24} />
              </div>
            </div>
            <div className="space-y-2">
              <p className="font-bold text-white" style={{ fontSize: zhScale(12) }}>
                {isZh ? '确定要删除吗？' : 'Are you sure?'}
              </p>
              <p className="text-white/60" style={{ fontSize: zhScale(9) }}>
                {isZh ? '此操作不可逆，任务数据将被永久移除。' : 'This action is irreversible. Task data will be permanently removed.'}
              </p>
            </div>
            <div className="flex gap-4">
              <PixelButton 
                variant="danger" 
                className="flex-1" 
                onClick={handleDeleteJob} 
                disabled={isDeleting}
                style={{ fontSize: zhScale(10) }}
              >
                {isDeleting ? (isZh ? '删除中...' : 'DELETING...') : (isZh ? '确认删除' : 'CONFIRM')}
              </PixelButton>
              <PixelButton 
                variant="secondary" 
                className="flex-1" 
                onClick={() => setShowDeleteConfirm(false)}
                disabled={isDeleting}
                style={{ fontSize: zhScale(10) }}
              >
                {isZh ? '取消' : 'CANCEL'}
              </PixelButton>
            </div>
          </PixelCard>
        </div>, document.body)}
    </div>
  );
};

export default HistoryPage;
