import { useEffect, useMemo, useRef, useState } from 'react';
import { normalize } from '../format';
import { Icon, type IconName } from './Icon';

export interface Command {
  id: string;
  label: string;
  hint?: string;
  icon: IconName;
  run: () => void;
}

interface Props {
  open: boolean;
  onClose: () => void;
  commands: Command[];
  onAsk: (question: string) => void;
}

export function CommandPalette({ open, onClose, commands, onAsk }: Props) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const results = useMemo(() => {
    const q = normalize(query.trim());
    const list = q ? commands.filter((c) => normalize(`${c.label} ${c.hint ?? ''}`).includes(q)) : commands;
    if (!query.trim()) return list;
    return [...list, { id: 'ask', label: `Hỏi trợ lý AI: “${query.trim()}”`, icon: 'sparkle' as IconName, run: () => onAsk(query.trim()) }];
  }, [query, commands, onAsk]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => setIndex(0), [query]);

  if (!open) return null;

  const run = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Bảng lệnh" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette__search">
          <Icon name="search" size={18} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Gõ để tìm chức năng hoặc đặt câu hỏi…"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={results[index] ? `cmd-${results[index].id}` : undefined}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(results.length - 1, i + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
              else if (e.key === 'Enter') { e.preventDefault(); run(results[index]); }
              else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <ul id="palette-list" role="listbox" className="palette__list">
          {results.map((c, k) => (
            <li key={c.id} id={`cmd-${c.id}`} role="option" aria-selected={k === index}
              className={k === index ? 'is-active' : ''} onMouseEnter={() => setIndex(k)} onClick={() => run(c)}>
              <Icon name={c.icon} size={18} />
              <span>{c.label}</span>
              {c.hint && <small>{c.hint}</small>}
            </li>
          ))}
          {results.length === 0 && <li className="palette__empty">Không tìm thấy lệnh.</li>}
        </ul>
      </div>
    </div>
  );
}
