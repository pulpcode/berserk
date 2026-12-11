import { useState, type Ref } from 'react';
import { Check, Search, X } from 'lucide-react';
import { MAP_SYMBOLS, MAP_SYMBOL_STANDARD, getMapSymbol, type MapSymbolDefinition } from '../../contracts/map-symbols';
import { symbolAssetUrl } from '../map-symbols';

interface SymbolPickerProps {
  value: string;
  select: (id: string) => void;
  disabled?: boolean;
  searchRef?: Ref<HTMLInputElement>;
}

const categories = [...new Set(MAP_SYMBOLS.map(symbol => symbol.category))];
let recentSymbolIds: string[] = [];

function recordRecentSymbol(id: string) {
  if (!id || !getMapSymbol(id)) return;
  recentSymbolIds = [id, ...recentSymbolIds.filter(existing => existing !== id)].slice(0, 6);
}

function symbolSource(symbol: MapSymbolDefinition, full = false) {
  return symbol.sourceKind === 'standard' ? `${full ? MAP_SYMBOL_STANDARD : '标准'} ${symbol.standardRef}` : '应用扩展';
}

export function SymbolPicker({ value, select, disabled = false, searchRef }: SymbolPickerProps) {
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [focusedId, setFocusedId] = useState('');
  const [hoveredId, setHoveredId] = useState('');
  const [recents, setRecents] = useState<string[]>(() => recentSymbolIds);

  const search = query.trim().normalize('NFKC').toLowerCase();
  const textMatches = MAP_SYMBOLS.filter(symbol => [symbol.name, symbol.category, symbolSource(symbol, true), ...symbol.aliases]
    .some(text => text.toLowerCase().includes(search)));
  const matches = activeCategory === 'all' || search
    ? textMatches
    : activeCategory === 'recent'
      ? recents.map(id => getMapSymbol(id)).filter((item): item is MapSymbolDefinition => !!item)
      : textMatches.filter(symbol => symbol.category === activeCategory);

  const description = getMapSymbol(hoveredId || focusedId || value);

  function choose(id: string) {
    recordRecentSymbol(id);
    setRecents(recentSymbolIds);
    select(id);
  }

  return <div className="annotation-symbol-picker">
    <div className="annotation-symbol-search-row">
      <label className="annotation-symbol-search">
        <span className="visually-hidden">查找专业标号</span><Search size={15} aria-hidden="true" />
        <input type="search" ref={searchRef} value={query} placeholder="名称、类别或标准编号" onChange={event => setQuery(event.target.value)} />
      </label>
      {query && <button type="button" className="icon-button annotation-symbol-clear" aria-label="清空搜索" title="清空搜索" onClick={() => setQuery('')}><X size={14} aria-hidden="true" /></button>}
    </div>
    {!search && <div className="annotation-symbol-chips" role="group" aria-label="标号类别筛选">
      <button type="button" aria-pressed={activeCategory === 'all'} onClick={() => setActiveCategory('all')}>全部</button>
      {recents.length > 0 && <button type="button" aria-pressed={activeCategory === 'recent'} onClick={() => setActiveCategory('recent')}>最近使用</button>}
      {categories.map(category => <button key={category} type="button" aria-pressed={activeCategory === category} onClick={() => setActiveCategory(category)}>{category}</button>)}
    </div>}
    <div className="annotation-symbol-grid" role="group" aria-label="专业标号目录"
      onPointerLeave={() => setHoveredId('')}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId('');
      }}>
      {activeCategory === 'recent' && !search ? (
        matches.length > 0 && <section className="annotation-symbol-category">
          <h4>最近使用</h4>
          <div className="annotation-symbol-tiles">
            {matches.map(symbol => <button key={symbol.id} type="button" disabled={disabled} aria-pressed={value === symbol.id}
              aria-label={`${symbol.name} ${symbolSource(symbol)}`}
              title={`${symbol.name} · ${symbolSource(symbol, true)} · ${symbol.orientation === 'heading' ? '可设方向' : '固定直立'}`}
              onPointerEnter={() => setHoveredId(symbol.id)}
              onFocus={() => setFocusedId(symbol.id)} onClick={() => choose(symbol.id)}>
              {value === symbol.id && <Check size={13} aria-hidden="true" className="annotation-symbol-check" />}
              <img src={symbolAssetUrl(symbol.id)} alt="" width="36" height="36" /><span>{symbol.name}</span>
            </button>)}
          </div>
        </section>
      ) : categories.map(category => {
        const items = matches.filter(symbol => symbol.category === category);
        if (!items.length) return null;
        return <section key={category} className="annotation-symbol-category">
          <h4>{category}</h4>
          <div className="annotation-symbol-tiles">
            {items.map(symbol => <button key={symbol.id} type="button" disabled={disabled} aria-pressed={value === symbol.id}
              aria-label={`${symbol.name} ${symbolSource(symbol)}`}
              title={`${symbol.name} · ${symbolSource(symbol, true)} · ${symbol.orientation === 'heading' ? '可设方向' : '固定直立'}`}
              onPointerEnter={() => setHoveredId(symbol.id)}
              onFocus={() => setFocusedId(symbol.id)} onClick={() => choose(symbol.id)}>
              {value === symbol.id && <Check size={13} aria-hidden="true" className="annotation-symbol-check" />}
              <img src={symbolAssetUrl(symbol.id)} alt="" width="36" height="36" /><span>{symbol.name}</span>
            </button>)}
          </div>
        </section>;
      })}
      {!matches.length && <p className="annotation-symbol-empty">没有匹配的标号。</p>}
    </div>
    <p className="annotation-symbol-description">{description
      ? `${description.name} · ${symbolSource(description, true)} · ${description.orientation === 'heading' ? '可设真北方向' : '固定直立'}`
      : `${matches.length} 个标号`}</p>
  </div>;
}
