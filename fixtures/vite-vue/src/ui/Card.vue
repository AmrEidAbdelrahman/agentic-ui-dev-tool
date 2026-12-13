<script lang="ts">
import { defineComponent } from 'vue';
export default defineComponent({ name: 'OrderCard' });
</script>
<template>
  <div class="card" data-testid="card"><slot /></div>
</template>
