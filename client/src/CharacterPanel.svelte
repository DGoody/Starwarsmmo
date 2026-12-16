<script lang="ts">
  import type { CharacterView, GalaxyData } from '@swmmo/shared';
  let { galaxy, character, log }: { galaxy: GalaxyData; character: CharacterView; log: string[] } =
    $props();
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(t);
  });
  const planet = $derived(galaxy.planets.find((p) => p.id === character.planetId));
  const system = $derived(galaxy.systems.find((s) => s.id === planet?.systemId));
  const dest = $derived(galaxy.planets.find((p) => p.id === character.travel?.toPlanetId));
  const remaining = $derived(
    character.travel
      ? Math.max(0, Math.ceil((Date.parse(character.travel.arrivesAt) - now) / 1000))
      : 0,
  );
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
</script>

<aside>
  <section class="panel">
    <h2>Character</h2>
    <h3>{character.name}</h3>
    <p>Credits: <b class="ok">{character.credits.toLocaleString()}</b></p>
  </section>
  <section class="panel">
    {#if character.travel && dest}
      <h2>In transit</h2>
      <p>Bound for <b>{dest.name}</b></p>
      <p>ETA <b>{fmt(remaining)}</b></p>
    {:else if planet}
      <h2>{planet.name}</h2>
      {#if system}<p class="dim">
          {[system.name + ' system', system.region, system.sector].filter(Boolean).join(' · ')}
        </p>{/if}
      <p class="dim">{planet.description}</p>
      <ul>
        {#each planet.locations as l (l.id)}
          <li class:current={l.id === character.locationId}>
            <b>{l.name}</b> <span class="dim">({l.kind})</span>
            <div class="dim">{l.description}</div>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
  <section class="panel">
    <h2>Comms log</h2>
    {#each log as line}<div class="dim">{line}</div>{:else}<div class="dim">Quiet.</div>{/each}
  </section>
</aside>

<style>
  aside {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }
  ul {
    list-style: none;
    padding: 0;
    margin: 0;
  }
  li {
    padding: 0.4rem 0;
    border-top: 1px solid var(--line);
  }
  li.current b {
    color: var(--accent);
  }
</style>
