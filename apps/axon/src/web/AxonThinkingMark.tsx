import { useId } from 'react';

const AXON_GLYPH_PATH = 'M 186 20 C 164 20 153 42 144 68 C 131 107 122 131 100 148 C 84 160 67 165 52 171 C 32 179 20 195 20 216 C 20 243 38 261 64 261 C 88 261 106 243 112 212 C 115 194 119 176 126 162 C 160 159 206 167 233 182 C 247 190 252 201 268 201 C 286 201 299 188 299 170 C 299 155 291 147 276 141 C 251 131 240 109 231 82 C 220 50 217 20 186 20 Z M 129 154 C 141 132 164 104 188 104 C 205 102 220 112 230 130 C 236 140 238 150 230 156 C 218 167 175 152 129 154 Z';
const AXON_OUTLINE_PATH = 'M 186 20 C 164 20 153 42 144 68 C 131 107 122 131 100 148 C 84 160 67 165 52 171 C 32 179 20 195 20 216 C 20 243 38 261 64 261 C 88 261 106 243 112 212 C 115 194 119 176 126 162 C 160 159 206 167 233 182 C 247 190 252 201 268 201 C 286 201 299 188 299 170 C 299 155 291 147 276 141 C 251 131 240 109 231 82 C 220 50 217 20 186 20 Z';

export function AxonThinkingMark({ running }: { running: boolean }) {
  const id = useId();
  if (!running) return (
    <svg className="axon-thinking-mark" width="18" height="16" viewBox="0 0 320 280" aria-hidden="true">
      <path d={AXON_GLYPH_PATH} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
  const clipId = `${id}-clip`;
  const glowId = `${id}-glow`;
  return (
    <svg className="axon-thinking-mark" width="18" height="16" viewBox="0 0 320 280" aria-hidden="true">
      <defs>
        <clipPath id={clipId}><path d={AXON_GLYPH_PATH} clipRule="evenodd" /></clipPath>
        <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--accent-pulse, #34d3b8)" stopOpacity="1" />
          <stop offset="52%" stopColor="var(--accent, #155e54)" stopOpacity="0.95" />
          <stop offset="100%" stopColor="var(--accent, #155e54)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path className="axon-thinking-base" d={AXON_GLYPH_PATH} fillRule="evenodd" />
      <g clipPath={`url(#${clipId})`}>
        <circle className="axon-impulse-wave" cx="160" cy="140" r="145" fill={`url(#${glowId})`} />
      </g>
      <path className="axon-impulse-stroke" d={AXON_OUTLINE_PATH} fill="none" strokeWidth="11" strokeLinecap="round" />
    </svg>
  );
}
