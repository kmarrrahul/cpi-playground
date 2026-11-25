/**
 * app.js — Alpine.js entry-point for Harness Playground.
 *
 * Composes authMixin + transformationMixin into a single x-data store.
 * All lib/ and mixin/ scripts must be loaded before this file.
 */

/* eslint-disable no-undef */

window.appStore = function () {
  return {
    // Spread mixins
    ...authMixin(),
    ...skillsMixin(),
    ...transformationMixin(),
    currentTheme: localStorage.getItem('harness_theme') || 'solarized-dark',
    
    init() {
      console.log('[CPI Playground] Initialising…');
      this.initAuth();
      this.$nextTick(() => {
        this.initTransformationEditor();
      });
    },
  };
};
