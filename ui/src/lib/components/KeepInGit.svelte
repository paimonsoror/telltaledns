<script lang="ts">
  import { tr } from '../i18n';
  import { useCopied } from '../ui-helpers.svelte';
  import CopyFailed from './CopyFailed.svelte';
  const { t } = tr('keepInGit');

  // REQ: API-002 (T7.5, ADR-069) — on a node whose configuration comes from Git: what to add
  // to the repository (or the Helm values' `config:`) to keep a change made here.
  let { toml }: { toml: string } = $props();
  const copied = useCopied();
  let shown = $state<HTMLElement>();
  // Another snippet in the same place: what the last Copy said was not about it.
  $effect(() => {
    void toml;
    copied.reset();
  });
</script>

<div class="keep" data-testid="keep-in-git">
  <div class="head">
    <strong>{t('Keep it in Git')}</strong>
    <button class="link small" onclick={() => copied.copy(toml, shown)}>{copied.on ? t('Copied') : t('Copy')}</button>
  </div>
  {#if copied.failed}<CopyFailed />{/if}
  <p class="small muted">
    {t('This node\'s configuration comes from Git. The change is saved on this node and shared with the cluster, but a rebuild from Git won\'t have it until you add this:')}
  </p>
  <pre class="mono small" translate="no" bind:this={shown}>{toml}</pre>
</div>

<style>
  .keep {
    border: 1px solid var(--info, var(--border));
    border-radius: 8px;
    padding: 10px 12px;
    background: color-mix(in srgb, var(--info, var(--accent)) 7%, transparent);
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  p {
    margin: 4px 0 6px;
  }
  pre {
    margin: 0;
    padding: 8px;
    overflow-x: auto;
    background: var(--surface);
    border-radius: 6px;
    white-space: pre;
  }
</style>
