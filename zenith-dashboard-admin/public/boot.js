// The chosen theme and language, before anything is painted. The page's policy allows no inline script.
(function () {
  var root = document.documentElement;
  function read(key) {
    try {
      return JSON.parse(localStorage.getItem("zenith-dashboard:v1:" + key));
    } catch (_e) {
      return null;
    }
  }
  var theme = read("theme");
  if (theme !== "light" && theme !== "dark") {
    theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  var locale = read("locale");
  if (locale === "es" || locale === "en") root.lang = locale;
})();
