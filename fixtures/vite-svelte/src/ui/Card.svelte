<script lang="ts">
  let { children } = $props();
</script>

<div class="card" data-testid="card">{@render children?.()}</div>
