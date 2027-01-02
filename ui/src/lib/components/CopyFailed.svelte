<script lang="ts">
  // REQ: API-005 — what stands by a Copy button when the browser let it copy neither way (`useCopied`'s `failed`).
  import { tr } from '../i18n';
  const { t } = tr('copyFailed');
  // A button at the foot of the window would have its note below it, unseen: as silent as no note.
  const seen = (e: Element) => e.scrollIntoView({ block: 'nearest' });
</script>

<p class="small" role="status" data-testid="copy-failed" use:seen>{t("Couldn't copy automatically. The text is now selected: press Ctrl+C (Cmd+C on a Mac) to copy it.")}</p>

<style>
  p {
    margin: 4px 0 0;
  }
</style>
