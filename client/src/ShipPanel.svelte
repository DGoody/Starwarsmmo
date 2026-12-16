<script lang="ts">
  import type { CharacterView, GalaxyData } from '@swmmo/shared';
  import { api, type Catalog, type InventoryView } from './api';
  import FittingPanel from './FittingPanel.svelte';

  let {
    galaxy,
    character,
    refreshKey,
    onCharacter,
  }: {
    galaxy: GalaxyData;
    character: CharacterView;
    refreshKey: number;
    onCharacter: (c: CharacterView) => void;
  } = $props();

  let wrecks = $state<Awaited<ReturnType<typeof api.wrecks>>>([]);
  let inv = $state<InventoryView | null>(null);
  let catalog = $state<Catalog | null>(null);
  let error = $state('');
  let busy = $state(false);

  const planet = $derived(galaxy.planets.find((p) => p.id === character.planetId));
  const ship = $derived(character.ship);
  const here = $derived(character.status === 'idle');

  async function reload() {
    try {
      [inv, catalog, wrecks] = await Promise.all([
        api.inventory(),
        catalog ? catalog : api.catalog(),
        api.wrecks(),
      ]);
    } catch {
      /* the next event will retry */
    }
  }
  $effect(() => {
    void refreshKey;
    void character.id;
    void reload();
  });

  async function run(fn: () => Promise<{ character?: CharacterView } | CharacterView>) {
    error = '';
    busy = true;
    try {
      const r = await fn();
      const c = 'character' in r ? r.character : (r as CharacterView);
      if (c) onCharacter(c);
      await reload();
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  const carried = $derived(inv?.items.filter((i) => i.locType === 'inventory') ?? []);
  const inHold = $derived(
    inv?.items.filter((i) => i.locType === 'ship_hold' && i.locId === ship?.id) ?? [],
  );
  const stored = $derived(inv?.items.filter((i) => i.locType === 'warehouse') ?? []);
  const shopItems = $derived(
    catalog?.items.filter((i) => planet && i.vendors.includes(planet.slug)) ?? [],
  );
  const shopShips = $derived(
    catalog?.ships.filter((s) => planet && s.soldAt.includes(planet.slug)) ?? [],
  );
  const refuelCost = $derived(
    ship && catalog ? Math.floor(ship.fuelCapacity - ship.fuel) * catalog.refuelPricePerUnit : 0,
  );
  const move = (assetId: number, quantity: number, to: object) =>
    run(() => api.command('asset.move', { assetId, quantity, to } as never));
</script>

<aside>
  <section class="panel">
    <h2>Ship</h2>
    {#if ship}
      <h3>{ship.name}</h3>
      <p>
        Fuel
        <progress max={ship.fuelCapacity} value={ship.fuel}></progress>
        {Math.floor(ship.fuel)}/{ship.fuelCapacity}
      </p>
      <p class="dim">
        Hold {ship.cargoMass} mass · hyperdrive ×{ship.hyperdriveClass} ·
        {ship.hazardRated ? 'hazard-rated' : 'no hazmat rating'}
        {#if ship.status !== 'ready'}· {ship.status}{/if}
      </p>
      {#if here && ship.planetId === character.planetId}
        <button disabled={busy} onclick={() => run(() => api.command('ship.repair', {}))}>
          Repair
        </button>
        <button disabled={busy} onclick={() => run(() => api.command('ship.insure', {}))}>
          Insure hull
        </button>
      {/if}
      {#if here && ship.planetId === character.planetId && refuelCost > 0}
        <button disabled={busy} onclick={() => run(() => api.command('ship.refuel', {}))}>
          Refuel · {refuelCost} cr
        </button>
      {/if}
    {:else}<p class="dim">No ship.</p>{/if}
    {#if error}<p class="err">{error}</p>{/if}
  </section>

  <FittingPanel {character} {inv} {refreshKey} {onCharacter} onChanged={reload} />

  <section class="panel">
    <h2>Cargo & gear</h2>
    {#snippet rows(list: typeof carried, to: object | null, label: string)}
      {#each list as i (i.id)}
        <div class="row">
          <span>
            {i.name}{i.kind === 'stack' ? ` ×${i.quantity}` : ''}
            {#if i.condition !== null && i.condition < 1000}<span class="dim">
                ({Math.round(i.condition / 10)}%)
              </span>{/if}
            {#if i.soulbound}<span class="dim"> · bound</span>{/if}
            {#if i.hazard}<span class="err"> ⚠</span>{/if}
          </span>
          <span>
            {#if here && to && i.accessible}
              <button disabled={busy} onclick={() => move(i.id, i.quantity, to)}>{label}</button>
            {/if}
            {#if here && !i.soulbound && i.accessible && catalog && catalog.items.some((c) => c.id === i.typeId)}
              <button
                disabled={busy}
                onclick={() =>
                  run(() => api.command('vendor.sell', { assetId: i.id, quantity: i.quantity }))}
              >
                Sell
              </button>
            {/if}
          </span>
        </div>
      {/each}
    {/snippet}
    <h3>Carried</h3>
    {@render rows(carried, ship ? { locType: 'ship_hold', locId: ship.id } : null, 'Load')}
    {#if carried.length === 0}<div class="dim">Nothing.</div>{/if}
    <h3>In hold</h3>
    {@render rows(inHold, { locType: 'inventory' }, 'Unload')}
    {#if inHold.length === 0}<div class="dim">Empty.</div>{/if}
    {#if stored.length}<h3>Stored here</h3>
      {@render rows(stored, { locType: 'inventory' }, 'Take')}{/if}
  </section>

  {#if here && (shopItems.length || shopShips.length)}
    <section class="panel">
      <h2>Market · {planet?.name}</h2>
      {#each shopItems as i (i.id)}
        <div class="row">
          <span>{i.name} <span class="dim">{i.price} cr</span>{i.hazard ? ' ⚠' : ''}</span>
          <button
            disabled={busy}
            onclick={() =>
              run(() =>
                api.command('vendor.buy', {
                  itemId: i.id,
                  quantity: 1,
                  to: i.hazard && ship ? { locType: 'ship_hold', locId: ship.id } : undefined,
                } as never),
              )}
          >
            Buy
          </button>
        </div>
      {/each}
      {#each shopShips as s (s.id)}
        <div class="row">
          <span>{s.name} <span class="dim">{s.price.toLocaleString()} cr</span></span>
          <button
            disabled={busy || character.credits < s.price}
            onclick={() => run(() => api.command('ship.buy', { classId: s.id }))}
          >
            Buy ship
          </button>
        </div>
      {/each}
    </section>
  {/if}

  {#if here}
    <section class="panel">
      <h2>Wrecks &amp; salvage</h2>
      <button disabled={busy} onclick={() => run(() => api.command('scan.wrecks', {}))}>
        Scan system
      </button>
      {#each wrecks as w (w.id)}
        <div class="row">
          <span>
            {w.label}
            <span class="dim">({w.kind}, {w.items} items){w.yours ? ' · yours' : ''}</span>
          </span>
          {#if w.kind === 'hulk' || w.kind === 'body'}
            <button
              disabled={busy}
              onclick={() => run(() => api.command('wreck.loot', { wreckId: w.id }))}
            >
              Loot
            </button>
          {:else}
            <button
              disabled={busy}
              onclick={() => run(() => api.command('salvage.start', { wreckId: w.id }))}
            >
              Salvage
            </button>
          {/if}
        </div>
      {:else}<div class="dim">Nothing known here.</div>{/each}
    </section>
  {/if}

  {#if inv && inv.ships.length > 1}
    <section class="panel">
      <h2>Hangar</h2>
      {#each inv.ships as s (s.id)}
        <div class="row">
          <span>{s.name} <span class="dim">{s.active ? '· active' : ''}</span></span>
          {#if !s.active && s.locType === 'dock' && s.locId === character.planetId}
            <button
              disabled={busy}
              onclick={() => run(() => api.command('ship.select', { shipId: s.id }))}
            >
              Use
            </button>
          {/if}
        </div>
      {/each}
    </section>
  {/if}
</aside>

<style>
  aside {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }
  .row {
    display: flex;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.25rem 0;
    border-top: 1px solid var(--line);
  }
  progress {
    width: 8rem;
    vertical-align: middle;
  }
  h3 {
    margin: 0.6rem 0 0.2rem;
    font-size: 0.85rem;
  }
</style>
