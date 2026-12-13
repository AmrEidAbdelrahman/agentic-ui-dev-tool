<script setup lang="ts">
import BaseButton from './ui/BaseButton.vue';
import Card from './ui/Card.vue';
</script>
<template>
  <section data-testid="filters">
    <h2>Filters</h2>
    <BaseButton data-testid="filter-apply">Apply filters</BaseButton>
    <Card>
      <span data-testid="badge">3 active</span>
    </Card>
  </section>
</template>
