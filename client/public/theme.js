// Runs before the first paint so a dark-mode user never sees a white flash.
(function () {
  var t = null;
  try { t = localStorage.getItem('puppy-theme'); } catch (e) {}
  document.documentElement.setAttribute('data-bs-theme', t || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
})();
