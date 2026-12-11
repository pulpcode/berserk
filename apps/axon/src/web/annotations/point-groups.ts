import { getMapSymbol } from '../../contracts/map-symbols';
import type { AnnotationMapGroup, AnnotationMapPick, AnnotationMapState } from './map-runtime';

export function annotationPickKey({ group, layerId, objectId }: AnnotationMapPick) {
  return JSON.stringify([group, layerId, objectId]);
}

export function visibleAnnotationLayers(groups: AnnotationMapGroup[]) {
  return groups.flatMap(group => group.version.document.layers
    .filter(layer => group.visibleLayers.includes(layer.layerId))
    .sort((a, b) => a.order - b.order)
    .map(layer => ({ group, layer })));
}

interface CoincidentMember {
  representative: boolean;
  members: AnnotationMapPick[];
}

export function coincidentAnnotationPoints(layers: ReturnType<typeof visibleAnnotationLayers>, selected?: AnnotationMapState['selected']) {
  const coordinates = new Map<string, {
    members: AnnotationMapPick[];
    top: AnnotationMapPick;
    rank: number;
    selected?: AnnotationMapPick;
  }>();

  for (const [index, { group, layer }] of layers.entries()) {
    if (group.key === 'preview') continue;
    for (const feature of layer.features) {
      if (feature.kind !== 'point' || feature.geometry.type !== 'Point' || feature.objectId === group.unsavedObjectId) continue;
      const coordinate = JSON.stringify(feature.geometry.coordinates);
      const pick = { group: group.key, layerId: layer.layerId, objectId: feature.objectId };
      // Ordinary DOM markers sit above the canvas. Each GL layer draws upright icons after heading icons.
      const symbolId = feature.style?.symbolId;
      const rank = symbolId ? index * 2 + Number(getMapSymbol(symbolId)?.orientation === 'upright') : Infinity;
      let atPoint = coordinates.get(coordinate);
      if (!atPoint) {
        atPoint = { members: [], top: pick, rank };
        coordinates.set(coordinate, atPoint);
      }
      atPoint.members.push(pick);
      if (rank >= atPoint.rank) { atPoint.top = pick; atPoint.rank = rank; }
      if (selected?.group === pick.group && selected.objectId === pick.objectId
        && (!selected.layerId || selected.layerId === pick.layerId)) atPoint.selected = pick;
    }
  }

  const result = new Map<string, CoincidentMember>();
  for (const { members, top, selected: selectedMember } of coordinates.values()) {
    if (members.length < 2) continue;
    const representative = selectedMember ?? top;
    const picks = [representative, ...members.toReversed().filter(member => member !== representative)];
    for (const member of members) {
      result.set(annotationPickKey(member), { representative: member === representative, members: picks });
    }
  }
  return result;
}
