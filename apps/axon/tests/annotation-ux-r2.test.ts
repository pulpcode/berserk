import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AnnotationDocument, AnnotationFeature, AnnotationLayer } from '../src/contracts/annotations';
import type { SituationObject } from '../src/contracts/context';
import { summarizeEditValue } from '../src/web/annotations/EditComparison';
import { annotationFeatureMeta } from '../src/web/annotations/LayerTree';
import { OverlapPicker } from '../src/web/annotations/OverlapPicker';
import {
  formatLocalIsoDateTime,
  formatPointCoordinates,
  parseAttributeRows,
  parsePointCoordinates,
  serializeAttributeRows,
  toDateTimeLocalValue,
} from '../src/web/annotations/StructuredInputs';
import { describeAnnotationChange, VersionDiffList } from '../src/web/annotations/VersionDiffList';
import { compareFeatureEdits } from '../src/web/annotations/edit-changes';

describe('structured plotting inputs', () => {
  it('round-trips valid WGS84 point coordinates and defers invalid JSON to raw textarea', () => {
    expect(parsePointCoordinates('[121.482, 31.235]')).toEqual([121.482, 31.235]);
    expect(parsePointCoordinates(formatPointCoordinates(116.401, 39.902))).toEqual([116.401, 39.902]);
    expect(parsePointCoordinates('[200, 39.9]')).toBeUndefined();
    expect(parsePointCoordinates('{')).toBeUndefined();
  });

  it('parses and serializes typed business attribute rows while refusing forbidden keys', () => {
    const raw = JSON.stringify({ unit: '东港一队', count: 3, confirmed: false, remark: null });
    const rows = parseAttributeRows(raw);
    expect(rows).toEqual([
      { key: 'unit', type: 'string', value: '东港一队' },
      { key: 'count', type: 'number', value: '3' },
      { key: 'confirmed', type: 'boolean', value: 'false' },
      { key: 'remark', type: 'null', value: '' },
    ]);
    expect(JSON.parse(serializeAttributeRows(rows!))).toEqual({
      unit: '东港一队',
      count: 3,
      confirmed: false,
      remark: null,
    });
    expect(JSON.parse(serializeAttributeRows([
      { key: '', type: 'string', value: '暂存未命名' },
      { key: 'commander', type: 'string', value: '王队长' },
    ]))).toEqual({ commander: '王队长' });
    expect(parseAttributeRows('{"__proto__":null}')).toBeUndefined();
    expect(parseAttributeRows('["array"]')).toBeUndefined();
  });

  it('formats local ISO timestamps with explicit timezone offset', () => {
    const sample = new Date('2026-11-02T10:15:30Z');
    const iso = formatLocalIsoDateTime(sample);
    expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
    expect(new Date(iso).getTime()).toBe(sample.getTime());
    expect(toDateTimeLocalValue(iso)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  });
});

describe('readable version diffs, layer metadata and conflict summaries', () => {
  const leftDoc: AnnotationDocument = {
    schemaVersion: 1,
    title: '初稿方案',
    layers: [
      {
        layerId: 'layer-1',
        name: '救援力量',
        order: 0,
        defaultVisible: true,
        features: [
          {
            objectId: 'obj-1',
            kind: 'point',
            name: '1号水罐车',
            informationRole: 'plan',
            geometry: { type: 'Point', coordinates: [116.4, 39.9] },
            style: { symbolId: 'xf3013-2020.6.2.1', heading: 45 },
          },
          {
            objectId: 'obj-removed',
            kind: 'line',
            name: '旧警戒线',
            geometry: { type: 'LineString', coordinates: [[116.4, 39.9], [116.41, 39.91]] },
          },
        ],
      },
    ],
  };

  const rightDoc: AnnotationDocument = {
    schemaVersion: 1,
    title: '修订方案',
    layers: [
      {
        layerId: 'layer-1',
        name: '水上与陆上力量',
        order: 0,
        defaultVisible: true,
        features: [
          {
            objectId: 'obj-1',
            kind: 'point',
            name: '1号主力水罐车',
            informationRole: 'observation',
            geometry: { type: 'Point', coordinates: [116.42, 39.91] },
            style: { symbolId: 'xf3013-2020.6.2.1', heading: 90 },
          },
          {
            objectId: 'obj-added',
            kind: 'polygon',
            name: '东侧集结区',
            informationRole: 'plan',
            geometry: { type: 'Polygon', coordinates: [[[116.4, 39.9], [116.41, 39.9], [116.41, 39.91], [116.4, 39.9]]] },
          },
        ],
      },
    ],
  };

  it('resolves human-readable names and Chinese field labels instead of raw UUIDs and enums', () => {
    const objChange = describeAnnotationChange(
      { kind: 'object', id: 'obj-1', change: 'changed', fields: ['name', 'geometry', 'informationRole'] },
      leftDoc,
      rightDoc,
    );
    expect(objChange).toMatchObject({
      actionLabel: '修改',
      title: '1号主力水罐车',
      subtitle: '所属图层：水上与陆上力量',
      fieldsLabel: '名称、位置几何、信息性质',
    });

    const html = renderToStaticMarkup(createElement(VersionDiffList, {
      changes: [
        { kind: 'title', id: 'title', change: 'changed', fields: ['title'] },
        { kind: 'layer', id: 'layer-1', change: 'changed', fields: ['name'] },
        { kind: 'object', id: 'obj-added', change: 'added', fields: [] },
        { kind: 'object', id: 'obj-removed', change: 'removed', fields: [] },
      ],
      leftDoc,
      rightDoc,
    }));
    expect(html).toContain('「初稿方案」→「修订方案」');
    expect(html).toContain('图层「水上与陆上力量」');
    expect(html).toContain('东侧集结区');
    expect(html).toContain('旧警戒线');
    expect(html).not.toContain('obj-added');
    expect(html).not.toContain('obj-removed');
  });

  it('formats layer tree metadata and CAS conflict values in Chinese', () => {
    const sample: AnnotationFeature = rightDoc.layers[0]!.features[0]!;
    expect(annotationFeatureMeta(sample)).toBe('现场记录 · 点');
    expect(annotationFeatureMeta(leftDoc.layers[0]!.features[1]!)).toBe('线');

    const base = { feature: leftDoc.layers[0]!.features[0]!, layerId: 'layer-1' };
    const local = { feature: sample, layerId: 'layer-1' };
    const latest = {
      feature: { ...sample, geometry: { type: 'Point' as const, coordinates: [116.45, 39.95] as [number, number] } },
      layerId: 'layer-1',
    };
    const diffs = compareFeatureEdits(base, local, latest);
    const geoDiff = diffs.find(d => d.field === 'geometry')!;
    const roleDiff = diffs.find(d => d.field === 'informationRole')!;
    const headingDiff = diffs.find(d => d.field === 'heading')!;
    expect(summarizeEditValue(geoDiff, geoDiff.local)).toBe('经度 116.42, 纬度 39.91');
    expect(summarizeEditValue(roleDiff, roleDiff.local)).toBe('现场记录');
    expect(summarizeEditValue(headingDiff, headingDiff.local)).toBe('90°');
  });

  it('renders co-located annotation and source situation objects in separate OverlapPicker sections', () => {
    const layer: AnnotationLayer = rightDoc.layers[0]!;
    const groups = [{
      key: 'own',
      visibleLayers: ['layer-1'],
      version: { ref: { setId: 'draft', revision: 1 }, title: '部署', hash: 'h', createdAt: '2026-12-03T00:00:00Z', document: rightDoc },
    }];
    const sourceItem: SituationObject = {
      ref: { systemId: 'situation', objectType: 'resource', objectId: 'src-truck-1' },
      name: '来源执勤水罐车',
      revision: 4,
      areaIds: [],
      geometry: { type: 'Point', coordinates: [116.42, 39.91] },
      properties: {},
      effectiveAt: null,
      validTime: null,
    };
    const html = renderToStaticMarkup(createElement(OverlapPicker, {
      groups,
      picks: [{ group: 'own', layerId: layer.layerId, objectId: 'obj-1' }],
      sourceItems: [sourceItem],
      sourceSystems: { situation: '应急态势中心' },
      select: () => {},
      selectSource: () => {},
      close: () => {},
    }));
    expect(html).toContain('此处有 2 个对象');
    expect(html).toContain('地图标注（1）');
    expect(html).toContain('来源态势 · 只读（1）');
    expect(html).toContain('1号主力水罐车');
    expect(html).toContain('来源执勤水罐车');
    expect(html).toContain('应急态势中心');
  });
});
