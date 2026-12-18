<script setup lang="ts">
const model = defineModel<string>();
</script>

<template>
	<input v-model="model" class="ui-input" v-bind="$attrs">
</template>
