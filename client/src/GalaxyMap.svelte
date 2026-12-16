<script lang="ts">
  import {
    createRng,
    planTravel,
    fuelCost,
    tripSeconds,
    type CharacterView,
    type GalaxyData,
    type PlanetInfo,
  } from '@swmmo/shared';

  let {
    galaxy,
    character,
    timeScale,
    onTravel,
  }: {
    galaxy: GalaxyData;
    character: CharacterView;
    timeScale: number;
    onTravel: (planetId: number) => Promise<unknown>;
  } = $props();

  const CELL_W = 90;
  const CELL_H = 72;
  const COLS = 23;
  const ROWS = 21;
  const FULL = { x: -20, y: -20, w: COLS * CELL_W + 40, h: ROWS * CELL_H + 40 };

  // Procedural starfield, deterministic so it never flickers between renders.
  const rng = createRng('starfield');
  const stars = Array.from({ length: 420 }, () => ({
    x: rng.int(0, COLS * CELL_W),
    y: rng.int(0, ROWS * CELL_H),
    r: rng.next() * 0.9 + 0.2,
  }));

  const byId = $derived(new Map(galaxy.systems.map((s) => [s.id, s])));
  const here = $derived(galaxy.planets.find((p) => p.id === character.planetId));
  const hereSystemId = $derived(here?.systemId ?? null);

  let view = $state({ ...FULL });
  let svg: SVGSVGElement | undefined = $state();
  let drag: { px: number; py: number; vx: number; vy: number; moved: boolean } | null = null;
  const k = $derived(view.w / FULL.w); // world units per FULL-scale unit; used to keep labels legible

  function toWorld(clientX: number, clientY: number) {
    const r = svg!.getBoundingClientRect();
    return {
      x: view.x + ((clientX - r.left) / r.width) * view.w,
      y: view.y + ((clientY - r.top) / r.height) * view.h,
    };
  }
  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const f = Math.exp(e.deltaY * 0.0015);
    const w = Math.min(FULL.w, Math.max(FULL.w / 12, view.w * f));
    const h = (w / view.w) * view.h;
    const p = toWorld(e.clientX, e.clientY);
    view = { x: p.x - ((p.x - view.x) / view.w) * w, y: p.y - ((p.y - view.y) / view.h) * h, w, h };
  }
  function onDown(e: PointerEvent) {
    drag = { px: e.clientX, py: e.clientY, vx: view.x, vy: view.y, moved: false };
  }
  function onMove(e: PointerEvent) {
    if (!drag) return;
    const r = svg!.getBoundingClientRect();
    const dx = e.clientX - drag.px;
    const dy = e.clientY - drag.py;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (drag.moved)
      view = {
        ...view,
        x: drag.vx - (dx / r.width) * view.w,
        y: drag.vy - (dy / r.height) * view.h,
      };
  }
  const onUp = () => (drag = null);
  const wasDrag = () => drag?.moved ?? false;
  function focus(systemId: number) {
    const s = byId.get(systemId);
    if (!s) return;
    const w = FULL.w / 4;
    const h = (w / FULL.w) * FULL.h;
    view = { x: s.x - w / 2, y: s.y - h / 2, w, h };
  }

  let selectedSystem = $state<number | null>(null);
  let error = $state('');
  let busy = $state(false);
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 500);
    return () => clearInterval(t);
  });
  $effect(() => {
    // Start centred on the player's current system.
    if (hereSystemId !== null && selectedSystem === null) {
      selectedSystem = hereSystemId;
      focus(hereSystemId);
    }
  });

  const planetsOf = (systemId: number) => galaxy.planets.filter((p) => p.systemId === systemId);
  const hasPlayable = (systemId: number) => planetsOf(systemId).some((p) => p.playable);
  const sel = $derived(selectedSystem === null ? null : (byId.get(selectedSystem) ?? null));
  const selPlanets = $derived(sel ? planetsOf(sel.id) : []);
  const tops = $derived(selPlanets.filter((p) => p.parentId === null));
  const moonsOf = (p: PlanetInfo) => selPlanets.filter((m) => m.parentId === p.id);

  const route = $derived(character.travel?.systemPath ?? []);
  const onRoute = (a: number, b: number) =>
    route.some(
      (id, i) =>
        i < route.length - 1 &&
        ((id === a && route[i + 1] === b) || (id === b && route[i + 1] === a)),
    );
  const shipPos = $derived.by(() => {
    const t = character.travel;
    if (!t) return null;
    const pts = t.systemPath.map((id) => byId.get(id)!).filter(Boolean);
    if (pts.length === 0) return null;
    const start = Date.parse(t.startedAt);
    const frac = Math.min(1, Math.max(0, (now - start) / (Date.parse(t.arrivesAt) - start)));
    if (pts.length === 1) return { x: pts[0]!.x, y: pts[0]!.y - 30 * k };
    const f = frac * (pts.length - 1);
    const i = Math.min(pts.length - 2, Math.floor(f));
    const a = pts[i]!;
    const b = pts[i + 1]!;
    return { x: a.x + (b.x - a.x) * (f - i), y: a.y + (b.y - a.y) * (f - i) };
  });

  const plan = (p: PlanetInfo) => (here ? planTravel(galaxy, here.id, p.id) : null);
  const minutes = (baseSeconds: number, hyperdriveClass: number) =>
    Math.max(1, Math.round(tripSeconds(baseSeconds, hyperdriveClass, timeScale) / 60));

  async function go(p: PlanetInfo) {
    error = '';
    busy = true;
    try {
      await onTravel(p.id);
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<section class="panel">
  <div class="toolbar">
    <button onclick={() => (view = { ...FULL })}>Full galaxy</button>
    {#if hereSystemId !== null}<button onclick={() => focus(hereSystemId!)}>Find me</button>{/if}
    <span class="dim">scroll to zoom · drag to pan · click a system</span>
  </div>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <svg
    bind:this={svg}
    viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
    role="application"
    aria-label="Galaxy map"
    onwheel={onWheel}
    onpointerdown={onDown}
    onpointermove={onMove}
    onpointerup={onUp}
    onpointerleave={onUp}
  >
    {#each stars as s}<circle cx={s.x} cy={s.y} r={s.r} fill="#9fb0d8" opacity="0.28" />{/each}

    <!-- Standard Galactic Grid: letters run west-east, numbers north-south -->
    {#each Array(COLS + 1) as _, i}
      <line x1={i * CELL_W} y1="0" x2={i * CELL_W} y2={ROWS * CELL_H} class="grid" />
    {/each}
    {#each Array(ROWS + 1) as _, i}
      <line x1="0" y1={i * CELL_H} x2={COLS * CELL_W} y2={i * CELL_H} class="grid" />
    {/each}
    {#each Array(COLS) as _, i}
      <text
        x={i * CELL_W + CELL_W / 2}
        y="-4"
        text-anchor="middle"
        class="gridlabel"
        style:font-size={`${20 * k}px`}
      >
        {String.fromCharCode(65 + i)}
      </text>
    {/each}
    {#each Array(ROWS) as _, i}
      <text
        x="-4"
        y={i * CELL_H + CELL_H / 2 + 4}
        text-anchor="end"
        class="gridlabel"
        style:font-size={`${20 * k}px`}
      >
        {i + 1}
      </text>
    {/each}

    {#each galaxy.lanes as l}
      {@const a = byId.get(l.a)!}
      {@const b = byId.get(l.b)!}
      <line
        x1={a.x}
        y1={a.y}
        x2={b.x}
        y2={b.y}
        class="lane"
        class:inferred={l.inferred}
        class:route={onRoute(l.a, l.b)}
      >
        <title>{l.route ?? 'Unnamed hyperlane'}</title>
      </line>
    {/each}

    {#each galaxy.systems as s (s.id)}
      {@const playable = hasPlayable(s.id)}
      <g
        transform={`translate(${s.x} ${s.y})`}
        class="node"
        class:selected={s.id === selectedSystem}
        role="button"
        tabindex="0"
        aria-label={s.name}
        onclick={() => !wasDrag() && (selectedSystem = s.id)}
        onkeydown={(e) => e.key === 'Enter' && (selectedSystem = s.id)}
      >
        <circle r={20 * k} class="hit" />
        <circle
          r={(playable ? 10 : 6) * k}
          class="sys"
          class:playable
          class:here={s.id === hereSystemId}
        />
        <text
          y={28 * k}
          text-anchor="middle"
          class="label"
          class:major={playable}
          style:font-size={`${(playable ? 24 : 21) * k}px`}
        >
          {s.name}
        </text>
      </g>
    {/each}
    {#if shipPos}
      <polygon
        points="0,-9 7,7 -7,7"
        transform={`translate(${shipPos.x} ${shipPos.y}) scale(${1.8 * k})`}
        fill="var(--accent)"
      />
    {/if}
  </svg>

  <div class="detail">
    {#if sel}
      <h3>{sel.name} system</h3>
      <p class="dim">
        {[sel.region, sel.sector, sel.grid ? `grid ${sel.grid}` : null, `${sel.security} space`]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <ul>
        {#each tops as p (p.id)}
          {@render planetRow(p, false)}
          {#each moonsOf(p) as m (m.id)}{@render planetRow(m, true)}{/each}
        {/each}
      </ul>
      {#if error}<p class="err">{error}</p>{/if}
    {:else}
      <p class="dim">Select a system on the map.</p>
    {/if}
  </div>
</section>

{#snippet planetRow(p: PlanetInfo, moon: boolean)}
  {@const pl = plan(p)}
  <li class:moon>
    <span class="pname">{moon ? '↳ ' : ''}{p.name}</span>
    <span class="dim"> — {moon ? 'moon · ' : ''}{p.kind}</span>
    {#if p.id === character.planetId}
      <span class="ok"> · you are here</span>
    {:else if character.status === 'traveling'}
      <!-- no actions while in hyperspace -->
    {:else if p.playable && pl}
      {@const ship = character.ship}
      {@const fuel = ship ? fuelCost(pl.baseSeconds, ship.burnRate) : 0}
      {@const ready =
        ship !== null && ship.planetId === character.planetId && ship.status === 'ready'}
      <button disabled={busy || !ready || !ship || ship.fuel < fuel} onclick={() => go(p)}>
        Travel · {fuel} fuel · ~{ship ? minutes(pl.baseSeconds, ship.hyperdriveClass) : '?'} min
      </button>
      {#if !ship}<span class="err">no ship</span>
      {:else if !ready}<span class="err">ship not here</span>
      {:else if ship.fuel < fuel}<span class="err">needs refuel</span>{/if}
    {:else if !p.playable}
      <span class="dim"> · not yet open</span>
    {/if}
  </li>
{/snippet}

<style>
  svg {
    width: 100%;
    height: auto;
    aspect-ratio: 2070 / 1556;
    background: radial-gradient(circle at 50% 45%, #0f1730, #04060b);
    cursor: grab;
    touch-action: none;
    user-select: none;
  }
  svg:active {
    cursor: grabbing;
  }
  .toolbar {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    margin-bottom: 0.5rem;
    flex-wrap: wrap;
  }
  .grid {
    stroke: #121a30;
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
  }
  .gridlabel {
    fill: #2a3a63;
    pointer-events: none;
  }
  .lane {
    stroke: #3a4f86;
    stroke-width: 1.6;
    vector-effect: non-scaling-stroke;
  }
  .lane.inferred {
    stroke: #2a3860;
    stroke-dasharray: 4 5;
  }
  .lane.route {
    stroke: var(--accent);
    stroke-width: 3;
    stroke-dasharray: none;
  }
  .hit {
    fill: transparent;
    cursor: pointer;
  }
  .sys {
    fill: #5a6a98;
  }
  .sys.playable {
    fill: #4f7be0;
    stroke: #9fb8ff;
    stroke-width: 1.5;
    vector-effect: non-scaling-stroke;
  }
  .sys.here {
    fill: var(--ok);
    stroke: #fff;
  }
  .node:hover .sys,
  .node.selected .sys {
    stroke: var(--accent);
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
  }
  .label {
    fill: var(--dim);
    pointer-events: none;
  }
  .label.major {
    fill: var(--text);
  }
  .detail {
    margin-top: 0.75rem;
    min-height: 6rem;
  }
  .detail h3 {
    color: var(--accent);
  }
  ul {
    list-style: none;
    padding: 0;
    margin: 0.5rem 0 0;
  }
  li {
    padding: 0.3rem 0;
    border-top: 1px solid var(--line);
  }
  li.moon {
    padding-left: 1.25rem;
  }
  .pname {
    font-weight: 600;
  }
  li button {
    margin-left: 0.5rem;
    padding: 0.15rem 0.5rem;
  }
</style>
