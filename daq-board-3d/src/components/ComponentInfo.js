import { el } from './dom.js';
import { componentSpecs } from '../componentSpecs.js';

/**
 * Side panel showing engineering facts, architecture role, and verified specifications.
 */
export class ComponentInfo {
  constructor(root, { onDeselect, onFocus, onToggleVisible } = {}) {
    this.root = root;
    this.cb = { onDeselect, onFocus, onToggleVisible };
    this.pcbMeta = null;
    this.show(null);
  }

  setPCB(meta) { this.pcbMeta = meta; }

  show(meta, { visible = true } = {}) {
    const r = this.root;
    r.replaceChildren();
    if (!meta) {
      r.append(
        el('h3', '', 'Component Intelligence'),
        el('p', 'muted', 'Click any component in the 3D studio, or select from the directory below to view architecture role, silicon specifications, and electrical parameters.')
      );
      return;
    }

    const head = el('div', 'panel-head');
    head.append(el('h3', '', meta.name));
    const close = el('button', 'link', 'Deselect');
    close.type = 'button';
    close.addEventListener('click', () => this.cb.onDeselect?.());
    head.append(close);

    const badgeRow = el('div', 'badge-row');
    badgeRow.append(el('span', 'badge badge-cat', meta.category));
    if (meta.side) {
      badgeRow.append(el('span', 'badge badge-side', `${meta.side.toUpperCase()} SIDE`));
    }
    r.append(head, badgeRow);

    const specs = componentSpecs[meta.part];
    if (specs) {
      if (specs.systemRole) {
        const roleCard = el('div', 'role-card');
        roleCard.append(el('div', 'role-label', specs.architectureStage || 'System Function'));
        roleCard.append(el('div', 'role-title', specs.systemRole));
        if (specs.description) {
          roleCard.append(el('p', 'role-desc', specs.description));
        }
        r.append(roleCard);
      }

      r.append(el('h4', '', 'Verified Engineering Specifications'));
      const sl = el('dl', 'facts');
      for (const [k, v] of Object.entries(specs)) {
        if (['systemRole', 'architectureStage', 'description'].includes(k)) continue;
        const valStr = Array.isArray(v) ? v.join(' · ') : String(v);
        sl.append(el('dt', '', k.replace(/([A-Z])/g, ' $1').toUpperCase()), el('dd', '', valStr));
      }
      r.append(sl);
    }

    r.append(el('h4', '', 'Mechanical & Geometric Facts'));
    const rows = [
      ['Identifier', meta.id],
      ['Package / Footprint', meta.part],
      ['Triangles', meta.triangles?.toLocaleString?.() ?? meta.triangles],
      ['Bounding Dimensions', meta.sizeMm ? `${meta.sizeMm[0]} × ${meta.sizeMm[1]} × ${meta.sizeMm[2]} mm` : null],
      ['Parent Assembly', meta.parentAssembly]
    ].filter(([, v]) => v !== null && v !== undefined);

    const dl = el('dl', 'facts');
    for (const [k, v] of rows) dl.append(el('dt', '', k), el('dd', '', String(v)));
    r.append(dl);

    const actions = el('div', 'row actions-row');
    const focus = el('button', 'btn btn-sm btn-primary', 'Target Camera');
    focus.type = 'button';
    focus.addEventListener('click', () => this.cb.onFocus?.(meta.id));
    actions.append(focus);

    if (meta.id !== 'PCB') {
      const vis = el('button', 'btn btn-sm', visible ? 'Hide Part' : 'Show Part');
      vis.type = 'button';
      vis.addEventListener('click', () => {
        const next = vis.textContent === 'Show Part';
        vis.textContent = next ? 'Hide Part' : 'Show Part';
        this.cb.onToggleVisible?.(meta.id, next);
      });
      actions.append(vis);
    }
    r.append(actions);
  }
}
