<script lang="ts">
  import { api } from './api';
  let { onAuthed }: { onAuthed: () => void } = $props();
  let username = $state('');
  let password = $state('');
  let error = $state('');
  let busy = $state(false);

  async function submit(mode: 'login' | 'register') {
    busy = true;
    error = '';
    try {
      await api.auth(mode, username, password);
      onAuthed();
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<form class="panel" onsubmit={(e) => (e.preventDefault(), submit('login'))}>
  <h1>Outer Rim Trade</h1>
  <p class="dim">A free fan project. Not affiliated with Lucasfilm or Disney.</p>
  <p><input placeholder="username" bind:value={username} autocomplete="username" /></p>
  <p>
    <input
      type="password"
      placeholder="password (8+ chars)"
      bind:value={password}
      autocomplete="current-password"
    />
  </p>
  {#if error}<p class="err">{error}</p>{/if}
  <button type="submit" disabled={busy}>Log in</button>
  <button type="button" disabled={busy} onclick={() => submit('register')}>Register</button>
</form>

<style>
  form {
    max-width: 360px;
    margin: 10vh auto;
  }
</style>
