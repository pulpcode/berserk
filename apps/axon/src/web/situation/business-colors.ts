/**
 * Business layer colours for the situation map (data semantics, not UI theme).
 * Shared by the MapLibre paint expressions and the legend so both always agree.
 * Do not recolour these with UI tokens; see .trellis/spec/backend/situation-map.md.
 */
export const businessColors = {
  roadOpen: '#376e5d',
  roadRestricted: '#a26913',
  roadClosed: '#b34d48',
  neutral: '#687582',
  area: '#62877a',
  pointTyped: '#53687a',
  pointDefault: '#416858',
  unconfirmed: '#a26913',
} as const;
