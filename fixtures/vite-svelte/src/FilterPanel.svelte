<script lang="ts">
  import Button from './ui/Button.svelte';
  import Card from './ui/Card.svelte';
  let show = $state(true);
</script>

<section data-testid="filters">
  <h2>Filters</h2>
  <Button testid="filter-apply">Apply filters</Button>
  {#if show}
    <Card>
      <span data-testid="badge">3 active</span>
    </Card>
  {/if}
</section>
