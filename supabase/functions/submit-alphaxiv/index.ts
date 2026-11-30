import { productionDeps } from "../_shared/config.ts";
import { serveJson } from "../_shared/http.ts";
import { handleAlphaXiv } from "./handler.ts";

Deno.serve(serveJson((request) => handleAlphaXiv(request, productionDeps())));
