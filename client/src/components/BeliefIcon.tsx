import type { BeliefSystem } from '../store';

interface BeliefIconProps {
  belief: BeliefSystem;
  size?: number;
  className?: string;
}

/**
 * 定制极细线条静奢风格「四大决策体系」图标
 */
export function BeliefIcon({ belief, size = 16, className }: BeliefIconProps) {
  switch (belief) {
    case 'bazi':
      // 东方罗盘 · 干支星环
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="12" cy="12" r="4.2" stroke="currentColor" strokeWidth="1.2" opacity="0.85" />
          <path d="M12 3V5.2M12 18.8V21M3 12H5.2M18.8 12H21" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <path d="M12 7.8A2.1 2.1 0 0 1 12 12A2.1 2.1 0 0 0 12 16.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <circle cx="12" cy="9.9" r="0.85" fill="currentColor" />
          <circle cx="12" cy="14.1" r="0.85" fill="currentColor" opacity="0.55" />
        </svg>
      );
    case 'tarot':
      // 塔罗星芒 · 牌面月印
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="5" y="2.8" width="14" height="18.4" rx="2.6" stroke="currentColor" strokeWidth="1.4" />
          <rect x="7.4" y="5.2" width="9.2" height="13.6" rx="1.2" stroke="currentColor" strokeWidth="0.9" opacity="0.45" />
          <path d="M12 7.6L13.1 10.9L16.4 12L13.1 13.1L12 16.4L10.9 13.1L7.6 12L10.9 10.9L12 7.6Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
        </svg>
      );
    case 'mbti':
      // 四象棱镜 · 人格节点
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M12 3.2L20.8 12L12 20.8L3.2 12L12 3.2Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          <path d="M12 7.2L16.8 12L12 16.8L7.2 12L12 7.2Z" stroke="currentColor" strokeWidth="1.15" opacity="0.65" />
          <circle cx="12" cy="12" r="1.6" fill="currentColor" />
        </svg>
      );
    case 'rational':
      // 精密星轨 · 科学刻度
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <ellipse cx="12" cy="12" rx="9.2" ry="4.1" stroke="currentColor" strokeWidth="1.35" transform="rotate(-32 12 12)" />
          <ellipse cx="12" cy="12" rx="9.2" ry="4.1" stroke="currentColor" strokeWidth="1.35" transform="rotate(32 12 12)" opacity="0.72" />
          <circle cx="12" cy="12" r="2" fill="currentColor" />
          <circle cx="19.2" cy="7.6" r="1.2" fill="currentColor" />
        </svg>
      );
  }
}
