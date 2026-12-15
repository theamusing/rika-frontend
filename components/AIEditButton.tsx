import React from 'react';
import { PixelButton } from './PixelComponents.tsx';

interface Props {
  lang: 'en' | 'zh';
  disabled: boolean;
  onClick: () => void;
}

export default function AIEditButton({ lang, disabled, onClick }: Props) {
  const zh = lang === 'zh';
  return (
    <PixelButton variant="primary" className="ai-edit-trigger w-full relative overflow-hidden"
      disabled={disabled} onClick={onClick} style={{ fontSize: zh ? 12 : 9 }}>
      <span aria-hidden="true" className="ai-edit-dust" />
      <span className="relative inline-flex items-center gap-2">
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" shapeRendering="crispEdges">
          <path d="M6 2h2v3h2v2h3v2h-3v2H8v3H6v-3H4V9H1V7h3V5h2zM12 0h2v2h2v1h-2v2h-2V3h-2V2h2zM12 12h2v2h-2z"/>
        </svg>
        {zh ? 'AI 编辑' : 'AI EDIT'}
      </span>
    </PixelButton>
  );
}
