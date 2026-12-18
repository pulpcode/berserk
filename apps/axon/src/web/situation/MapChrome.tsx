import type { ReactNode } from 'react';
import './map-chrome.css';

export type MapChromeSlot = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'bottom-center';

export function MapChromeRegion({
  slot,
  className,
  children,
}: {
  slot: MapChromeSlot;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`map-chrome-${slot}${className ? ` ${className}` : ''}`}>
      {children}
    </div>
  );
}
