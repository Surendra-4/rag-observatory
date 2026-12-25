/*
 * Someone who is signed in and comes to the site's address from elsewhere lands in Ask, not on the public home page.
 * This is a line of the script that runs before the first paint (app/layout.tsx), so it is text, and it uses nothing
 * of this module.
 *
 * It sends nobody on who is already here: not on a reload, not on the way back, not by a link of this site. The name
 * at the top leads home, and home stays.
 */
export const LAND_IN_ASK = `var n=performance.getEntriesByType("navigation")[0];
if(location.pathname==="/"&&!location.hash&&localStorage.getItem("rag_access_token")&&(!n||n.type==="navigate")&&document.referrer.indexOf(location.origin+"/")!==0)location.replace("/ask");`;
