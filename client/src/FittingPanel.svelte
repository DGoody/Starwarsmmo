<script lang="ts">
  import {
    previewRefit,
    type CharacterView,
    type FitResult,
    type ModuleStats,
  } from '@swmmo/shared';
  import { slotAccepts } from '@swmmo/shared';
  import { api, type InventoryView } from './api';

  let {
    character,
    inv,
    refreshKey,
    onCharacter,
    onChanged,
  }: {
    character: CharacterView;
    inv: InventoryView | null;
    refreshKey: number;
    onCharacter: (c: CharacterView) => void;
    onChanged: () => void;
  } = $props();

  type Fit = Awaited<ReturnType<typeof api.shipFit>>;
  let fit = $state<Fit | null>(null);
  let error = $state('');
  let busy = $state(false);
  /** the candidate chosen for each slot (asset id as string), previewed live */
  let chosen = $state<Record<string, string>>({});

  const ship = $derived(character.ship);
  const docked = $derived(
    character.status === 'idle' &&
      ship?.planetId === character.planetId &&
      ship?.status === 'ready',
  );

  async function load() {
    if (!ship) {
      fit = null;
      return;
    }
    try {
      fit = await api.shipFit(ship.id);
    } catch {
      /* next event retries */
    }
  }
  $effect(() => {
    void refreshKey;
    void ship?.id;
    void load();
  });

  /** Modules the character can reach and could install in this slot. */
  const candidates = (slotId: string) => {
    if (!fit) return [];
    const slot = fit.result.slots.find((s) => s.id === slotId)!;
    return (inv?.items ?? [])
      .filter(
        (i) =>
          i.accessible &&
          (i.locType === 'inventory' || i.locType === 'warehouse') &&
          i.stats &&
          'slotKind' in i.stats &&
          slotAccepts(slot, i.stats as unknown as ModuleStats) === null,
      )
      .map((i) => ({ id: i.id, name: i.name, stats: i.stats as unknown as ModuleStats }));
  };

  const fitted = $derived(
    fit?.modules.map((m) => ({ slotId: m.slotId, stats: m.stats, condition: m.condition })) ?? [],
  );
  const preview = $derived.by((): { slotId: string; result: FitResult } | null => {
    if (!fit) return null;
    for (const [slotId, v] of Object.entries(chosen)) {
      const item = candidates(slotId).find((c) => String(c.id) === v);
      if (item) return { slotId, result: previewRefit(fit.hull, fitted, slotId, item.stats) };
    }
    return null;
  });
  const shown = $derived(preview?.result ?? fit?.result ?? null);

  async function act(type: 'ship.fit' | 'ship.unfit', payload: object) {
    error = '';
    busy = true;
    try {
      const r = await api.command(type, { shipId: ship!.id, ...payload } as never);
      const c = 'character' in r ? (r as { character: CharacterView }).character : r;
      if (c) onCharacter(c);
      chosen = {};
      await load();
      onChanged();
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  const bars = $derived(
    shown && fit
      ? [
          ['Power grid', shown.usage.pg, shown.derived.pgOutput],
          ['CPU', shown.usage.cpu, shown.derived.cpuCapacity],
          ['Thermal', shown.usage.heat, shown.derived.thermalCapacity],
          ['Module volume', shown.usage.volume, fit.hull.moduleVolume],
          ['Mass', shown.derived.mass, shown.derived.hyperdriveMassLimit || fit.hull.massRating],
        ]
      : [],
  );
  const r1 = (x: number) => Math.round(x * 10) / 10;
  const stat = (label: string, now: number | undefined, then: number | undefined, unit = '') => ({
    label,
    now: r1(now ?? 0),
    then: r1(then ?? 0),
    unit,
  });
  const rows = $derived(
    fit && shown
      ? [
          stat('Attack', fit.result.derived.attack, shown.derived.attack),
          stat('Armor', fit.result.derived.armor, shown.derived.armor),
          stat('Shield', fit.result.derived.shieldHp, shown.derived.shieldHp),
          stat('Speed', fit.result.derived.sublightSpeed, shown.derived.sublightSpeed),
          stat('Agility', fit.result.derived.agility, shown.derived.agility),
          stat('Hyperdrive', fit.result.derived.hyperdriveClass, shown.derived.hyperdriveClass),
          stat('Cargo', fit.result.derived.cargoMass, shown.derived.cargoMass),
          stat('Fuel tank', fit.result.derived.fuelCapacity, shown.derived.fuelCapacity),
          stat('Signature', fit.result.derived.signature, shown.derived.signature),
        ]
      : [],
  );
</script>

<section class="panel">
  <h2>Fitting</h2>
  {#if !ship || !fit || !shown}
    <p class="dim">No ship.</p>
  {:else}
    <svg viewBox="0 0 {fit.result.slots.length * 14 + 4} 22" role="img" aria-label="Slot map">
      {#each fit.result.slots as s, i (s.id)}
        {@const m = fit.modules.find((x) => x.slotId === s.id)}
        <rect
          x={4 + i * 14}
          y="4"
          width="11"
          height="14"
          rx="2"
          class:filled={!!m}
          class:target={preview?.slotId === s.id}
        >
          <title>{s.id} ({s.size}){m ? `: ${m.name}` : ': empty'}</title>
        </rect>
      {/each}
    </svg>
    <div class="bars">
      {#each bars as [label, used, cap] (label)}
        <div>
          <span>{label}</span>
          <progress max={Math.max(cap as number, 1)} value={Math.min(used as number, cap as number)}
          ></progress>
          <span class:err={(used as number) > (cap as number)}>{used}/{cap}</span>
        </div>
      {/each}
    </div>
    {#if shown.violations.length}
      <p class="err">{shown.violations.map((v) => v.message).join('; ')}</p>
    {/if}
    {#if shown.flightBlockers.length && !shown.violations.length}
      <p class="err">Cannot fly: {shown.flightBlockers.join('; ')}</p>
    {:else if shown.flightReady}
      <p class="dim">Flight ready.</p>
    {/if}
    <table class="stats">
      <tbody>
        {#each rows as r (r.label)}
          <tr>
            <td>{r.label}</td>
            <td>{r.now}</td>
            <td class:up={r.then > r.now} class:down={r.then < r.now}>
              {r.then !== r.now ? `→ ${r.then}` : ''}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
    <h3>Slots</h3>
    {#each fit.result.slots as s (s.id)}
      {@const m = fit.modules.find((x) => x.slotId === s.id)}
      {@const options = candidates(s.id)}
      <div class="row">
        <span>
          <span class="dim">{s.id.replace(/\d+$/, '')} {s.size}</span>
          {m ? m.name : '— empty —'}
        </span>
        {#if docked}
          <span>
            {#if options.length}
              <select bind:value={chosen[s.id]} aria-label="Module for {s.id}">
                <option value="">preview…</option>
                {#each options as o (o.id)}<option value={String(o.id)}>{o.name}</option>{/each}
              </select>
              {#if chosen[s.id]}
                <button
                  disabled={busy || !preview?.result.valid}
                  onclick={() => act('ship.fit', { assetId: Number(chosen[s.id]), slotId: s.id })}
                >
                  Fit
                </button>
              {/if}
            {/if}
            {#if m}
              <button disabled={busy} onclick={() => act('ship.unfit', { slotId: s.id })}>
                Remove
              </button>
            {/if}
          </span>
        {/if}
      </div>
    {/each}
    {#if !docked}<p class="dim">Refit while docked and idle.</p>{/if}
    {#if error}<p class="err">{error}</p>{/if}
  {/if}
</section>

<style>
  .row {
    display: flex;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.25rem 0;
    border-top: 1px solid var(--line);
  }
  .bars > div {
    display: grid;
    grid-template-columns: 6.5rem 1fr 5rem;
    gap: 0.4rem;
    align-items: center;
    font-size: 0.8rem;
  }
  progress {
    width: 100%;
  }
  svg {
    width: 100%;
    max-height: 3rem;
  }
  rect {
    fill: none;
    stroke: currentColor;
    opacity: 0.5;
  }
  rect.filled {
    fill: currentColor;
    opacity: 0.35;
  }
  rect.target {
    stroke-width: 2;
    opacity: 1;
  }
  .stats {
    font-size: 0.8rem;
    border-collapse: collapse;
  }
  .stats td {
    padding: 0 0.6rem 0 0;
  }
  .up {
    color: #5fbf7a;
  }
  .down {
    color: #d9776b;
  }
  h3 {
    margin: 0.6rem 0 0.2rem;
    font-size: 0.85rem;
  }
</style>
