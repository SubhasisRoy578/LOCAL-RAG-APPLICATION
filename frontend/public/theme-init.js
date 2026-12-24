(function () {
  try {
    var stored = localStorage.getItem('localrag.theme');
    var systemDark =
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var dark = stored === 'dark' || ((stored === null || stored === 'system') && systemDark);
    document.documentElement.classList.toggle('dark', Boolean(dark));
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  } catch (error) {
    // Storage can be blocked in private mode. The app still works in light mode.
  }
})();
