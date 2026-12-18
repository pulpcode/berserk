import type { Map as LibreMap } from 'maplibre-gl';

export interface LabelRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface DeclutterItem {
  key: string;
  rect: LabelRect;
  priority: number;
}

function rectsOverlap(a: LabelRect, b: LabelRect, padding: number): boolean {
  return (
    a.left - padding < b.right &&
    a.right + padding > b.left &&
    a.top - padding < b.bottom &&
    a.bottom + padding > b.top
  );
}

/**
 * Pure greedy label declutter.
 * Higher priority items win; ties keep input order. Returns keys to collapse.
 */
export function declutter(labels: readonly DeclutterItem[], padding = 4): Set<string> {
  const collapsed = new Set<string>();
  const ordered = labels
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (b.item.priority - a.item.priority) || (a.index - b.index));

  const placed: LabelRect[] = [];
  for (const { item } of ordered) {
    const width = item.rect.right - item.rect.left;
    const height = item.rect.bottom - item.rect.top;
    if (width <= 0 || height <= 0) continue;
    if (placed.some(existing => rectsOverlap(item.rect, existing, padding))) {
      collapsed.add(item.key);
    } else {
      placed.push(item.rect);
    }
  }
  return collapsed;
}

export interface ManagedLabelEntry {
  key: string;
  element: HTMLElement;
  priority: number;
  align: 'left' | 'center';
  lngLat?: [number, number];
  offset?: [number, number];
  selected?: boolean;
  pinned?: boolean;
  naturalWidth?: number;
  naturalHeight?: number;
  hovered?: boolean;
}

export interface MapDeclutterController {
  setNamespace: (namespace: string, entries: ManagedLabelEntry[]) => void;
  clearNamespace: (namespace: string) => void;
  schedule: () => void;
  destroy: () => void;
}

const controllers = new WeakMap<LibreMap, MapDeclutterController>();

export function getMapDeclutter(map: LibreMap): MapDeclutterController {
  const existing = controllers.get(map);
  if (existing) return existing;

  const namespaces = new Map<string, ManagedLabelEntry[]>();
  let rafId = 0;
  let disposed = false;

  const run = () => {
    rafId = 0;
    if (disposed) return;
    const container = map.getContainer();
    if (!container || !container.isConnected) return;
    const bounds = container.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;

    const allEntries: ManagedLabelEntry[] = [];
    for (const entries of namespaces.values()) {
      for (const entry of entries) {
        if (entry.element.isConnected) allEntries.push(entry);
      }
    }
    if (!allEntries.length) return;

    // Batch DOM read pass: capture positions and cache natural expanded sizes.
    const measured: Array<{ entry: ManagedLabelEntry; item?: DeclutterItem }> = [];
    const margin = 48;
    for (const entry of allEntries) {
      const rect = entry.element.getBoundingClientRect();
      const collapsedNow = entry.element.classList.contains('is-collapsed');
      if (!collapsedNow && rect.width > 18 && rect.height > 12) {
        entry.naturalWidth = rect.width;
        entry.naturalHeight = rect.height;
      }
      const w = entry.naturalWidth || rect.width;
      const h = entry.naturalHeight || rect.height;
      if (w <= 0 || h <= 0) {
        measured.push({ entry });
        continue;
      }
      let expanded: LabelRect;
      if (entry.lngLat) {
        const projected = map.project(entry.lngLat);
        const ox = entry.offset?.[0] ?? 0;
        const oy = entry.offset?.[1] ?? 0;
        const anchorX = bounds.left + projected.x + ox;
        const anchorY = bounds.top + projected.y + oy;
        if (entry.align === 'center') {
          expanded = { left: anchorX - w / 2, top: anchorY, right: anchorX + w / 2, bottom: anchorY + h };
        } else {
          expanded = { left: anchorX, top: anchorY - h / 2, right: anchorX + w, bottom: anchorY + h / 2 };
        }
      } else if (entry.align === 'center') {
        const cx = (rect.left + rect.right) / 2;
        expanded = { left: cx - w / 2, top: rect.top, right: cx + w / 2, bottom: rect.top + h };
      } else {
        const cy = (rect.top + rect.bottom) / 2;
        expanded = { left: rect.left, top: cy - h / 2, right: rect.left + w, bottom: cy + h / 2 };
      }
      const inView =
        expanded.right >= bounds.left - margin &&
        expanded.left <= bounds.right + margin &&
        expanded.bottom >= bounds.top - margin &&
        expanded.top <= bounds.bottom + margin;
      if (!inView) {
        measured.push({ entry });
        continue;
      }
      const effectivePriority =
        (entry.selected ? 10000 : 0) +
        (entry.hovered ? 5000 : 0) +
        (entry.pinned ? 4000 : 0) +
        entry.priority;
      measured.push({
        entry,
        item: { key: entry.key, rect: expanded, priority: effectivePriority },
      });
    }

    const items = measured.map(m => m.item).filter((item): item is DeclutterItem => Boolean(item));
    const collapsedKeys = declutter(items, 4);

    // Batch DOM write pass.
    for (const { entry, item } of measured) {
      entry.element.classList.toggle('is-selected', Boolean(entry.selected));
      const shouldCollapse =
        Boolean(item) &&
        !entry.selected &&
        !entry.pinned &&
        !entry.hovered &&
        collapsedKeys.has(entry.key);
      entry.element.classList.toggle('is-collapsed', shouldCollapse);
    }
  };

  const schedule = () => {
    if (disposed || rafId) return;
    rafId = window.requestAnimationFrame(run);
  };

  map.on('move', schedule);
  map.on('zoom', schedule);
  map.on('moveend', schedule);
  map.on('zoomend', schedule);
  map.on('resize', schedule);

  const controller: MapDeclutterController = {
    setNamespace(namespace, entries) {
      namespaces.set(namespace, entries);
      schedule();
    },
    clearNamespace(namespace) {
      namespaces.delete(namespace);
      schedule();
    },
    schedule,
    destroy() {
      disposed = true;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      map.off('move', schedule);
      map.off('zoom', schedule);
      map.off('moveend', schedule);
      map.off('zoomend', schedule);
      map.off('resize', schedule);
      namespaces.clear();
      controllers.delete(map);
    },
  };

  controllers.set(map, controller);
  return controller;
}
