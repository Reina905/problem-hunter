// Blocking script that sets the Theme before first paint (Requirement 3.9, 3.10).
// Constant string with no interpolation. Changing it changes its SHA-256, which
// must then be updated in CONTRIBUTING.md (see theme-bootstrap-hash.test.ts).
export const THEME_BOOTSTRAP_SCRIPT =
  '(function(){var d=document.documentElement,s=null;try{s=window.localStorage.getItem("ph-theme")}catch(e){}' +
  'if(s!=="light"&&s!=="dark"){s=null}var t=s||((window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches)?"dark":"light");' +
  'd.setAttribute("data-theme",t);d.style.colorScheme=t})();';
