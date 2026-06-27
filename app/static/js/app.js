/**
 * app.js — Alpine.js entry-point for Harness Playground.
 *
 * Composes authMixin + featuresMixin into a single x-data store.
 * All lib/ and mixin/ scripts must be loaded before this file.
 */

/* eslint-disable no-undef */

window.appStore = function () {
  return {
    // Spread mixins
    ...authMixin(),
    ...skillsMixin(),
    ...dataweaveMixin(),
    currentTheme: localStorage.getItem('harness_theme') || 'solarized-dark',
    
    init() {
      console.log('[DataWeave Playground] Initialising…');
      this.initAuth();
      this.checkVersion();
      this.$nextTick(() => {
        this.initDataWeave();
      });
    },
  };
};
