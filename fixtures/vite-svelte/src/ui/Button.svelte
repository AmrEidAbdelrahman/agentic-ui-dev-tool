<script lang="ts">
  let { testid, children } = $props();
</script>

<button class="btn" data-testid={testid}>{@render children?.()}</button>
