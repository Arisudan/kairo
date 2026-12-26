import type { EventBus } from '../core/EventBus';
import type { GameClock } from '../core/GameClock';
import type { GameState } from '../core/GameState';
import type { WeatherKind } from '../core/types';
import { TOWN_BUILDINGS, type EconomyManager } from '../economy/EconomyManager';
import type { MissionManager } from '../missions/MissionManager';
import type { EnvironmentManager } from '../world/EnvironmentManager';
import type { AudioManager } from '../audio/AudioManager';
import { DELIVERY_RUNS } from '../../data/deliveryRuns';
import type { DeliveryManager } from '../economy/DeliveryManager';
import { TOWN_ORDERS, TOWN_PLOTS, TOWN_RECIPES, type TownshipManager } from '../economy/TownshipManager';

export class GameHUD {
  private bar: HTMLDivElement;
  private panel: HTMLDivElement;
  private toastEl: HTMLDivElement;
  private toastTimer = 0;

  constructor(
    private readonly bus: EventBus,
    private readonly state: GameState,
    private readonly clock: GameClock,
    private readonly env: EnvironmentManager,
    private readonly economy: EconomyManager,
    private readonly missions: MissionManager,
    private readonly audio: AudioManager,
    private readonly township: TownshipManager,
    private readonly deliveries: DeliveryManager,
  ) {
    this.bar = document.createElement('div');
    this.bar.id = 'w-game-hud';
    this.bar.className = 'tile';
    this.bar.style.cssText =
      'position:absolute;bottom:max(14px,env(safe-area-inset-bottom));left:164px;z-index:5;display:flex;align-items:center;gap:10px;padding:7px 12px;font-size:12.5px;max-width:calc(100% - 240px);overflow-x:auto;';

    this.panel = document.createElement('div');
    this.panel.id = 'w-ops-panel';
    this.panel.className = 'tile';
    this.panel.hidden = true;
    this.panel.style.cssText =
      'position:absolute;bottom:68px;left:16px;z-index:8;width:min(350px,calc(100% - 32px));max-height:58svh;overflow-y:auto;padding:14px 16px;display:none;gap:10px;';

    this.toastEl = document.createElement('div');
    this.toastEl.id = 'w-toast';
    const toastTop = window.innerWidth < 760 ? '148px' : '64px';
    this.toastEl.style.cssText =
      `position:absolute;top:${toastTop};left:50%;transform:translateX(-50%);z-index:9;background:#2a2521;color:#fff6e3;padding:7px 14px;border-radius:999px;font:600 12.5px var(--font-body);opacity:0;pointer-events:none;transition:opacity .2s;white-space:nowrap;`;

    const world = document.getElementById('world');
    world?.append(this.bar, this.panel, this.toastEl);

    this.bus.on('toast', ({ message }) => this.showToast(message));
    this.bus.on('economy:changed', () => this.render());
    this.bus.on('mission:updated', () => this.render());
    this.bus.on('inventory:changed', () => this.render());
    this.bus.on('building:upgraded', () => this.render());
    this.bus.on('township:changed', () => this.render());
    this.bus.on('delivery:changed', () => this.render());
    // Only the count is rewritten, so open menus and keyboard focus in the panel survive production ticks.
    this.bus.on('production:changed', ({ buildingId, ready }) => {
      const el = this.panel.querySelector(`[data-ready="${buildingId}"]`);
      if (el) el.textContent = String(ready);
    });

    this.render();
  }

  private showToast(msg: string) {
    this.toastEl.textContent = msg;
    this.toastEl.style.opacity = '1';
    this.toastTimer = 2.6;
    this.audio.playChime(580, 0.12);
  }

  togglePanel(force?: boolean) {
    const next = force ?? this.panel.hidden;
    this.panel.hidden = !next;
    this.panel.style.display = next ? 'grid' : 'none';
    if (next) this.renderPanel();
  }

  private renderPanel() {
    if (this.panel.hidden) return;
    const activeM = this.missions.getActiveMission();
    const inv = this.state.inventory;
    const invStr = Object.entries(inv).map(([k, v]) => `${k}: ${v}`).join(' · ');

    this.panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <b style="font-size:14px;">Township Operations</b>
        <button type="button" id="w-ops-close" style="padding:3px 9px;border-radius:8px;background:rgba(74,61,51,0.08);">Close</button>
      </div>
      <div style="font-size:12px;color:#5a4d42;">
        <b>Mission:</b> ${activeM ? `${activeM.def.title} (${activeM.progress}/${activeM.def.target}) — ${activeM.def.description}` : 'All starter missions complete!'}
      </div>
      <div style="font-size:12px;color:#5a4d42;"><b>Storage:</b> ${invStr}</div>
      <div style="display:grid;gap:6px;padding:8px;background:rgba(44,110,122,0.08);border:1px solid rgba(44,110,122,0.22);border-radius:10px;font-size:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <b>Township Loop (Sawmill → Build → Order)</b>
          <span style="opacity:.75;">Wood: ${inv.wood ?? 0} · Planks: ${inv.planks ?? 0}</span>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <button type="button" id="w-sawmill-btn" style="padding:4px 9px;border-radius:8px;background:#2a2521;color:#fff6e3;">Sawmill: 2 Wood → 2 Planks</button>
          <select id="w-town-plot-select" aria-label="Select town plot" style="padding:4px 6px;border-radius:7px;background:#fffaf0;color:#2a2521;border:1px solid rgba(74,61,51,0.2);font-size:11.5px;">
            ${TOWN_PLOTS.map((p) => {
              const st = this.township.getPlotState(p.id);
              const suffix = p.waterBlocked ? ' (Water)' : st.stage === 'built' ? ' (Built)' : ' (Empty)';
              return `<option value="${p.id}" ${this.township.selectedPlotId === p.id ? 'selected' : ''}>${p.label}${suffix}</option>`;
            }).join('')}
          </select>
          <select id="w-town-recipe-select" aria-label="Select building recipe" style="padding:4px 6px;border-radius:7px;background:#fffaf0;color:#2a2521;border:1px solid rgba(74,61,51,0.2);font-size:11.5px;">
            ${Object.values(TOWN_RECIPES).map((r) => `<option value="${r.id}" ${this.township.selectedRecipeId === r.id ? 'selected' : ''}>${r.name} (${r.planksCost}p, ${r.coinsCost}c)</option>`).join('')}
          </select>
          <button type="button" id="w-build-workshop-btn" style="padding:4px 9px;border-radius:8px;background:#c84b31;color:#fff;">Build ${TOWN_RECIPES[this.township.selectedRecipeId]?.name ?? TOWN_RECIPES.town_workshop.name}</button>
        </div>
        <div id="w-town-validation" style="font-size:11.5px;color:${this.township.validatePlacement(this.township.selectedPlotId, this.township.selectedRecipeId).ok ? '#2c6e7a' : '#a83824'};">
          ${this.township.validatePlacement(this.township.selectedPlotId, this.township.selectedRecipeId).ok ? 'Plot ready for construction.' : this.township.validatePlacement(this.township.selectedPlotId, this.township.selectedRecipeId).reason}
        </div>
        ${TOWN_ORDERS.map((ord, idx) => {
          const done = this.township.isOrderCompleted(ord.id);
          return `<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <span><b>${ord.title}</b> (+${ord.coinReward}c, +${ord.repReward} Rep)</span>
            <button type="button" ${idx === 0 ? 'id="w-complete-order-btn"' : ''} data-complete-order="${ord.id}" style="padding:4px 9px;border-radius:8px;background:${done ? '#8c8379' : '#2c6e7a'};color:#fff;">${done ? 'Completed' : 'Complete Order'}</button>
          </div>`;
        }).join('')}
      </div>
      <div style="display:grid;gap:6px;padding:8px;background:rgba(196,69,47,0.07);border:1px solid rgba(196,69,47,0.2);border-radius:10px;font-size:12px;">
        <b>Delivery runs (drive planks across town)</b>
        ${DELIVERY_RUNS.map((run) => {
          const current = this.deliveries.active?.id === run.id;
          return `<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <span><b>${run.title}</b> · ${run.planks} planks → ${run.place} (+${run.coins}c)</span>
            <button type="button" data-run="${run.id}" ${this.deliveries.active && !current ? 'disabled' : ''} style="padding:4px 9px;border-radius:8px;background:${current ? '#8c8379' : '#c4452f'};color:#fff;">${current ? 'Cancel' : 'Load'}</button>
          </div>`;
        }).join('')}
      </div>
      <div style="display:grid;gap:6px;">
        ${TOWN_BUILDINGS.map((b) => {
          const lv = this.state.getBuildingLevel(b.id);
          const ready = this.economy.getReadyCount(b.id);
          return `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 8px;background:rgba(74,61,51,0.05);border-radius:10px;font-size:12px;">
              <div><b>${b.name}</b> <span style="opacity:.7">Lv.${lv} · ${b.produces} (<span data-ready="${b.id}">${ready}</span>)</span></div>
              <div style="display:flex;gap:4px;">
                <button type="button" data-collect="${b.id}" style="padding:3px 7px;border-radius:7px;background:#2a2521;color:#fff6e3;">Collect</button>
                <button type="button" data-upgrade="${b.id}" style="padding:3px 7px;border-radius:7px;background:#e8dfd1;">Up (${lv * 120})</button>
              </div>
            </div>`;
        }).join('')}
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;font-size:12px;">
        <button type="button" id="w-deliver-btn" style="padding:5px 10px;border-radius:8px;background:#c4452f;color:#fff;">Deliver 1 Electronics (+45)</button>
        <button type="button" data-phase="morning" style="padding:4px 8px;border-radius:8px;background:#f1eadd;">Morning</button>
        <button type="button" data-phase="sunset" style="padding:4px 8px;border-radius:8px;background:#f1eadd;">Sunset</button>
        <button type="button" data-phase="night" style="padding:4px 8px;border-radius:8px;background:#f1eadd;">Night</button>
        <button type="button" id="w-weather-cycle" style="padding:4px 8px;border-radius:8px;background:#f1eadd;">Weather: ${this.env.weather}</button>
        <button type="button" id="w-audio-toggle" style="padding:4px 8px;border-radius:8px;background:#f1eadd;">Audio: ${this.audio.isMuted ? 'Off' : 'On'}</button>
      </div>
    `;

    this.panel.querySelector('#w-ops-close')?.addEventListener('click', () => this.togglePanel(false));
    this.panel.querySelector('#w-sawmill-btn')?.addEventListener('click', () => {
      const res = this.township.processSawmill();
      if (!res.ok && res.reason) this.showToast(res.reason);
      this.renderPanel();
    });
    this.panel.querySelector<HTMLSelectElement>('#w-town-plot-select')?.addEventListener('change', (e) => {
      this.township.selectedPlotId = (e.target as HTMLSelectElement).value;
      this.renderPanel();
    });
    this.panel.querySelector<HTMLSelectElement>('#w-town-recipe-select')?.addEventListener('change', (e) => {
      this.township.selectedRecipeId = (e.target as HTMLSelectElement).value;
      this.renderPanel();
    });
    this.panel.querySelector('#w-build-workshop-btn')?.addEventListener('click', () => {
      const res = this.township.buildOnPlot(this.township.selectedPlotId, this.township.selectedRecipeId);
      if (!res.ok && res.reason) this.showToast(res.reason);
      this.renderPanel();
    });
    this.panel.querySelectorAll<HTMLButtonElement>('[data-complete-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const res = this.township.completeOrder(btn.dataset.completeOrder!);
        if (!res.ok && res.reason) this.showToast(res.reason);
        this.renderPanel();
      });
    });
    this.panel.querySelectorAll<HTMLButtonElement>('[data-run]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.run!;
        // A fresh load gets the panel out of the way of the road.
        if (this.deliveries.active?.id === id) this.deliveries.cancel();
        else if (this.deliveries.start(id).ok) this.togglePanel(false);
      });
    });
    this.panel.querySelectorAll<HTMLButtonElement>('[data-collect]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.economy.collect(btn.dataset.collect!);
        this.renderPanel();
      });
    });
    this.panel.querySelectorAll<HTMLButtonElement>('[data-upgrade]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.economy.upgradeBuilding(btn.dataset.upgrade!);
        this.renderPanel();
      });
    });
    this.panel.querySelector('#w-deliver-btn')?.addEventListener('click', () => {
      if (!this.economy.deliver('electronics', 1)) {
        this.showToast('No electronics in storage — collect from Engineering HQ!');
      }
      this.renderPanel();
    });
    this.panel.querySelectorAll<HTMLButtonElement>('[data-phase]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.clock.setPhase(btn.dataset.phase as 'morning' | 'sunset' | 'night');
        this.render();
      });
    });
    this.panel.querySelector('#w-weather-cycle')?.addEventListener('click', () => {
      const order: WeatherKind[] = ['sunny', 'cloudy', 'rain', 'fog'];
      const next = order[(order.indexOf(this.env.weather) + 1) % order.length];
      this.env.setWeather(next);
      this.renderPanel();
    });
    this.panel.querySelector('#w-audio-toggle')?.addEventListener('click', () => {
      this.audio.setMuted(!this.audio.isMuted);
      if (!this.audio.isMuted) this.audio.playChime(620, 0.14);
      this.renderPanel();
    });
  }

  render() {
    const activeM = this.missions.getActiveMission();
    this.bar.innerHTML = `
      <span><b>${this.state.currency}</b> Coins</span>
      <span><b>${this.state.reputation}</b> Rep</span>
      <span class="w-hud-clock">${this.clock.formatted}</span>
      <span style="opacity:.75;white-space:nowrap;">${activeM ? activeM.def.title : 'Free Roam'}</span>
      <button type="button" id="w-ops-open" style="padding:3px 9px;border-radius:8px;background:#2a2521;color:#fff6e3;font-size:12px;">Town Ops</button>
    `;
    this.bar.querySelector('#w-ops-open')?.addEventListener('click', () => this.togglePanel());
    if (!this.panel.hidden) this.renderPanel();
  }

  update(dt: number) {
    const clockEl = this.bar.querySelector('.w-hud-clock');
    if (clockEl && clockEl.textContent !== this.clock.formatted) clockEl.textContent = this.clock.formatted;
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.toastEl.style.opacity = '0';
    }
  }
}
