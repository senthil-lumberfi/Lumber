/* Netlify Function: the auth API and the session-gated Partner Hub page.
   All logic lives in server/; this file only connects it to Netlify.
   legacy-app.mjs is generated from app/index.html by `npm run build:netlify`
   (scripts/embed-legacy-app.mjs), so the page is never a public static file. */
import legacyAppHtml from "../generated/legacy-app.mjs";
import { createNetlifyHandler } from "../../server/netlify-runtime.mjs";

const handler = createNetlifyHandler({ legacyAppHtml });

export default (req, context) => handler(req, context);

export const config = {
  path: ["/api/*", "/app", "/app/", "/app/index.html"],
};
