(() => {
 const seed = Number(new URLSearchParams(location.search).get('duelSeed'));
 if (!seed || parent === window) return;
 let state = seed;
 Math.random = () => ((state = (Math.imul(state,1664525)+1013904223)>>>0)/4294967296);
 window.duelSeed = seed;
})();
