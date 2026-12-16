<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import type { CharacterView, GalaxyData } from '@swmmo/shared';
  import {
    api,
    getLastSeq,
    setLastSeq,
    connectEvents,
    getCharacterId,
    getToken,
    setCharacterId,
    setToken,
  } from './api';
  import Login from './Login.svelte';
  import CreateCharacter from './CreateCharacter.svelte';
  import GalaxyMap from './GalaxyMap.svelte';
  import CharacterPanel from './CharacterPanel.svelte';
  import ShipPanel from './ShipPanel.svelte';

  let loggedIn = $state(!!getToken());
  let galaxy = $state<GalaxyData | null>(null);
  let character = $state<CharacterView | null>(null);
  let characters = $state<CharacterView[]>([]);
  let creating = $state(false);
  let loaded = $state(false);
  let log = $state<string[]>([]);
  let timeScale = $state(1);
  let stop: (() => void) | null = null;

  let refreshKey = $state(0);
  const note = (m: string) =>
    (log = [`${new Date().toLocaleTimeString()}  ${m}`, ...log].slice(0, 8));

  async function boot() {
    try {
      galaxy = await api.galaxy();
      const me = await api.me();
      character = me.character;
      characters = me.characters;
      if (me.character) setCharacterId(me.character.id);
      timeScale = me.timeScale;
      loaded = true;
      stop?.();
      stop = connectEvents((e) => {
        if (e.type === 'inventory.changed') refreshKey++;
        else if (e.type === 'notification') {
          if (e.seq > getLastSeq()) {
            setLastSeq(e.seq);
            note(String(e.data.text ?? e.kind));
            refreshKey++;
          }
        } else if (e.type === 'chat') note(`${e.from}: ${e.text}`);
        else if (e.type === 'hello') character = e.character;
        else if (e.type === 'travel.started') ((character = e.character), note('Departed.'));
        else if (e.type === 'travel.arrived')
          ((character = e.character), note(`Arrived at ${e.planetName}.`));
      });
    } catch (e) {
      if ((e as { status?: number }).status === 401) logout();
    }
  }
  async function select(id: number) {
    setCharacterId(id);
    creating = false;
    await boot();
  }
  function logout() {
    stop?.();
    setToken(null);
    setCharacterId(null);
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
  {#if !character || creating}
    <CreateCharacter
      {galaxy}
      onCreated={(c) => {
        creating = false;
        void select(c.id);
      }}
    />
    {#if creating}<p style="text-align:center">
        <button onclick={() => (creating = false)}>Cancel</button>
      </p>{/if}
  {:else}
    <main>
      <header>
        <h1>Outer Rim Trade</h1>
        <div class="who">
          <select value={getCharacterId()} onchange={(e) => select(Number(e.currentTarget.value))}>
            {#each characters as c (c.id)}<option value={c.id}>{c.name}</option>{/each}
          </select>
          {#if characters.length < 3}<button onclick={() => (creating = true)}>
              New character
            </button>{/if}
          <button onclick={logout}>Log out</button>
        </div>
      </header>
      <div class="layout">
        <GalaxyMap
          {galaxy}
          {character}
          {timeScale}
          onTravel={(id) =>
            api.command('travel.start', { planetId: id }).then((c) => (character = c))}
        />
        <div class="side">
          <CharacterPanel {galaxy} {character} {log} />
          <ShipPanel {galaxy} {character} {refreshKey} onCharacter={(c) => (character = c)} />
        </div>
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
  .who {
    display: flex;
    gap: 0.5rem;
  }
  .side {
    display: flex;
    flex-direction: column;
    gap: 1rem;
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
