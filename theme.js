// Appearance: Automatic (follows the system, default), Light or Dark; remembered on this device.
// Loaded as a classic script in <head> so the right colours are there before the first paint.
(function () {
  var KEY = 'tp.appearance';
  var media = window.matchMedia('(prefers-color-scheme: dark)');
  function get() {
    try {
      var v = localStorage.getItem(KEY);
      return v === 'light' || v === 'dark' ? v : 'auto';
    } catch (e) {
      return 'auto';
    }
  }
  function apply() {
    var choice = get();
    var dark = choice === 'dark' || (choice === 'auto' && media.matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#000000' : '#F2F2F7');
  }
  function set(choice) {
    try {
      if (choice === 'light' || choice === 'dark') localStorage.setItem(KEY, choice);
      else localStorage.removeItem(KEY);
    } catch (e) { /* not remembered, but still applied */ }
    apply();
  }
  apply();
  if (media.addEventListener) media.addEventListener('change', apply);
  document.addEventListener('DOMContentLoaded', apply);
  window.tpAppearance = { get: get, set: set };
})();
