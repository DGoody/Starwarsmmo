<script lang="ts">
  import {
    createRng,
    planTravel,
    scaledSeconds,
    type CharacterView,
    type GalaxyData,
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

  // Procedural starfield: deterministic, so it never flickers between renders.
  const rng = createRng('starfield');
  const stars = Array.from({ length: 140 }, () => ({
    x: rng.int(0, 1000),
    y: rng.int(0, 700),
    r: rng.next() * 1.2 + 0.2,
  }));

  const byId = $derived(new Map(galaxy.systems.map((s) => [s.id, s])));
  const here = $derived(galaxy.planets.find((p) => p.id === character.planetId));
  let selected = $state<number | null>(null);
  let error = $state('');
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 500);
    return () => clearInterval(t);
  });

  const planetsOf = (systemId: number) => galaxy.planets.filter((p) => p.systemId === systemId);
  const plan = $derived(here && selected ? planTravel(galaxy, here.id, selected) : null);

  // Highlight the route being flown, and place a ship marker along it.
  const route = $derived(character.travel?.systemPath ?? plan?.systemPath ?? []);
  const shipPos = $derived.by(() => {
    const t = character.travel;
    if (!t) return null;
    const pts = t.systemPath.map((id) => byId.get(id)!).filter(Boolean);
    if (pts.length === 0) return null;
    const start = Date.parse(t.startedAt);
    const frac = Math.min(1, Math.max(0, (now - start) / (Date.parse(t.arrivesAt) - start)));
    if (pts.length === 1) return { x: pts[0]!.x, y: pts[0]!.y - 22 };
    const f = frac * (pts.length - 1);
    const i = Math.min(pts.length - 2, Math.floor(f));
    const a = pts[i]!,
      b = pts[i + 1]!,
      k = f - i;
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
  });
  const onRoute = (a: number, b: number) =>
    route.some(
      (id, i) =>
        i < route.length - 1 &&
        ((id === a && route[i + 1] === b) || (id === b && route[i + 1] === a)),
    );

  async function go() {
    if (!selected) return;
    error = '';
    try {
      await onTravel(selected);
      selected = null;
    } catch (e) {
      error = (e as Error).message;
    }
  }
</script>

<section class="panel">
  <svg viewBox="0 0 1000 700" role="img" aria-label="Galaxy map">
    {#each stars as s}<circle cx={s.x} cy={s.y} r={s.r} fill="#9fb0d8" opacity="0.5" />{/each}
    {#each galaxy.lanes as l}
      {@const a = byId.get(l.a)!}
      {@const b = byId.get(l.b)!}
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} class:route={onRoute(l.a, l.b)} class="lane" />
    {/each}
    {#each galaxy.systems as s (s.id)}
      {@const ps = planetsOf(s.id)}
      <g transform={`translate(${s.x} ${s.y})`}>
        {#if ps.length}
          {#each ps as p}
            <circle
              r="11"
              class="planet"
              class:here={p.id === character.planetId}
              class:sel={p.id === selected}
              role="button"
              tabindex="0"
              aria-label={p.name}
              onclick={() => (selected = p.id === character.planetId ? null : p.id)}
              onkeydown={(e) =>
                e.key === 'Enter' && (selected = p.id === character.planetId ? null : p.id)}
            />
          {/each}
        {:else}
          <circle r="4" class="sys" />
        {/if}
        <text y="26" text-anchor="middle" class="label" class:major={ps.length > 0}>{s.name}</text>
      </g>
    {/each}
    {#if shipPos}
      <polygon
        points="0,-8 6,6 -6,6"
        transform={`translate(${shipPos.x} ${shipPos.y})`}
        fill="var(--accent)"
      />
    {/if}
  </svg>

  <div class="actions">
    {#if character.status === 'traveling'}
      <span class="dim">In hyperspace — see travel panel.</span>
    {:else if selected && plan}
      {@const target = galaxy.planets.find((p) => p.id === selected)!}
      <span>
        {target.name}: <b>{plan.fee}</b> cr, ~{Math.max(
          1,
          Math.round(scaledSeconds(plan.baseSeconds, timeScale) / 60),
        )} min
      </span>
      <button onclick={go} disabled={character.credits < plan.fee}>Travel</button>
      {#if character.credits < plan.fee}<span class="err">Not enough credits</span>{/if}
    {:else if selected}
      <span class="err">No route.</span>
    {:else}
      <span class="dim">Select a destination planet on the map.</span>
    {/if}
    {#if error}<span class="err">{error}</span>{/if}
  </div>
</section>

<style>
  svg {
    width: 100%;
    height: auto;
    background: radial-gradient(circle at 50% 40%, #0f1730, #05070c);
  }
  .lane {
    stroke: #26355c;
    stroke-width: 1.5;
  }
  .lane.route {
    stroke: var(--accent);
    stroke-width: 3;
  }
  .sys {
    fill: #4a5a85;
  }
  .planet {
    fill: #2a4a8a;
    stroke: #6f8fd8;
    stroke-width: 2;
    cursor: pointer;
  }
  .planet:hover,
  .planet.sel {
    stroke: var(--accent);
    fill: #3a5aa0;
  }
  .planet.here {
    fill: var(--ok);
    stroke: #fff;
  }
  .label {
    fill: var(--dim);
    font-size: 13px;
    pointer-events: none;
  }
  .label.major {
    fill: var(--text);
    font-size: 15px;
  }
  .actions {
    display: flex;
    gap: 1rem;
    align-items: center;
    margin-top: 0.75rem;
    min-height: 2rem;
    flex-wrap: wrap;
  }
</style>
