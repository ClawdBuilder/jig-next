/* Generated from theme/theme-client.ts by scripts/theme-boot.ts. */
(function(){try{
var d="system";
var c="system";try{c=localStorage.getItem("jig-theme")||d}catch(e){}
if(c!=="light"&&c!=="dark"&&c!=="system")c="system";
var m=window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches;
var r=c==="system"?(m?"dark":"light"):c;
document.documentElement.dataset.theme=r;
document.documentElement.style.colorScheme=r;
}catch(e){}})();
