import { ALL_LAND, BRIDGE, BRIDGE_CORNERS, AIRPORT_LAND, HARBOUR_PIERS, ISLAND_JETTY, ISLAND_LAND, RAILWAY_LAND, SHORES, shorePoint, type Land } from '../world/land.ts';
import { DISTRICT_ROADS } from '../world/Districts.ts';
import { NORTH_QUARTER_STREETS as CITY_ROADS } from '../world/NorthQuarter.ts';
import { KAIRO_DISTRICTS } from '../../data/kairoRegistry';
import { getIslandConfig, ISLAND_REGISTRY } from '../islands/IslandRegistry';
import type { AABB2D } from '../navigation/NavigationManager';
import {
  buildPlaces,
  centreView,
  clampView,
  filterPlaces,
  fitView,
  islandAt,
  nearestPlace,
  toWorld,
  zoomView,
  type MapPlace,
  type Point,
  type Route,
  type View,
} from './mapModel';

export type MapHost = {
  anchors(): { id: string; name: string; x: number; z: number }[];
  bounds(): AABB2D;
  obstacles(): AABB2D[];
  player(): Point & { yaw: number };
  route(place: MapPlace): Route;
  mode(): 'town' | 'adventure';
  driving(): boolean;
  /** Where the current delivery is to be dropped. */
  goal?(): Point | null;
  walk(place: MapPlace): void;
  guide(place: MapPlace): void;
  canOpen(): boolean;
  opened(): void;
};

const SVG = 'http://www.w3.org/2000/svg';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function shape(tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

/** The World Map panel: a schematic drawn from the loaded scene's own coordinates. */
function filterPlanned(query: string) {
  const q = query.trim().toLowerCase();
  return KAIRO_DISTRICTS.filter((d) => d.status === 'planned' && d.name.toLowerCase().includes(q));
}

export class WorldMap {
  private root = el('div', 'wmap');
  private context = el('p', 'wmap-context');
  private search = el('input', 'wmap-search');
  private list = el('ul', 'wmap-list');
  private detail = el('p', 'wmap-detail');
  private action = el('button', 'wmap-go');
  private svg = shape('svg', { class: 'wmap-svg', 'aria-hidden': 'true' }) as SVGSVGElement;
  private baseLayer = shape('g', {});
  private routeLayer = shape('polyline', { class: 'wmap-route' });
  private markerLayer = shape('g', {});
  private playerMarker = shape('polygon', { class: 'wmap-player' });
  private goalMarker = shape('circle', { class: 'wmap-goal' });
  private closeButton = el('button', 'wmap-close', '×');
  private places: MapPlace[] = [];
  private selected: MapPlace | null = null;
  private view: View = { x: 0, z: 0, width: 1, height: 1 };
  private fitted: View = this.view;
  private returnFocus: HTMLElement | null = null;

  constructor(parent: HTMLElement, private host: MapHost) {
    this.root.hidden = true;
    this.root.id = 'w-map';
    const panel = el('section', 'wmap-panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', 'World map');

    const head = el('header', 'wmap-head');
    const titles = el('div');
    titles.append(el('h2', '', 'World Map'), this.context);
    this.closeButton.type = 'button';
    this.closeButton.setAttribute('aria-label', 'Close map');
    head.append(titles, this.closeButton);

    const stage = el('div', 'wmap-stage');
    this.svg.append(this.baseLayer, this.routeLayer, this.markerLayer, this.goalMarker, this.playerMarker);
    const tools = el('div', 'wmap-tools');
    for (const [label, name, run] of [
      ['+', 'Zoom map in', () => this.zoom(1.4)],
      ['−', 'Zoom map out', () => this.zoom(1 / 1.4)],
      ['Fit', 'Fit the whole world', () => this.fit()],
      ['Me', 'Centre on my explorer', () => this.centreOnPlayer()],
    ] as const) {
      const button = el('button', '', label);
      button.type = 'button';
      button.setAttribute('aria-label', name);
      button.addEventListener('click', run);
      tools.append(button);
    }
    stage.append(this.svg, tools);

    const side = el('div', 'wmap-side');
    this.search.type = 'search';
    this.search.placeholder = 'Search places or districts';
    this.search.setAttribute('aria-label', 'Search places or districts');
    this.detail.setAttribute('role', 'status');
    this.action.type = 'button';
    this.action.hidden = true;
    side.append(this.search, this.list, this.detail, this.action);

    panel.append(head, stage, side);
    this.root.append(panel);
    parent.append(this.root);

    this.closeButton.addEventListener('click', () => this.close());
    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) this.close();
    });
    this.search.addEventListener('input', () => this.renderList());
    this.action.addEventListener('click', () => {
      const place = this.selected;
      if (!place) return;
      this.close();
      if (this.host.mode() === 'town') this.host.walk(place);
      else this.host.guide(place);
    });
    addEventListener('keydown', (e) => this.onKey(e));
    addEventListener('resize', () => {
      if (this.isOpen) this.fit();
    });
    this.bindPointer();
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open() {
    if (this.isOpen || !this.host.canOpen()) return;
    this.returnFocus = document.activeElement as HTMLElement | null;
    this.places = buildPlaces(this.host.anchors());
    this.root.hidden = false;
    this.host.opened();
    this.search.value = '';
    this.drawBase();
    this.fit();
    // Positions and buildings may have changed since the last visit.
    this.select(this.places.find((p) => p.id === this.selected?.id) ?? null);
    this.tick();
    this.closeButton.focus({ preventScroll: true });
  }

  close() {
    if (!this.isOpen) return;
    this.root.hidden = true;
    this.returnFocus?.focus?.({ preventScroll: true });
  }

  /** Keeps the player marker current while the world carries on underneath. */
  tick() {
    if (!this.isOpen) return;
    const p = this.host.player();
    const u = this.unit();
    const goal = this.host.goal?.() ?? null;
    this.goalMarker.setAttribute('r', goal ? String(9 * u) : '0');
    if (goal) {
      this.goalMarker.setAttribute('cx', String(goal.x));
      this.goalMarker.setAttribute('cy', String(goal.z));
    }
    this.playerMarker.setAttribute('points', `0,${11 * u} ${-7 * u},${-7 * u} 0,${-3 * u} ${7 * u},${-7 * u}`);
    this.playerMarker.setAttribute('transform', `translate(${p.x} ${p.z}) rotate(${(-p.yaw * 180) / Math.PI})`);
    const island = getIslandConfig(islandAt(p.x)).name;
    const near = nearestPlace(this.places, p);
    const text = near ? `You are on ${island}, near ${near.name}` : `You are on ${island}`;
    if (this.context.textContent !== text) this.context.textContent = text;
  }

  private onKey(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target instanceof Element ? e.target : null;
    const typing = Boolean(target?.closest('input, textarea, select, [contenteditable]'));
    if (!this.isOpen) {
      if (e.code === 'KeyM' && !typing && !e.repeat) this.open();
      return;
    }
    if (e.code === 'Escape' || (e.code === 'KeyM' && !typing && !e.repeat)) {
      e.preventDefault();
      this.close();
    } else if (e.code === 'Tab') {
      const items = [...this.root.querySelectorAll<HTMLElement>('button, input')].filter((n) => !n.hidden);
      const first = items[0];
      const last = items[items.length - 1];
      const inside = this.root.contains(document.activeElement);
      if (e.shiftKey && (!inside || document.activeElement === first)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
        e.preventDefault();
        first?.focus();
      }
    }
  }

  private size() {
    const r = this.svg.getBoundingClientRect();
    return { width: r.width || 1, height: r.height || 1 };
  }

  /** World units per screen pixel, so markers keep their size at any zoom. */
  private unit() {
    return this.view.width / this.size().width;
  }

  private fit() {
    this.fitted = fitView(this.host.bounds(), this.size(), 24);
    this.setView(this.fitted);
  }

  private zoom(factor: number, about?: Point) {
    const centre = { x: this.view.x + this.view.width / 2, z: this.view.z + this.view.height / 2 };
    this.setView(zoomView(this.view, this.fitted, factor, about ?? centre));
  }

  private centreOnPlayer() {
    const zoomed = zoomView(this.view, this.fitted, this.view.width / (this.fitted.width / 2.5), this.host.player());
    this.setView(centreView(zoomed, this.host.player()));
  }

  private setView(view: View) {
    this.view = clampView(view, this.host.bounds());
    this.svg.setAttribute('viewBox', `${this.view.x} ${this.view.z} ${this.view.width} ${this.view.height}`);
    this.drawMarkers();
    this.tick();
  }

  private bindPointer() {
    const pointers = new Map<number, { x: number; y: number }>();
    let travelled = 0;
    const local = (x: number, y: number) => {
      const r = this.svg.getBoundingClientRect();
      return toWorld(this.view, { width: r.width, height: r.height }, x - r.left, y - r.top);
    };
    const spread = () => {
      const [a, b] = [...pointers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    this.svg.addEventListener('pointerdown', (e) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) travelled = 0;
    });
    this.svg.addEventListener('pointermove', (e) => {
      const last = pointers.get(e.pointerId);
      if (!last) return;
      const before = pointers.size === 2 ? spread() : 0;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      travelled += Math.hypot(e.clientX - last.x, e.clientY - last.y);
      // Capture only once it is clearly a drag, so a tap still clicks the marker under it.
      if (travelled > 6 && !this.svg.hasPointerCapture(e.pointerId)) this.svg.setPointerCapture(e.pointerId);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        if (before > 0) this.zoom(spread() / before, local((a.x + b.x) / 2, (a.y + b.y) / 2));
      } else if (travelled > 6) {
        const u = this.unit();
        this.setView({ ...this.view, x: this.view.x - (e.clientX - last.x) * u, z: this.view.z - (e.clientY - last.y) * u });
      }
    });
    const end = (e: PointerEvent) => pointers.delete(e.pointerId);
    this.svg.addEventListener('pointerup', end);
    this.svg.addEventListener('pointercancel', end);
    this.svg.addEventListener('pointerleave', end);
    this.svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom((e as WheelEvent).deltaY > 0 ? 0.85 : 1.18, local((e as WheelEvent).clientX, (e as WheelEvent).clientY));
    }, { passive: false });
  }

  private drawBase() {
    const rect = (l: Land, kind: string, rx = 0) => shape('rect', {
      x: l.minX, y: l.minZ, width: l.maxX - l.minX, height: l.maxZ - l.minZ, rx, class: kind,
    });
    const land = ALL_LAND.map((l) => rect(l, l === ISLAND_JETTY || HARBOUR_PIERS.includes(l) || BRIDGE.includes(l) || BRIDGE_CORNERS.includes(l) ? 'wmap-bridge' : 'wmap-land'));
    const shores = SHORES.map((s) => shape('path', {
      d: `M${s.points.map(([along, reach]) => shorePoint(s, along, reach).join(' ')).join('L')}Z`, class: 'wmap-land',
    }));
    const roads = [...CITY_ROADS, ...DISTRICT_ROADS].map((r) => rect(r, 'wmap-road'));
    const solids = this.host.obstacles()
      .map((o) => `M${o.minX} ${o.minZ}H${o.maxX}V${o.maxZ}H${o.minX}Z`)
      .join('');
    const names = ISLAND_REGISTRY.map((island) => {
      const home = island.id === 'main_city';
      const x = home ? (RAILWAY_LAND.minX + RAILWAY_LAND.maxX) / 2 : (ISLAND_LAND.minX + ISLAND_LAND.maxX) / 2;
      const z = home ? AIRPORT_LAND.minZ : ISLAND_LAND.minZ;
      const text = shape('text', { x, y: z - 1.5, class: 'wmap-island' });
      text.textContent = island.name;
      return text;
    });
    this.baseLayer.replaceChildren(...shores, ...land, ...roads, shape('path', { d: solids, class: 'wmap-solid' }), ...names);
  }

  private drawMarkers() {
    const u = this.unit();
    const zoomedIn = this.view.width < this.fitted.width / 1.8;
    const shown = filterPlaces(this.places, this.search.value);
    this.markerLayer.replaceChildren(...shown.map((place) => {
      const on = place.id === this.selected?.id;
      const g = shape('g', { class: `wmap-marker ${place.status}${on ? ' on' : ''}`, 'data-id': place.id });
      const title = shape('title', {});
      title.textContent = place.name;
      g.append(title, shape('circle', { cx: place.x, cy: place.z, r: (on ? 9 : 6) * u }));
      if (on || zoomedIn) {
        const label = shape('text', { x: place.x, y: place.z - 12 * u, 'font-size': 12 * u, 'stroke-width': 3 * u });
        label.textContent = place.name;
        g.append(label);
      }
      g.addEventListener('click', () => this.select(place));
      return g;
    }));
  }

  private renderList() {
    const shown = filterPlaces(this.places, this.search.value);
    this.list.replaceChildren(...shown.map((place) => {
      const item = el('li');
      const button = el('button');
      button.type = 'button';
      button.dataset.id = place.id;
      button.setAttribute('aria-pressed', String(place.id === this.selected?.id));
      button.append(
        el('b', '', place.name),
        el('span', '', place.status === 'planned' ? `${place.district} · Planned` : place.district),
      );
      button.addEventListener('click', () => this.select(place));
      item.append(button);
      return item;
    }));
    // Planned districts have no spot in the world yet, so they are named but cannot be chosen.
    const planned = filterPlanned(this.search.value);
    for (const d of planned) {
      const item = el('li', 'wmap-planned');
      item.append(el('b', '', d.name), el('span', '', 'Planned · not built yet'));
      this.list.append(item);
    }
    if (!shown.length && !planned.length) this.list.append(el('li', 'wmap-empty', 'No place matches that search.'));
    this.drawMarkers();
  }

  private select(place: MapPlace | null) {
    // The list is rebuilt below, which would drop keyboard focus from the chosen row.
    const listHadFocus = this.list.contains(document.activeElement);
    this.selected = place;
    const route = place ? this.host.route(place) : null;
    const stuck = this.host.driving() && this.host.mode() === 'town';
    // What can be walked now: the whole route, or the way to the ferry pier.
    const onFoot = route?.status === 'ok' ? route.points : route?.status === 'ferry' ? route.legs[0].points : [];
    const line = route?.status === 'ferry' ? route.legs.flatMap((leg) => leg.points) : onFoot;
    this.routeLayer.setAttribute(
      'points',
      line.length ? [this.host.player(), ...line].map((p) => `${p.x},${p.z}`).join(' ') : '',
    );
    // Guidance works even from the pier itself, where there is nothing left to walk.
    this.action.hidden = !onFoot.length && !(route?.status === 'ferry' && this.host.mode() !== 'town');
    // Guidance is only advice, so it is fine from a vehicle; walking off is not.
    this.action.disabled = stuck;
    const walkLabel = route?.status === 'ferry' ? 'Walk to the ferry' : 'Walk there';
    this.action.textContent = this.host.mode() === 'town' ? walkLabel : 'Guide me';
    if (!place || !route) {
      this.detail.textContent = 'Choose a place to see the way there.';
    } else if (route.status === 'ok') {
      const turns = route.points.length === 1 ? '1 waypoint' : `${route.points.length} waypoints`;
      const note = stuck ? ' Leave the vehicle to set off.' : '';
      this.detail.textContent = `${place.name}: ${Math.round(route.distance)} m on foot, ${turns}.${note}`;
    } else if (route.status === 'ferry') {
      const [toPier, , onward] = route.legs;
      const [pier, island] = route.to === 'contributor_island'
        ? ['the harbour pier', 'Contributor Island']
        : ['the island jetty', 'KAIRO Central'];
      const note = stuck ? ' Leave the vehicle to set off.' : '';
      this.detail.textContent = `${place.name}: ${Math.round(toPier.distance)} m on foot to ${pier}, `
        + `ferry to ${island} (about ${Math.round(route.rideSeconds)} s, no wait), `
        + `then ${Math.round(onward.distance)} m on foot.${note}`;
    } else if (route.status === 'here') {
      this.detail.textContent = `You are at ${place.name}.`;
    } else if (route.status === 'planned') {
      this.detail.textContent = `${place.name} is in the ${place.district}, which is planned. No route yet.`;
    } else {
      this.detail.textContent = `No walking route to ${place.name} from here.`;
    }
    this.renderList();
    // Scroll only the list: scrollIntoView would also shift the clipped world behind the dialog.
    const row = this.list.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (row) {
      if (listHadFocus) row.focus({ preventScroll: true });
      const box = this.list.getBoundingClientRect();
      const at = row.getBoundingClientRect();
      if (at.top < box.top) this.list.scrollTop -= box.top - at.top;
      else if (at.bottom > box.bottom) this.list.scrollTop += at.bottom - box.bottom;
    }
  }
}
