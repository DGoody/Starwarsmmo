<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import type { CharacterView, GalaxyData } from '@swmmo/shared';
  import { api, connectEvents, getToken, setToken } from './api';
  import Login from './Login.svelte';
  import CreateCharacter from './CreateCharacter.svelte';
  import GalaxyMap from './GalaxyMap.svelte';
  import CharacterPanel from './CharacterPanel.svelte';

  let loggedIn = $state(!!getToken());
  let galaxy = $state<GalaxyData | null>(null);
  let character = $state<CharacterView | null>(null);
  let loaded = $state(false);
  let log = $state<string[]>([]);
  let timeScale = $state(1);
  let stop: (() => void) | null = null;

  const note = (m: string) =>
    (log = [`${new Date().toLocaleTimeString()}  ${m}`, ...log].slice(0, 8));

  async function boot() {
    try {
      galaxy = await api.galaxy();
      const me = await api.me();
      character = me.character;
      timeScale = me.timeScale;
      loaded = true;
      stop?.();
      stop = connectEvents((e) => {
        if (e.type === 'hello') character = e.character;
        else if (e.type === 'travel.started') ((character = e.character), note('Departed.'));
        else if (e.type === 'travel.arrived')
          ((character = e.character), note(`Arrived at ${e.planetName}.`));
      });
    } catch (e) {
      if ((e as { status?: number }).status === 401) logout();
    }
  }
  function logout() {
    stop?.();
    setToken(null);
    loggedIn = false;
    character = null;
    loaded = false;
  }
  onMount(() => {
    if (loggedIn) void boot();
  });
  onDestroy(() => stop?.());
</script>

{#if !loggedIn}
  <Login onAuthed={() => ((loggedIn = true), boot())} />
{:else if loaded && galaxy}
  {#if !character}
    <CreateCharacter {galaxy} onCreated={(c) => (character = c)} />
  {:else}
    <main>
      <header>
        <h1>Outer Rim Trade</h1>
        <button onclick={logout}>Log out</button>
      </header>
      <div class="layout">
        <GalaxyMap
          {galaxy}
          {character}
          {timeScale}
          onTravel={(id) =>
            api.command('travel.start', { planetId: id }).then((c) => (character = c))}
        />
        <CharacterPanel {galaxy} {character} {log} />
      </div>
    </main>
  {/if}
{:else}
  <p class="dim" style="padding:2rem">Connecting to the HoloNet…</p>
{/if}

<style>
  main {
    max-width: 1300px;
    margin: 0 auto;
    padding: 1rem;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 1rem;
  }
  .layout {
    display: grid;
    grid-template-columns: 1fr 340px;
    gap: 1rem;
  }
  @media (max-width: 900px) {
    .layout {
      grid-template-columns: 1fr;
    }
  }
</style>
