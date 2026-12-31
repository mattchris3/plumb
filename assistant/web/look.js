// Dark or light, before the page is drawn, so it never flashes in the other one. Kept in this browser only.
try { document.documentElement.classList.toggle("light", localStorage.getItem("plumb-look") === "light"); } catch { /* stays dark */ }
