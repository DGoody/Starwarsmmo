<script lang="ts">
  import type { CharacterView, GalaxyData } from '@swmmo/shared';
  import { api } from './api';
  let { galaxy, onCreated }: { galaxy: GalaxyData; onCreated: (c: CharacterView) => void } =
    $props();
  let name = $state('');
  let start = $state('corellia');
  let error = $state('');

  async function create() {
    error = '';
    try {
      onCreated(await api.command('character.create', { name, startPlanet: start }));
    } catch (e) {
      error = (e as Error).message;
    }
  }
</script>

<form class="panel" onsubmit={(e) => (e.preventDefault(), create())}>
  <h1>Create your character</h1>
  <p><input placeholder="name" bind:value={name} /></p>
  <h2>Starting world</h2>
  {#each galaxy.planets.filter((p) => p.playable) as p (p.id)}
    <label style="display:block;margin:.5rem 0">
      <input type="radio" style="width:auto" bind:group={start} value={p.slug} />
      {p.name}
      <span class="dim"> — {p.kind}</span>
    </label>
  {/each}
  {#if error}<p class="err">{error}</p>{/if}
  <button type="submit">Begin</button>
</form>

<style>
  form {
    max-width: 420px;
    margin: 10vh auto;
  }
</style>
