/* Website settings read by the page scripts.

   showStoreButtons: keep false until the app is live in the stores. While false, pages say
   "Coming soon to iPhone and Android" instead of showing App Store and Google Play buttons.
   appStoreUrl / playStoreUrl: the live listings (https), used only when showStoreButtons is true.

   speechEndpoint: the web-drill edge function, which sends a Verbal Drills recording to xAI and
   returns the text. The xAI key stays on the server.
   turnstileSiteKey: the SITE key of the website's invisible Cloudflare Turnstile widget (public; the
   secret goes in the Supabase secret TURNSTILE_SECRET_KEY). Empty: recording is not offered and a
   typed go is counted on the device only. */
window.PAC_SITE_CONFIG = {
  showStoreButtons: false,
  appStoreUrl: "",
  playStoreUrl: "",
  speechEndpoint: "https://uqekeszdgeumwjdbompd.supabase.co/functions/v1/web-drill",
  turnstileSiteKey: "0x4AAAAAAGkziJcH7D9oytfy"
};
