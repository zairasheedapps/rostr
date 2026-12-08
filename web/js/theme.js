// Runs first in <body> so the page never flashes the wrong theme. Saved choice per device; the first open follows the system.
(function () {
  var saved = null;
  try { saved = localStorage.getItem('rostr-theme'); } catch (e) { /* storage blocked: follow the system */ }
  var dark = saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  document.body.classList.toggle('dark-mode', dark);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
