import type { ReadinessLight } from '@venu4/shared';
import foxCalibrating from '../assets/mascot/fox-calibrating.webp';
import foxGreen from '../assets/mascot/fox-green.webp';
import foxRed from '../assets/mascot/fox-red.webp';
import foxYellow from '../assets/mascot/fox-yellow.webp';

export const FOX_AVATAR_SRC = foxGreen;

interface Props {
  light: ReadinessLight;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const SPRITE_BY_LIGHT: Record<ReadinessLight, { src: string; alt: string }> = {
  green: { src: foxGreen, alt: '活力滿格小狐狸運動員' },
  yellow: { src: foxYellow, alt: '伸展調節小狐狸運動員' },
  red: { src: foxRed, alt: '蓋被充電小狐狸運動員' },
  calibrating: { src: foxCalibrating, alt: '校準觀察小狐狸運動員' },
  partial_missing: { src: foxCalibrating, alt: '查看手錶小狐狸運動員' },
};

const SIZE_CLASSES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'w-14 h-14',
  md: 'w-24 h-24 sm:w-28 sm:h-28',
  lg: 'w-32 h-32 sm:w-40 sm:h-40',
};

export function FoxMascot({ light, size = 'lg', className = '' }: Props) {
  const sprite = SPRITE_BY_LIGHT[light] ?? SPRITE_BY_LIGHT.calibrating;
  return (
    <img
      src={sprite.src}
      alt={sprite.alt}
      draggable={false}
      className={`${SIZE_CLASSES[size]} object-contain select-none fox-float drop-shadow-sm ${className}`}
    />
  );
}
