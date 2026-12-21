(() => {
  const KEY = 'axon-theme-preference';
  function normalize(value) {
    return value === 'light' || value === 'dark' ? value : 'system';
  }
  function apply(preference) {
    const mode = normalize(preference);
    const root = document.documentElement;
    if (mode === 'light' || mode === 'dark') root.dataset.theme = mode;
    else delete root.dataset.theme;
  }
  function load() {
    try {
      apply(localStorage.getItem(KEY));
    } catch {
      apply('system');
    }
  }
  window.axonApplyTheme = preference => {
    const mode = normalize(preference);
    try {
      if (mode === 'system') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, mode);
    } catch {
      // Ignore storage errors in restricted contexts.
    }
    apply(mode);
  };
  load();
  window.addEventListener('storage', event => {
    if (event.key === null || event.key === KEY) load();
  });
})();
