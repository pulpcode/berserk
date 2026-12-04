import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AnnotationFeature, AnnotationLayer } from '../src/contracts/annotations';
import type { AnnotationMapGroup } from '../src/web/annotations/map-runtime';
import { OverlapPicker } from '../src/web/annotations/OverlapPicker';
import { annotationPickKey, coincidentAnnotationPoints, visibleAnnotationLayers } from '../src/web/annotations/point-groups';

const at: [number, number] = [116.4, 39.9];
function point(objectId: string, coordinates = at): AnnotationFeature {
  return { objectId, kind: 'point', name: '集合点', geometry: { type: 'Point', coordinates } };
}
function layer(layerId: string, features: AnnotationFeature[], order = 0): AnnotationLayer {
  return { layerId, name: '搜救', order, defaultVisible: true, features };
}
function group(key: string, layers: AnnotationLayer[]): AnnotationMapGroup {
  return {
    key, visibleLayers: layers.map(item => item.layerId),
    version: {
      ref: key === 'own' ? { setId: 'draft', revision: 2 } : { publicationId: key },
      title: '部署', hash: 'test', createdAt: '2026-12-01T00:00:00Z',
      document: { schemaVersion: 1, title: '部署', layers },
    },
  };
}

describe('coincident annotation points', () => {
  it('keeps exact group, layer and object identities and renders the selected member', () => {
    const groups = [group('own', [layer('first', [point('boat')]), layer('next', [point('crew')])]), group('publication', [layer('first', [point('boat')])])];
    const layers = visibleAnnotationLayers(groups);
    const pick = { group: 'own', layerId: 'first', objectId: 'boat' };
    const published = { ...pick, group: 'publication' };
    const top = coincidentAnnotationPoints(layers);
    expect(top.get(annotationPickKey(published))?.representative).toBe(true);
    const selected = coincidentAnnotationPoints(layers, pick);
    expect(selected.get(annotationPickKey(pick))).toEqual({
      representative: true, members: [pick, published, { group: 'own', layerId: 'next', objectId: 'crew' }],
    });
    expect([...selected.values()].filter(item => item.representative)).toHaveLength(1);
  });

  it('excludes hidden, nearby, text and unsaved or preview objects and returns to single markers after moving', () => {
    const own = group('own', [
      layer('visible', [point('a'), point('b'), point('near', [at[0] + 1e-10, at[1]]), { ...point('letter'), kind: 'text' }, point('local')]),
      layer('off', [point('hidden')]),
    ]);
    own.visibleLayers = ['visible'];
    own.unsavedObjectId = 'local';
    const groups = [own, group('preview', [layer('preview', [point('edit')])])];
    const read = () => coincidentAnnotationPoints(visibleAnnotationLayers(groups));
    expect([...read().keys()]).toEqual(['["own","visible","a"]', '["own","visible","b"]']);
    own.version.document.layers[0].features[1] = point('b', [at[0], at[1] + .001]);
    expect(read().size).toBe(0);
  });

  it('follows DOM, GL layer and icon alignment paint order unless explicitly selected', () => {
    const heading = { ...point('heading'), style: { symbolId: 'xf3013-2020.6.2.1' } };
    const upright = { ...point('upright'), style: { symbolId: 'xf3013-2020.6.1.27' } };
    const groups = [group('own', [layer('canvas', [upright, heading], 1), layer('first', [point('ordinary')], 0)])];
    const read = () => [...coincidentAnnotationPoints(visibleAnnotationLayers(groups)).values()].find(item => item.representative)?.members[0].objectId;
    expect(read()).toBe('ordinary');
    groups[0].visibleLayers = ['canvas'];
    expect(read()).toBe('upright');
  });

  it('shows the shared layer/version once and distinguishes same-name objects by their actual IDs', () => {
    const groups = [group('own', [layer('roads', [point('alpha'), point('alpha-2')])])];
    const picks = ['alpha', 'alpha-2'].map(objectId => ({ group: 'own', layerId: 'roads', objectId }));
    const html = renderToStaticMarkup(createElement(OverlapPicker, { groups, picks, select: () => {}, close: () => {} }));
    expect(html.match(/本会话标注 · draft · r2/g)).toHaveLength(1);
    expect(html.match(/搜救/g)).toHaveLength(1);
    expect(html).toContain('对象 alpha<');
    expect(html).toContain('对象 alpha-2<');
  });

  it('identifies different layers and fixed reference versions even when their display names match', () => {
    const groups = [group('own', [layer('roads', [point('same')]), layer('shelters', [point('other')])]), group('released-12345', [layer('roads', [point('same')])])];
    const picks = [...coincidentAnnotationPoints(visibleAnnotationLayers(groups)).values()][0].members;
    const html = renderToStaticMarkup(createElement(OverlapPicker, { groups, picks, select: () => {}, close: () => {} }));
    expect(html).toContain('只读参考');
    expect(html).toContain('本会话标注 · draft · r2');
    expect(html).toContain('搜救（roads）');
    expect(html).toContain('搜救（shelters）');
  });

  it('preserves session ownership on a published baseline before a draft exists', () => {
    const own = group('own', [layer('staging', [point('boat'), point('crew')])]);
    own.version.ref = { publicationId: 'published-base' };
    const picks = ['boat', 'crew'].map(objectId => ({ group: 'own', layerId: 'staging', objectId }));
    const html = renderToStaticMarkup(createElement(OverlapPicker, { groups: [own], picks, select: () => {}, close: () => {} }));
    expect(html).toContain('本会话标注 · 发布版 publishe');
    expect(html).not.toContain('只读参考');
  });
});
