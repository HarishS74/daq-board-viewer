import { el } from './dom.js';

export const CATEGORY_ORDER = [
  'Integrated Circuits', 'Resistors', 'Capacitors', 'Connectors', 'LEDs', 'Power Components', 'Other Components',
];

/** Searchable, category-grouped list with per-component and per-category visibility toggles. */
export class ComponentList {
  constructor(root, searchInput, components, { onSelect, onToggleVisible, onToggleCategory }) {
    this.root = root;
    this.cb = { onSelect, onToggleVisible, onToggleCategory };
    this.rows = new Map(); // id -> { li, btn, eye, meta }
    this.groups = new Map(); // category -> { details, eye, rows[], count }
    this.activeId = null;

    const byCat = new Map();
    for (const c of components) {
      if (!byCat.has(c.category)) byCat.set(c.category, []);
      byCat.get(c.category).push(c);
    }
    const cats = [...CATEGORY_ORDER.filter((c) => byCat.has(c)), ...[...byCat.keys()].filter((c) => !CATEGORY_ORDER.includes(c))];

    for (const cat of cats) {
      const items = byCat.get(cat);
      const details = el('details', 'group');
      const summary = el('summary', 'group-head');
      const title = el('span', 'group-title', cat);
      const count = el('span', 'count', String(items.length));
      const catEye = this._eye(`Toggle all ${cat}`, true);
      catEye.addEventListener('click', (e) => {
        e.preventDefault(); e.stopPropagation();
        const next = catEye.getAttribute('aria-pressed') !== 'true';
        this.cb.onToggleCategory?.(cat, next);
        this._setEye(catEye, next);
        grp.rows.forEach((id) => this._setEye(this.rows.get(id).eye, next));
      });
      summary.append(title, count, catEye);
      const ul = el('ul', 'items');
      const grp = { details, eye: catEye, rows: [], count: items.length };
      for (const meta of items) {
        const li = el('li', 'item');
        const btn = el('button', 'item-btn');
        btn.type = 'button';
        btn.append(el('span', 'item-name', meta.name), el('span', 'item-sub', `${meta.id} · ${meta.part}`));
        btn.addEventListener('click', () => this.cb.onSelect?.(meta.id));
        const eye = this._eye(`Show or hide ${meta.name}`, true);
        eye.addEventListener('click', () => {
          const next = eye.getAttribute('aria-pressed') !== 'true';
          this._setEye(eye, next);
          this.cb.onToggleVisible?.(meta.id, next);
        });
        li.append(btn, eye);
        ul.append(li);
        this.rows.set(meta.id, { li, btn, eye, meta, cat });
        grp.rows.push(meta.id);
      }
      details.append(summary, ul);
      root.append(details);
      this.groups.set(cat, grp);
    }
    this.empty = el('p', 'muted', 'No components match your search.');
    this.empty.hidden = true;
    root.append(this.empty);
    searchInput.addEventListener('input', () => this.filter(searchInput.value));
  }

  _eye(label, on) {
    const b = el('button', 'eye');
    b.type = 'button';
    b.setAttribute('aria-label', label);
    this._setEye(b, on);
    return b;
  }
  _setEye(b, on) { b.setAttribute('aria-pressed', String(on)); b.textContent = on ? '👁' : '🚫'; b.title = on ? 'Visible – click to hide' : 'Hidden – click to show'; }

  filter(q) {
    const s = q.trim().toLowerCase();
    let any = false;
    for (const [cat, g] of this.groups) {
      let shown = 0;
      for (const id of g.rows) {
        const { li, meta } = this.rows.get(id);
        const hit = !s || `${meta.name} ${meta.part} ${meta.id} ${cat}`.toLowerCase().includes(s);
        li.hidden = !hit;
        if (hit) shown++;
      }
      g.details.hidden = shown === 0;
      if (s) g.details.open = shown > 0;
      any ||= shown > 0;
    }
    this.empty.hidden = any;
  }

  setActive(id) {
    this.rows.get(this.activeId)?.btn.classList.remove('active');
    this.activeId = id;
    const r = this.rows.get(id);
    if (r) {
      r.btn.classList.add('active');
      this.groups.get(r.cat).details.open = true;
      r.li.scrollIntoView({ block: 'nearest' });
    }
  }

  setVisible(id, on) { const r = this.rows.get(id); if (r) this._setEye(r.eye, on); }

  showAll() {
    for (const g of this.groups.values()) this._setEye(g.eye, true);
    for (const r of this.rows.values()) this._setEye(r.eye, true);
  }
}
