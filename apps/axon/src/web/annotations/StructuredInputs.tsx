import { useRef, useState } from 'react';
import { CalendarClock, Plus, Trash2 } from 'lucide-react';

export type AttributeValueType = 'string' | 'number' | 'boolean' | 'null';

export interface AttributeRow {
  key: string;
  type: AttributeValueType;
  value: string;
}

export function parsePointCoordinates(text: string): [number, number] | undefined {
  try {
    const parsed = JSON.parse(text);
    if (
      Array.isArray(parsed)
      && parsed.length === 2
      && typeof parsed[0] === 'number'
      && typeof parsed[1] === 'number'
      && Number.isFinite(parsed[0])
      && Number.isFinite(parsed[1])
      && parsed[0] >= -180 && parsed[0] <= 180
      && parsed[1] >= -90 && parsed[1] <= 90
    ) {
      return [parsed[0], parsed[1]];
    }
  } catch {
    // Keep invalid JSON controlled by raw textarea.
  }
  return undefined;
}

export function formatPointCoordinates(lng: number, lat: number): string {
  return JSON.stringify([lng, lat], null, 2);
}

const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype']);

export function parseAttributeRows(text: string): AttributeRow[] | undefined {
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const entries: AttributeRow[] = [];
    for (const key of Object.keys(parsed)) {
      if (forbiddenKeys.has(key)) return undefined;
      const val = (parsed as Record<string, unknown>)[key];
      if (val === null) entries.push({ key, type: 'null', value: '' });
      else if (typeof val === 'string') entries.push({ key, type: 'string', value: val });
      else if (typeof val === 'number' && Number.isFinite(val)) entries.push({ key, type: 'number', value: String(val) });
      else if (typeof val === 'boolean') entries.push({ key, type: 'boolean', value: val ? 'true' : 'false' });
      else return undefined;
    }
    return entries;
  } catch {
    return undefined;
  }
}

export function serializeAttributeRows(rows: AttributeRow[]): string {
  const result: Record<string, string | number | boolean | null> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (!key || forbiddenKeys.has(key)) continue;
    let parsedValue: string | number | boolean | null = row.value;
    if (row.type === 'null') parsedValue = null;
    else if (row.type === 'boolean') parsedValue = row.value === 'true';
    else if (row.type === 'number') {
      const num = Number(row.value);
      parsedValue = row.value.trim() !== '' && Number.isFinite(num) ? num : 0;
    }
    Object.defineProperty(result, key, {
      value: parsedValue,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return JSON.stringify(result, null, 2);
}

export function formatLocalIsoDateTime(date: Date): string {
  const pad = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const hours = pad(offsetMinutes / 60);
  const minutes = pad(offsetMinutes % 60);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${hours}:${minutes}`;
}

export function toDateTimeLocalValue(iso: string): string {
  if (!iso.trim()) return '';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}

export function PointCoordinateInputs({
  coordinates,
  onChange,
}: {
  coordinates: string;
  onChange: (next: string) => void;
}) {
  const point = parsePointCoordinates(coordinates);
  const [draft, setDraft] = useState<{
    lastEmitted: string;
    lng: string;
    lat: string;
  }>(() => ({
    lastEmitted: coordinates,
    lng: point ? String(point[0]) : '',
    lat: point ? String(point[1]) : '',
  }));

  let lngText = draft.lng;
  let latText = draft.lat;
  if (coordinates !== draft.lastEmitted) {
    lngText = point ? String(point[0]) : '';
    latText = point ? String(point[1]) : '';
    setDraft({ lastEmitted: coordinates, lng: lngText, lat: latText });
  }

  if (!point) {
    return <p className="resource-help">当前坐标格式无法拆分为经纬度，请在下方「坐标 JSON」中核对修正。</p>;
  }
  const [lng, lat] = point;
  return (
    <div className="annotation-coord-pair">
      <label>
        经度（°）
        <input
          type="number"
          min="-180"
          max="180"
          step="any"
          value={lngText}
          onChange={event => {
            const raw = event.target.value;
            const nextLng = Number(raw);
            if (raw.trim() !== '' && Number.isFinite(nextLng) && nextLng >= -180 && nextLng <= 180) {
              const nextJson = formatPointCoordinates(nextLng, lat);
              setDraft({ lastEmitted: nextJson, lng: raw, lat: latText });
              onChange(nextJson);
            } else {
              setDraft({ lastEmitted: coordinates, lng: raw, lat: latText });
            }
          }}
        />
      </label>
      <label>
        纬度（°）
        <input
          type="number"
          min="-90"
          max="90"
          step="any"
          value={latText}
          onChange={event => {
            const raw = event.target.value;
            const nextLat = Number(raw);
            if (raw.trim() !== '' && Number.isFinite(nextLat) && nextLat >= -90 && nextLat <= 90) {
              const nextJson = formatPointCoordinates(lng, nextLat);
              setDraft({ lastEmitted: nextJson, lng: lngText, lat: raw });
              onChange(nextJson);
            } else {
              setDraft({ lastEmitted: coordinates, lng: lngText, lat: raw });
            }
          }}
        />
      </label>
    </div>
  );
}

interface DraftAttributeRow extends AttributeRow {
  id: number;
}

export function AttributeRowsEditor({
  attributes,
  onChange,
}: {
  attributes: string;
  onChange: (next: string) => void;
}) {
  const parsed = parseAttributeRows(attributes);
  const [state, setState] = useState<{
    lastEmitted: string;
    nextId: number;
    rows: DraftAttributeRow[] | undefined;
  }>(() => {
    const initial = parseAttributeRows(attributes);
    return {
      lastEmitted: attributes,
      nextId: (initial?.length ?? 0) + 1,
      rows: initial?.map((row, idx) => ({ ...row, id: idx + 1 })),
    };
  });

  let rows = state.rows;
  let nextId = state.nextId;
  if (attributes !== state.lastEmitted) {
    rows = parsed?.map((row, idx) => ({ ...row, id: state.nextId + idx }));
    nextId = state.nextId + (parsed?.length ?? 0);
    setState({ lastEmitted: attributes, nextId, rows });
  }

  if (!rows) {
    return <p className="resource-help">当前业务属性含未完成或特殊格式 JSON，请在下方「业务属性 JSON」中编辑。</p>;
  }

  function updateRow(id: number, patch: Partial<AttributeRow>) {
    const nextRows = rows!.map(row => (row.id === id ? { ...row, ...patch } : row));
    const nextJson = serializeAttributeRows(nextRows);
    setState({ lastEmitted: nextJson, nextId, rows: nextRows });
    onChange(nextJson);
  }

  function addRow() {
    let idx = rows!.length + 1;
    const existingKeys = new Set(rows!.map(row => row.key));
    while (existingKeys.has(`attr_${idx}`)) idx++;
    const nextRows: DraftAttributeRow[] = [...rows!, { id: nextId, key: `attr_${idx}`, type: 'string', value: '' }];
    const nextJson = serializeAttributeRows(nextRows);
    setState({ lastEmitted: nextJson, nextId: nextId + 1, rows: nextRows });
    onChange(nextJson);
  }

  function removeRow(id: number) {
    const nextRows = rows!.filter(row => row.id !== id);
    const nextJson = serializeAttributeRows(nextRows);
    setState({ lastEmitted: nextJson, nextId, rows: nextRows });
    onChange(nextJson);
  }

  const hasInvalidKey = rows.some(row => row.key.trim() !== '' && !/^[A-Za-z0-9_.:-]{1,128}$/.test(row.key.trim()));

  return (
    <div className="annotation-attr-rows">
      {rows.map((row, index) => (
        <div key={row.id} className="annotation-attr-row">
          <input
            aria-label={`属性名 ${index + 1}`}
            placeholder="键名 (如 leader)"
            value={row.key}
            onChange={event => updateRow(row.id, { key: event.target.value })}
          />
          <select
            aria-label={`属性类型 ${index + 1}`}
            value={row.type}
            onChange={event => {
              const type = event.target.value as AttributeValueType;
              updateRow(row.id, {
                type,
                value: type === 'boolean' ? 'true' : type === 'number' ? '0' : '',
              });
            }}
          >
            <option value="string">文字</option>
            <option value="number">数字</option>
            <option value="boolean">布尔</option>
            <option value="null">空值</option>
          </select>
          {row.type === 'boolean' ? (
            <select
              aria-label={`属性值 ${index + 1}`}
              value={row.value === 'false' ? 'false' : 'true'}
              onChange={event => updateRow(row.id, { value: event.target.value })}
            >
              <option value="true">是 (true)</option>
              <option value="false">否 (false)</option>
            </select>
          ) : row.type === 'null' ? (
            <span className="annotation-attr-null">空 (null)</span>
          ) : (
            <input
              aria-label={`属性值 ${index + 1}`}
              type={row.type === 'number' ? 'number' : 'text'}
              step={row.type === 'number' ? 'any' : undefined}
              placeholder="属性值"
              value={row.value}
              onChange={event => updateRow(row.id, { value: event.target.value })}
            />
          )}
          <button
            type="button"
            className="icon-button"
            aria-label={`删除属性 ${row.key || index + 1}`}
            title="删除此属性"
            onClick={() => removeRow(row.id)}
          >
            <Trash2 size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
      {hasInvalidKey && (
        <p className="resource-help">键名须使用英文字母、数字或 _ . : -（例如 leader_name），属性值可填写任意中文说明。</p>
      )}
      <button type="button" className="annotation-attr-add" onClick={addRow}>
        <Plus size={14} aria-hidden="true" />添加键值属性
      </button>
    </div>
  );
}

export function IsoDateTimeField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const pickerRef = useRef<HTMLInputElement>(null);
  return (
    <div className="annotation-datetime-group">
      <label>
        {label}
        <input
          value={value}
          placeholder="例如 2026-11-02T10:00:00+08:00"
          onChange={event => onChange(event.target.value)}
        />
      </label>
      <div className="annotation-datetime-tools">
        <input
          ref={pickerRef}
          type="datetime-local"
          className="annotation-datetime-native"
          tabIndex={-1}
          aria-hidden="true"
          value={toDateTimeLocalValue(value)}
          onChange={event => {
            if (!event.target.value) {
              onChange('');
              return;
            }
            const picked = new Date(event.target.value);
            if (!Number.isNaN(picked.getTime())) {
              onChange(formatLocalIsoDateTime(picked));
            }
          }}
        />
        <button
          type="button"
          title={`通过日历选择${label}`}
          onClick={() => {
            const input = pickerRef.current;
            if (input && 'showPicker' in input && typeof input.showPicker === 'function') {
              try { input.showPicker(); return; } catch { /* Fallback to current time */ }
            }
            onChange(formatLocalIsoDateTime(new Date()));
          }}
        >
          <CalendarClock size={13} aria-hidden="true" />选时间
        </button>
        <button type="button" onClick={() => onChange(formatLocalIsoDateTime(new Date()))}>此刻</button>
        {value && <button type="button" onClick={() => onChange('')}>清空</button>}
      </div>
    </div>
  );
}
