import { Marker, type Map as LibreMap } from 'maplibre-gl';
import type { SituationObject } from '../../contracts/context';
import { refKey } from './evidence';
import { getMapDeclutter, type ManagedLabelEntry } from './label-declutter';
import { positionNote, sourceCategory } from './map-data';

/** Labels group coincident source coordinates without moving the reported positions. */
export function createSourceLabels(map: LibreMap, pick: (key: string, event: MouseEvent) => void) {
  let markers: Marker[] = [];
  let renderKey = '';
  const declutterCtrl = getMapDeclutter(map);
  const clear = () => {
    markers.forEach(marker => marker.remove());
    markers = [];
    declutterCtrl.clearNamespace('source');
  };
  return {
    update(objects: SituationObject[], selected: string | undefined, sourceTimes: Record<string, string>, interactive = true) {
      const detailed = map.getZoom() >= 13.5;
      const key = JSON.stringify([objects, selected, sourceTimes, detailed, interactive]);
      if (key === renderKey) {
        declutterCtrl.schedule();
        return;
      }
      renderKey = key;
      clear();
      const groups = new globalThis.Map<string, SituationObject[]>();
      for (const item of objects) {
        if (item.geometry?.type !== 'Point' || !['vehicle', 'facility', 'hydrant'].includes(sourceCategory(item))) continue;
        const coordinate = JSON.stringify(item.geometry.coordinates);
        groups.set(coordinate, [...(groups.get(coordinate) || []), item]);
      }
      const entries: ManagedLabelEntry[] = [];
      let orderIndex = 0;
      for (const [coordinateKey, items] of groups.entries()) {
        const vehicles = items.filter(item => sourceCategory(item) === 'vehicle');
        const facilities = items.filter(item => sourceCategory(item) === 'facility');
        const selectedItem = items.find(item => refKey(item.ref) === selected);
        if (!detailed && !facilities.length && !selectedItem && vehicles.length < 2) continue;
        const element = document.createElement('div');
        element.className = 'source-point-label';
        element.style.pointerEvents = interactive ? 'auto' : 'none';
        element.addEventListener('click', event => event.stopPropagation());
        element.addEventListener('wheel', event => event.stopPropagation());

        const dot = document.createElement('span');
        dot.className = 'source-label-dot';
        dot.setAttribute('aria-hidden', 'true');
        const countBadge = vehicles.length > 1 ? String(vehicles.length) : items.length > 1 ? String(items.length) : '•';
        dot.textContent = countBadge;
        element.append(dot);

        const addItem = (item: SituationObject) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = item.name;
          button.setAttribute('aria-pressed', String(refKey(item.ref) === selected));
          if (!interactive) {
            button.style.pointerEvents = 'none';
            button.tabIndex = -1;
          }
          button.addEventListener('click', event => {
            event.stopPropagation();
            pick(refKey(item.ref), event);
          });
          element.append(button);
          const note = positionNote(item, sourceTimes[item.ref.systemId]);
          if (note) {
            const text = document.createElement('small');
            text.className = 'source-position-note';
            text.textContent = note;
            element.append(text);
          }
        };
        if (facilities.length) facilities.forEach(addItem);
        if (vehicles.length > 1) {
          const count = document.createElement('small');
          count.textContent = detailed ? `同位置记录${vehicles.length}辆` : `${vehicles.length}辆`;
          count.title = `同位置记录${vehicles.length}辆`;
          element.append(count);
        }
        if (detailed) items.filter(item => !facilities.includes(item)).forEach(addItem);
        else if (selectedItem && !facilities.includes(selectedItem)) addItem(selectedItem);

        const coordinates = items[0]!.geometry!;
        if (coordinates.type === 'Point') {
          markers.push(new Marker({ element, anchor: 'left', offset: [22, 0] }).setLngLat(coordinates.coordinates).addTo(map));
          const clusterBonus = items.length > 1 ? 1000 + items.length * 10 : 0;
          const facilityBonus = facilities.length ? 300 : 100;
          const entry: ManagedLabelEntry = {
            key: `source:${coordinateKey}:${orderIndex++}`,
            element,
            align: 'left',
            lngLat: coordinates.coordinates,
            offset: [22, 0],
            priority: clusterBonus + facilityBonus,
            selected: Boolean(selectedItem),
          };
          element.addEventListener('mouseenter', () => { entry.hovered = true; declutterCtrl.schedule(); });
          element.addEventListener('mouseleave', () => { entry.hovered = false; declutterCtrl.schedule(); });
          element.addEventListener('focusin', () => { entry.hovered = true; declutterCtrl.schedule(); });
          element.addEventListener('focusout', event => {
            if (!element.contains(event.relatedTarget as Node | null)) {
              entry.hovered = false;
              declutterCtrl.schedule();
            }
          });
          entries.push(entry);
        }
      }
      declutterCtrl.setNamespace('source', entries);
    },
    destroy() {
      clear();
    },
  };
}
